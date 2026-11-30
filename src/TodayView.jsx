import { useState } from "react";
import { Check, Clock, ChevronRight, Mail, ClipboardCheck, DollarSign } from "lucide-react";
import { buildToday, snoozeDates } from "./today.js";
import { MILESTONES, dayOf } from "./workflow.js";
import { LABOR_PHASES } from "./App.jsx";

/**
 * Today — the few things to do today, each finished right here.
 * Same list the morning email sends (today.js).
 */
const C = { card: "#0F2444", deep: "#0A192F", line: "#1A3050", text: "#e2e8f0", sub: "#94a3b8", mute: "#64748b", green: "#69BE28", greenT: "#82CC4A", amber: "#f59e0b", red: "#ef4444", blue: "#38bdf8" };
const money = n => "$" + Math.round(n || 0).toLocaleString();
/** Steps that come from other records (materials, phase, billing) — open the
    job to update the record; everything else can be marked done in one tap. */
const OPEN_ONLY = new Set(["partsOrdered", "partsReceived", "installDone", "finalInvoice", "warranty", "dates"]);
const btn = (color, filled) => ({ padding: "8px 13px", borderRadius: 8, border: `1px solid ${color}`, background: filled ? color : "transparent", color: filled ? "#fff" : color, fontSize: 12.5, fontWeight: 700, cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap" });

export default function TodayView({ projects, phases, schedule, myName, myEmail, canSeeMoney, snoozes, digest, isMobile,
  onMarkMilestone, onInvoice, onSnooze, onMarkReviewed, onOpen, onStartReview, onSaveDigest, onTestEmail }) {
  const today = dayOf(new Date());
  const ctx = { phases, schedule, laborPhases: LABOR_PHASES, today, myName, money: !!canSeeMoney, snoozes: snoozes || {} };
  const t = buildToday(projects, ctx);
  const [snoozing, setSnoozing] = useState(null);
  const [doneKeys, setDoneKeys] = useState([]);
  const [testMsg, setTestMsg] = useState("");
  const byId = id => (projects || []).find(p => p.id === id);
  const hello = (() => { const h = new Date().getHours(); return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening"; })();
  const first = String(myName || "").split(" ")[0];
  const finish = key => setDoneKeys(k => [...k, key]);

  const act = a => {
    const p = byId(a.pid);
    if (a.kind === "invoice") {
      const num = window.prompt(`Invoice number for: ${a.title}\n${a.job}`);
      if (!num || !num.trim()) return;
      onInvoice(a.pid, a.rowId, num.trim()); finish(a.key);
    } else if (a.kind === "milestone") {
      if (OPEN_ONLY.has(a.mid)) { onOpen(p, a.mid === "partsOrdered" || a.mid === "partsReceived" ? "materials" : "workflow"); return; }
      onMarkMilestone(a.pid, a.mid, today); finish(a.key);
    } else if (a.kind === "quiet") {
      onMarkReviewed(a.pid, "Checked in from Today"); finish(a.key);
    } else if (a.kind === "dates") onOpen(p, "workflow");
    else if (a.kind === "review") onStartReview();
  };
  const label = a => a.kind === "invoice" ? "Mark invoiced" : a.kind === "milestone" ? (OPEN_ONLY.has(a.mid) ? (a.mid.startsWith("parts") ? "Open materials" : "Open") : "Done") : a.kind === "quiet" ? "Checked in" : a.kind === "review" ? "Start review" : "Set dates";
  const shown = t.actions.filter(a => !doneKeys.includes(a.key));

  return (
    <div style={{ maxWidth: 820, margin: "0 auto", padding: isMobile ? 14 : 28 }}>
      <div style={{ fontSize: 22, fontWeight: 800, color: "#fff" }}>{hello}{first ? `, ${first}` : ""}.</div>
      <div style={{ fontSize: 13.5, color: C.sub, marginTop: 4, marginBottom: 18 }}>
        {shown.length ? `${shown.length} thing${shown.length > 1 ? "s" : ""} for today${t.more ? ` — plus ${t.more} more waiting in the PM Center` : ""}.` : "You're clear for today."}
        {!t.scoped && <span style={{ color: C.amber }}> (No jobs list you as Project Manager, so this covers every job.)</span>}
      </div>

      {canSeeMoney && t.ready.total > 0 && (
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 16px", borderRadius: 12, background: C.amber + "14", border: `1px solid ${C.amber}55`, marginBottom: 14 }}>
          <DollarSign size={18} style={{ color: C.amber }} />
          <span style={{ fontSize: 14, color: "#fcd34d", fontWeight: 700 }}>{money(t.ready.total)} ready to invoice across {t.ready.jobs} job{t.ready.jobs > 1 ? "s" : ""}</span>
        </div>
      )}

      {shown.length === 0 && (
        <div style={{ background: C.card, border: `1px solid ${C.green}55`, borderRadius: 14, padding: "34px 20px", textAlign: "center" }}>
          <Check size={34} style={{ color: C.green }} />
          <div style={{ fontSize: 16, fontWeight: 800, color: "#fff", marginTop: 8 }}>Done for today</div>
          <div style={{ fontSize: 12.5, color: C.sub, marginTop: 4 }}>{t.more ? `${t.more} lower-priority item${t.more > 1 ? "s are" : " is"} in the PM Center if you have time.` : "Nothing late, nothing to bill."}</div>
        </div>
      )}

      {shown.map((a, i) => {
        const color = a.tone === "bad" ? C.red : C.amber;
        return (
          <div key={a.key} data-action={a.key} style={{ background: C.card, border: `1px solid ${C.line}`, borderLeft: `4px solid ${color}`, borderRadius: 12, padding: "14px 16px", marginBottom: 10 }}>
            <div style={{ display: "flex", gap: 12, alignItems: isMobile ? "flex-start" : "center", flexDirection: isMobile ? "column" : "row" }}>
              <div style={{ fontSize: 13, fontWeight: 800, color: C.mute, width: 18 }}>{i + 1}</div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 15, fontWeight: 700, color: "#fff" }}>{a.title}</div>
                <div style={{ fontSize: 12.5, color: C.sub, marginTop: 2 }}>
                  {a.job && <button onClick={() => onOpen(byId(a.pid), "workflow")} style={{ background: "none", border: "none", padding: 0, color: C.greenT, cursor: "pointer", fontFamily: "inherit", fontSize: 12.5 }}>{a.job}</button>}
                  {a.job && " · "}<span style={{ color: a.tone === "bad" ? "#fca5a5" : "#fcd34d" }}>{a.detail}</span>
                </div>
                {a.hint && <div style={{ fontSize: 11.5, color: C.mute, marginTop: 3 }}>{a.hint}</div>}
              </div>
              <div style={{ display: "flex", gap: 6, flexShrink: 0 }}>
                <button aria-label={`${label(a)}: ${a.title}`} onClick={() => act(a)} style={btn(a.kind === "invoice" ? C.amber : C.green, true)}>{label(a)}</button>
                {a.kind !== "review" && <button aria-label={`Snooze ${a.title}`} onClick={() => setSnoozing(snoozing === a.key ? null : a.key)} style={btn(C.sub)}><Clock size={12} /></button>}
              </div>
            </div>
            {snoozing === a.key && (
              <SnoozeBox today={today} onPick={(until, reason) => { onSnooze(a.key, until, reason, a); setSnoozing(null); }} onCancel={() => setSnoozing(null)} />
            )}
          </div>
        );
      })}

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 18 }}>
        <button onClick={onStartReview} style={btn(C.blue)}><ClipboardCheck size={13} style={{ verticalAlign: -2 }} /> Weekly review ({t.reviewDue.length} job{t.reviewDue.length === 1 ? "" : "s"} due)</button>
        <button onClick={() => onOpen(null, "pm")} style={btn(C.sub)}>PM Center <ChevronRight size={12} style={{ verticalAlign: -2 }} /></button>
      </div>

      {/* Morning email */}
      <div style={{ background: C.card, border: `1px solid ${C.line}`, borderRadius: 12, padding: "14px 16px", marginTop: 24 }}>
        <label style={{ display: "flex", alignItems: "center", gap: 10, cursor: "pointer" }}>
          <input type="checkbox" aria-label="Email me this list each weekday morning" checked={!!(digest && digest.enabled)} onChange={e => onSaveDigest({ enabled: e.target.checked, email: (digest && digest.email) || myEmail || "" })} />
          <Mail size={15} style={{ color: C.blue }} />
          <span style={{ fontSize: 13.5, color: C.text, fontWeight: 700 }}>Email me this list each weekday morning</span>
        </label>
        {digest && digest.enabled && (
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 10, paddingLeft: 26 }}>
            <input aria-label="Digest email" defaultValue={digest.email || myEmail || ""} onBlur={e => e.target.value.trim() !== digest.email && onSaveDigest({ ...digest, email: e.target.value.trim() })}
              style={{ padding: "7px 10px", borderRadius: 8, border: `1px solid ${C.line}`, background: C.deep, color: C.text, fontSize: 13, fontFamily: "inherit", minWidth: 240 }} />
            <button onClick={async () => { setTestMsg("Sending…"); setTestMsg(await onTestEmail()); }} style={btn(C.blue)}>Send me a test now</button>
            {testMsg && <span style={{ fontSize: 12, color: /sent/i.test(testMsg) ? C.greenT : "#fcd34d" }}>{testMsg}</span>}
          </div>
        )}
        <div style={{ fontSize: 11.5, color: C.mute, marginTop: 8, paddingLeft: 26 }}>Arrives around 7 a.m., Monday to Friday. Skipped on mornings with nothing on the list.</div>
      </div>
    </div>
  );
}

function SnoozeBox({ today, onPick, onCancel }) {
  const [reason, setReason] = useState("");
  return (
    <div style={{ marginTop: 12, paddingTop: 12, borderTop: `1px solid ${C.line}`, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
      <input aria-label="Snooze reason" value={reason} onChange={e => setReason(e.target.value)} placeholder="Why? (optional — waiting on GC, parts backordered…)"
        style={{ flex: "1 1 240px", padding: "7px 10px", borderRadius: 8, border: `1px solid ${C.line}`, background: C.deep, color: C.text, fontSize: 12.5, fontFamily: "inherit" }} />
      {snoozeDates(today).map(s => <button key={s.id} onClick={() => onPick(s.until, reason.trim())} style={btn(C.sub)}>{s.label}</button>)}
      <button onClick={onCancel} style={{ ...btn(C.mute), border: "none" }}>Cancel</button>
    </div>
  );
}

/** Open steps on a job with a tick box and the date each really happened —
    for catching up honestly when updates got batched. */
export function CatchUpList({ project, states, onSave, saveLabel = "Save", compact }) {
  const today = dayOf(new Date());
  const allOpen = states.filter(m => !m.done && !m.na);
  const [showAll, setShowAll] = useState(false);
  // Focus on what's late or due in the next 3 weeks; the rest folds away
  const soon = m => m.status === "overdue" || (m.due && m.due <= dayOf(new Date(Date.now() + 21 * 864e5)));
  const near = allOpen.filter(soon);
  const open = showAll || !near.length ? allOpen : near;
  const [picked, setPicked] = useState({});
  const n = Object.keys(picked).length;
  if (!allOpen.length) return <div style={{ fontSize: 12.5, color: C.greenT }}>Every step on this job is done.</div>;
  return (
    <div>
      {open.map(m => {
        const on = m.id in picked;
        return (
          <div key={m.id} data-catchup={m.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: compact ? "7px 0" : "9px 0", borderTop: `1px solid ${C.line}`, flexWrap: "wrap" }}>
            <input type="checkbox" aria-label={`Done: ${m.label}`} checked={on} onChange={e => setPicked(p => { const x = { ...p }; if (e.target.checked) x[m.id] = today; else delete x[m.id]; return x; })} />
            <span style={{ flex: 1, minWidth: 180, fontSize: 13, color: C.text }}>{m.label}
              <span style={{ fontSize: 11.5, color: m.status === "overdue" ? "#fca5a5" : C.mute }}> · {m.status === "overdue" ? `${m.daysLate}d late` : m.due ? `due ${new Date(m.due + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : "no date"}</span>
              {m.auto && <span style={{ fontSize: 11, color: C.mute }}> · usually automatic</span>}
            </span>
            {on && <input type="date" aria-label={`Date done: ${m.label}`} value={picked[m.id]} max={today} onChange={e => setPicked(p => ({ ...p, [m.id]: e.target.value || today }))}
              style={{ padding: "6px 8px", borderRadius: 8, border: `1px solid ${C.line}`, background: C.deep, color: C.text, fontSize: 12.5, fontFamily: "inherit", colorScheme: "dark" }} />}
          </div>
        );
      })}
      {near.length > 0 && allOpen.length > near.length && (
        <button onClick={() => setShowAll(!showAll)} style={{ background: "none", border: "none", color: C.mute, fontSize: 12, cursor: "pointer", textDecoration: "underline", padding: "8px 0 0", fontFamily: "inherit" }}>
          {showAll ? "Show only what's due soon" : `Show ${allOpen.length - near.length} later step${allOpen.length - near.length > 1 ? "s" : ""}`}
        </button>
      )}
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 10 }}>
        <button disabled={!n} onClick={() => { onSave(picked); setPicked({}); }} style={{ ...btn(n ? C.green : C.line, !!n), cursor: n ? "pointer" : "default" }}>{saveLabel}{n ? ` (${n})` : ""}</button>
        <span style={{ fontSize: 11.5, color: C.mute }}>Pick the date each one actually happened — billing and late flags use it.</span>
      </div>
    </div>
  );
}

export const FIELD_MILESTONES = MILESTONES.filter(m => m.field);
