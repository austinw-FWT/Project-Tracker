/**
 * projectNav.js — how the project page is organized (Rev: section rail).
 *
 * The page used to be one horizontal strip of up to 19 tabs. It is now ~10
 * SECTIONS shown in a left rail (desktop) or a "Jump to" sheet (mobile).
 * Sections that merged old tabs keep those tabs as SUB-VIEWS, switched with
 * a small toggle at the top of the panel.
 *
 * Sub-view ids are the OLD tab ids on purpose ("dailylog", "punchlist",
 * "invoices"…). Everything else in the app that opens a project to a tab
 * (Dashboard, Today, PM Center, Daily Task Board, Where We Stand) keeps
 * working with no changes. Nothing about the stored data moved.
 *
 * "notes" (Activity) is no longer a section: it opens the History drawer
 * from the header. Old links to it still work (see ProjectDetail).
 */
import { todayIso, projectDays, parseIso, localIso } from "./projectSchedule.js";

/* Section → its sub-views, in toggle order. `need` names a flag that must be
   true for the sub-view to show (permissions / data availability). */
export const SECTIONS = {
  overview:  { label: "Overview",          subs: [{ id: "overview",     label: "Overview" }] },
  dailylog:  { label: "Daily Log",         subs: [{ id: "dailylog",     label: "Logs" },
                                                    { id: "photos",       label: "Photos" }] },
  workflow:  { label: "Workflow",          subs: [{ id: "workflow",     label: "Milestones & billing", need: "workflow" },
                                                    { id: "checklist",    label: "Checklist",            need: "checklist" }] },
  schedule:  { label: "Schedule & Hours",  subs: [{ id: "schedule",     label: "Schedule",             need: "schedule" },
                                                    { id: "hours",        label: "Hours" }] },
  scope:     { label: "Scope",             subs: [{ id: "scope",        label: "Scope" },
                                                    { id: "changeorders", label: "Change orders",        need: "money" },
                                                    { id: "rfis",         label: "RFIs" }] },
  drawings:  { label: "Drawings",          subs: [{ id: "drawings",     label: "Drawings" }] },
  tasks:     { label: "Tasks & Punch",     subs: [{ id: "tasks",        label: "Tasks" },
                                                    { id: "punchlist",    label: "Punch list" }] },
  materials: { label: "Materials",         subs: [{ id: "materials",    label: "Materials" }] },
  money:     { label: "Money",             subs: [{ id: "invoices",     label: "Invoices",             need: "money" },
                                                    { id: "profit",       label: "Profit",               need: "money" }] },
  docs:      { label: "Docs",              subs: [{ id: "docs",         label: "Docs" }] },
};

/** Old tab id → section id. */
export const SECTION_OF = Object.fromEntries(
  Object.entries(SECTIONS).flatMap(([sid, s]) => s.subs.map(sub => [sub.id, sid]))
);

/** Phases where closeout work (punch list, docs) should float to the top. */
const CLOSING_PHASES = new Set(["punch-list", "closeout"]);
export const isClosing = phaseId => CLOSING_PHASES.has(phaseId);

/**
 * Rail order. Office (admin) leads with running the job; field roles lead
 * with what they touch every day. In Punch List / Closeout, Tasks & Punch and
 * Docs move up right under the Daily Log for everyone.
 */
export function sectionOrder(jobRole, phaseId) {
  const field = jobRole === "foreman" || jobRole === "tech";
  let order = field
    ? ["overview", "dailylog", "schedule", "drawings", "scope", "tasks", "materials", "workflow", "money", "docs"]
    : ["overview", "dailylog", "workflow", "schedule", "scope", "drawings", "tasks", "materials", "money", "docs"];
  if (isClosing(phaseId)) {
    const up = ["tasks", "docs"];
    order = order.filter(id => !up.includes(id));
    order.splice(2, 0, ...up);
  }
  return order;
}

/** Visible sections with their visible sub-views, in rail order. */
export function buildSections({ jobRole, phaseId, flags }) {
  return sectionOrder(jobRole, phaseId)
    .map(id => ({ id, label: SECTIONS[id].label, subs: SECTIONS[id].subs.filter(s => !s.need || flags[s.need]) }))
    .filter(s => s.subs.length > 0);
}

/** Which sub-view a section opens to when clicked fresh. */
export function defaultSub(section, phaseId) {
  if (section.id === "tasks" && isClosing(phaseId) && section.subs.some(s => s.id === "punchlist")) return "punchlist";
  return section.subs[0].id;
}

/**
 * Daily log status for the header button and the Overview strip.
 * A day only counts as "missed" if someone was on the schedule for this job
 * that day and no log for this job carries that date. Looks back 14 days.
 *
 *   state: "done"   — a log exists for today
 *          "missed" — scheduled day(s) in the last 2 weeks with no log
 *          "due"    — crew scheduled today, no log yet
 *          "idle"   — nothing scheduled today, nothing missed
 */
export const LOG_LOOKBACK_DAYS = 14;
export function logStatus(project, schedule, today = todayIso()) {
  const logs = (project.dailyLogs || []).filter(l => l?.date);
  const logged = new Set(logs.map(l => l.date));
  const from = (() => { const d = parseIso(today); d.setDate(d.getDate() - LOG_LOOKBACK_DAYS); return localIso(d); })();
  const days = projectDays(schedule || {}, project.id, from);
  const missed = days.filter(d => d.date < today && !logged.has(d.date)).map(d => d.date);
  const scheduledToday = days.some(d => d.date === today);
  const todayCount = logs.filter(l => l.date === today).length;
  const last = logs.map(l => l.date).sort().pop() || null;
  let state = "idle";
  if (todayCount) state = "done";
  else if (missed.length) state = "missed";
  else if (scheduledToday) state = "due";
  return { state, missed, scheduledToday, todayCount, last };
}

export const LOG_COLORS = { done: "#10b981", missed: "#ef4444", due: "#f59e0b", idle: "#64748b" };

export function logLabel(s) {
  if (s.state === "done") return s.todayCount > 1 ? `Today's logs ✓ (${s.todayCount})` : "Today's log ✓";
  if (s.state === "missed") return `Log missing · ${s.missed.length} day${s.missed.length === 1 ? "" : "s"}`;
  if (s.state === "due") return "Today's log · not yet";
  return "Daily Log";
}
