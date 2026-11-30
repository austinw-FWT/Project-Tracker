/**
 * today.js — the short list of what to do today.
 *
 * Used by the Today screen and by the morning email (api/daily-digest.js),
 * so both always agree. Pure: no browser or Firebase imports.
 *
 * Pulls from every active job (yours first — matched on Project Manager):
 *   invoices ready or late to send       (milestone billing)
 *   overdue / due-this-week workflow steps
 *   jobs that have gone quiet (no logs or updates in 5 working days)
 *   jobs with no start / target dates
 *   the weekly review (Fridays, or any day a job is 10+ days unreviewed)
 * Ranked by urgency; only the top few are shown. Snoozed items stay hidden
 * until their date.
 */
import { jobSummary, billingStatus, quietDays, reviewAge, isLive, QUIET_DAYS, REVIEW_DAYS, keyDates, dayOf, daysBetween } from "./workflow.js";

export const TODAY_LIMIT = 5;

export function isMyJob(p, myName) {
  const first = String(myName || "").trim().split(/\s+/)[0].toLowerCase();
  return !!first && String(p.projectManager || "").toLowerCase().split(/[\s,/&]+/).includes(first);
}

/** The jobs this person is responsible for: theirs by PM, or every job if none name them. */
export function myJobs(projects, myName) {
  const active = (projects || []).filter(p => p && !p.movedToWarranty);
  const mine = active.filter(p => isMyJob(p, myName));
  return { jobs: mine.length ? mine : active, scoped: mine.length > 0 };
}

const money = n => "$" + Math.round(n || 0).toLocaleString();
const jobLabel = p => `${p.jobNumber ? `#${p.jobNumber} ` : ""}${p.name || "Untitled job"}`;

/**
 * @returns {
 *   actions:   top items to do today (≤ limit)
 *   more:      how many more there are
 *   ready:     { total, count, jobs } — money ready to invoice across these jobs
 *   reviewDue: jobs due for the weekly review
 * }
 */
export function buildToday(projects, ctx = {}) {
  const today = ctx.today || dayOf(new Date());
  const limit = ctx.limit || TODAY_LIMIT;
  const snoozes = ctx.snoozes || {};
  const c = { ...ctx, today };
  const { jobs, scoped } = myJobs(projects, ctx.myName);
  const items = [];
  let readyTotal = 0, readyCount = 0;
  const readyJobs = new Set();
  const reviewDue = [];

  for (const p of jobs) {
    const s = jobSummary(p, c);
    // Invoices
    if (ctx.money !== false) {
      for (const b of billingStatus(p, c)) {
        if (b.status !== "ready" && b.status !== "late") continue;
        readyTotal += b.amount; readyCount++; readyJobs.add(p.id);
        const days = b.readySince ? daysBetween(b.readySince, today) : 0;
        items.push({
          key: `inv:${p.id}:${b.id}`, kind: "invoice", pid: p.id, rowId: b.id, job: jobLabel(p),
          title: `Send the ${b.label} invoice — ${money(b.amount)}`,
          detail: b.status === "late" ? `Ready ${days} days — late` : days ? `Ready ${days} day${days > 1 ? "s" : ""}` : "Ready today",
          tone: b.status === "late" ? "bad" : "warn",
          score: (b.status === "late" ? 900 : 600) + Math.min(days, 60) * 5 + Math.min(b.amount / 1000, 100),
        });
      }
    }
    // Workflow steps: overdue first, then due within a week
    for (const m of [...s.overdue, ...s.soon]) {
      if (m.id === "finalInvoice") continue;           // covered by the invoice item
      const late = m.status === "overdue";
      items.push({
        key: `ms:${p.id}:${m.id}`, kind: "milestone", pid: p.id, mid: m.id, auto: !!m.auto, job: jobLabel(p),
        title: m.label,
        detail: late ? `${m.daysLate} day${m.daysLate > 1 ? "s" : ""} late` : `Due ${fmtDay(m.due, today)}`,
        hint: m.auto ? m.help : "",
        tone: late ? "bad" : "warn",
        score: (late ? 500 + Math.min(m.daysLate, 60) * 8 : 200 - daysBetween(today, m.due) * 10) + (m.gate ? 40 : 0),
      });
    }
    // Gone quiet
    const qd = quietDays(p, c);
    if (qd >= QUIET_DAYS) items.push({
      key: `quiet:${p.id}`, kind: "quiet", pid: p.id, job: jobLabel(p),
      title: "Check in — this job has gone quiet",
      detail: `No logs or updates in ${qd} working days`, tone: "warn", score: 300 + qd * 10,
    });
    // No dates
    const kd = keyDates(p);
    if (!kd.start || !kd.target) items.push({
      key: `dates:${p.id}`, kind: "dates", pid: p.id, job: jobLabel(p),
      title: "Set the start and target completion dates",
      detail: "Nothing on this job can be scheduled or flagged late without them", tone: "warn", score: 250,
    });
    // Weekly review
    const age = reviewAge(p, c);
    if (isLive(p, c) && (age === null || age >= REVIEW_DAYS)) reviewDue.push(p.id);
  }

  const weekday = new Date(today + "T12:00:00").getDay();
  const stale = jobs.filter(p => reviewDue.includes(p.id) && ((reviewAge(p, c) ?? 99) >= 10));
  if (reviewDue.length && (weekday === 5 || stale.length)) {
    items.push({
      key: `review:${today}`, kind: "review", job: "",
      title: weekday === 5 ? `Friday review — ${reviewDue.length} job${reviewDue.length > 1 ? "s" : ""}` : `Weekly review is overdue on ${stale.length} job${stale.length > 1 ? "s" : ""}`,
      detail: "About 2 minutes a job: what finished, what's blocked, are the dates still right",
      tone: weekday === 5 ? "warn" : "bad", score: weekday === 5 ? 450 : 350,
    });
  }

  const visible = items.filter(i => { const z = snoozes[i.key]; return !(z && z.until && z.until > today); })
    .sort((a, b) => b.score - a.score);
  return {
    actions: visible.slice(0, limit),
    more: Math.max(0, visible.length - limit),
    all: visible,
    snoozed: items.length - visible.length,
    ready: { total: Math.round(readyTotal), count: readyCount, jobs: readyJobs.size },
    reviewDue,
    scoped,
  };
}

function fmtDay(iso, today) {
  const n = daysBetween(today, iso);
  if (n === 0) return "today";
  if (n === 1) return "tomorrow";
  return new Date(iso + "T12:00:00").toLocaleDateString("en-US", { weekday: "long" });
}

/** Snooze choices: tomorrow, next Monday, one week. */
export function snoozeDates(today) {
  const d = new Date(today + "T12:00:00");
  const next = n => { const x = new Date(d); x.setDate(d.getDate() + n); return dayOf(x); };
  const toMon = ((8 - d.getDay()) % 7) || 7;
  return [{ id: "tomorrow", label: "Tomorrow", until: next(1) }, { id: "monday", label: "Monday", until: next(toMon) }, { id: "week", label: "In a week", until: next(7) }];
}
