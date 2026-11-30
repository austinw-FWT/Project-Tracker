import { useState } from "react";
import { ChevronLeft, ChevronRight, AlertTriangle } from "lucide-react";
import { milestoneStates, riskFlags, keyDates, reviewAge, isLive, dayOf } from "./workflow.js";
import { myJobs } from "./today.js";
import { CatchUpList } from "./TodayView.jsx";
import { LABOR_PHASES } from "./App.jsx";

/**
 * Weekly review — one job at a time, three questions:
 *   what finished?  (tick steps with the date they happened)
 *   anything blocked? (one line, saved on the job)
 *   are the dates still right?
 * "Reviewed" stamps workflow.lastReview; a job unreviewed for 7 days is
 * due again, and one at 10+ days shows on Today every day until done.
 */
const C = { card: "#0F2444", deep: "#0A192F", line: "#1A3050", text: "#e2e8f0", sub: "#94a3b8", mute: "#64748b", green: "#69BE28", greenT: "#82CC4A", amber: "#f59e0b", red: "#ef4444", blue: "#38bdf8" };
const btn = (color, filled) => ({ padding: "9px 15px", borderRadius: 9, border: `1px solid ${color}`, background: filled ? color : "transparent", color: filled ? "#fff" : color, fontSize: 13, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" });
const inp = { padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.line}`, background: C.deep, color: C.text, fontSize: 13, fontFamily: "inherit", colorScheme: "dark", boxSizing: "border-box" };

export default function ReviewView({ projects, phases, schedule, myName, isMobile, onMarkMilestones, onUpdateProject, onSaveReview, onOpen, onDone }) {
  const today = dayOf(new Date());
  const ctx = { phases, schedule, laborPhases: LABOR_PHASES, today };
  // Freeze the list when the review starts so jobs don't jump around as they're marked reviewed
  const [queue] = useState(() => {
    const { jobs } = myJobs(projects, myName);
    return jobs.filter(p => isLive(p, ctx) || (p.anticipatedStart && p.anticipatedStart <= dayOf(new Date(Date.now() + 21 * 864e5))))
      .sort((a, b) => (reviewAge(b, ctx) ?? 999) - (reviewAge(a, ctx) ?? 999)).map(p => p.id);
  });
  const [i, setI] = useState(0);
  const [note, setNote] = useState("");
  const [reviewed, setReviewed] = useState([]);
  const p = (projects || []).find(x => x.id === queue[i]);

  if (!queue.length) return <Shell isMobile={isMobile}><div style={{ fontSize: 14, color: C.sub }}>No active jobs to review.</div><button onClick={onDone} style={{ ...btn(C.green, true), marginTop: 14 }}>Back to Today</button></Shell>;
  if (i >= queue.length || !p) return (
    <Shell isMobile={isMobile}>
      <div style={{ fontSize: 20, fontWeight: 800, color: "#fff" }}>Review done — {reviewed.length} job{reviewed.length === 1 ? "" : "s"} checked.</div>
      <div style={{ fontSize: 13, color: C.sub, marginTop: 6 }}>Everything you ticked is saved with the dates you picked.</div>
      <button onClick={onDone} style={{ ...btn(C.green, true), marginTop: 16 }}>Back to Today</button>
    </Shell>
  );

  const states = milestoneStates(p, ctx);
  const flags = riskFlags(p, ctx);
  const kd = keyDates(p);
  const age = reviewAge(p, ctx);
  const last = p.workflow && p.workflow.lastReview;
  const next = () => { setNote(""); setI(i + 1); };

  return (
    <Shell isMobile={isMobile}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 6 }}>
        <span style={{ fontSize: 12, color: C.mute, fontWeight: 700 }}>JOB {i + 1} OF {queue.length}</span>
        <div style={{ flex: 1, height: 4, borderRadius: 2, background: C.deep }}><div style={{ width: `${(i / queue.length) * 100}%`, height: "100%", background: C.blue, borderRadius: 2 }} /></div>
      </div>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
        {p.jobNumber && <span style={{ fontSize: 15, fontWeight: 800, color: C.green }}>#{p.jobNumber}</span>}
        <span style={{ fontSize: 20, fontWeight: 800, color: "#fff" }}>{p.name}</span>
        <button onClick={() => onOpen(p, "workflow")} style={{ background: "none", border: "none", color: C.greenT, cursor: "pointer", fontSize: 12.5, fontFamily: "inherit" }}>open job ›</button>
      </div>
      <div style={{ fontSize: 12.5, color: C.mute, marginTop: 2 }}>{age === null ? "Never reviewed" : `Last reviewed ${age} day${age === 1 ? "" : "s"} ago${last && last.by ? ` by ${last.by}` : ""}`}{last && last.note ? ` — "${last.note}"` : ""}</div>
      {flags.length > 0 && <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 4 }}>{flags.map(f => <div key={f.id} style={{ fontSize: 12.5, color: f.level === "bad" ? "#fca5a5" : "#fcd34d", display: "flex", gap: 6, alignItems: "center" }}><AlertTriangle size={12} /> {f.label}</div>)}</div>}

      <Q n="1" title="What finished?">
        <CatchUpList key={p.id} project={p} states={states} compact saveLabel="Save these" onSave={picked => onMarkMilestones(p.id, picked)} />
      </Q>
      <Q n="2" title="Anything blocked?">
        <input aria-label="Blocked note" value={note} onChange={e => setNote(e.target.value)} placeholder="e.g. Waiting on GC for submittal approval — followed up Tues" style={{ ...inp, width: "100%" }} />
      </Q>
      <Q n="3" title="Are the dates still right?">
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
          <label style={{ fontSize: 12, color: C.mute }}>Start<br /><input type="date" aria-label="Review start date" value={kd.start || ""} onChange={e => onUpdateProject(p.id, { anticipatedStart: e.target.value })} style={inp} /></label>
          <label style={{ fontSize: 12, color: C.mute }}>Target completion<br /><input type="date" aria-label="Review target date" value={kd.target || ""} onChange={e => onUpdateProject(p.id, { targetCompletion: e.target.value })} style={inp} /></label>
        </div>
      </Q>

      <div style={{ display: "flex", gap: 8, marginTop: 18, flexWrap: "wrap" }}>
        <button onClick={() => { if (i > 0) { setNote(""); setI(i - 1); } }} disabled={i === 0} style={{ ...btn(C.sub), opacity: i === 0 ? 0.4 : 1 }}><ChevronLeft size={13} style={{ verticalAlign: -2 }} /> Back</button>
        <span style={{ flex: 1 }} />
        <button onClick={next} style={btn(C.sub)}>Skip</button>
        <button onClick={() => { onSaveReview(p.id, note.trim()); setReviewed(r => [...r, p.id]); next(); }} style={btn(C.green, true)}>Reviewed <ChevronRight size={13} style={{ verticalAlign: -2 }} /></button>
      </div>
    </Shell>
  );
}

const Shell = ({ children, isMobile }) => <div style={{ maxWidth: 760, margin: "0 auto", padding: isMobile ? 14 : 28 }}><div style={{ background: C.card, border: `1px solid ${C.line}`, borderRadius: 14, padding: isMobile ? 16 : 22 }}>{children}</div></div>;
const Q = ({ n, title, children }) => (
  <div style={{ marginTop: 18 }}>
    <div style={{ fontSize: 14, fontWeight: 800, color: "#fff", marginBottom: 8 }}><span style={{ color: C.blue }}>{n}.</span> {title}</div>
    {children}
  </div>
);
