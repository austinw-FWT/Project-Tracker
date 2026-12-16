/**
 * ProjectMetrics.jsx — the right-hand metrics panel on the project page.
 *
 * Shown only on wide screens (see ProjectDetail). Four small charts, each
 * built from data the job already has — nothing here is typed in:
 *
 *   1. Labor burn        cumulative hours (daily log allocations) vs the bid,
 *                        bid steps up on each approved change order, and a
 *                        dotted projection at the recent pace.
 *   2. Job timeline      award → target, logged / missed / scheduled days,
 *                        workflow milestones, today.
 *   3. Billing vs work   % complete (labor burn, same proxy as the invoice
 *                        gap check) vs % invoiced vs % paid. Money roles only.
 *   4. Hours by phase    bid vs used per labor phase.
 *
 * A card hides itself until its job has the data for it. Hovering a point
 * shows its detail in the line under the chart (no floating tooltips, so it
 * works the same with touch); clicking opens the matching section.
 */
import { useState, useMemo } from "react";
import { BarChart3, ChevronRight } from "lucide-react";
import { bidHours, usedHours, laborTotals, changeOrderTotalHours } from "./laborMath.js";
import { invoiceSnapshot } from "./InvoiceProgress.jsx";
import { projectDays, todayIso, parseIso, localIso } from "./projectSchedule.js";
import { keyDates, milestoneStates, dayOf } from "./workflow.js";

const C = { green: "#10b981", lime: "#69BE28", amber: "#f59e0b", red: "#ef4444", gray: "#64748b", faint: "#334155", line: "#1A3050", purple: "#a78bfa", blue: "#3b82f6", text: "#e2e8f0", sub: "#94a3b8" };
const card = { background: "#0F2444", border: "1px solid #1A3050", borderRadius: 12, padding: "12px 14px" };
const title = { fontSize: 12.5, fontWeight: 700, color: "#fff" };
const hint = { fontSize: 11, color: C.sub, minHeight: 15, marginTop: 4, lineHeight: 1.35 };
const fmt = iso => parseIso(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const fmtW = iso => parseIso(iso).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
const addDays = (iso, n) => { const d = parseIso(iso); d.setDate(d.getDate() + n); return localIso(d); };
const dayDiff = (a, b) => Math.round((parseIso(b) - parseIso(a)) / 864e5);
const isWeekday = iso => { const g = parseIso(iso).getDay(); return g !== 0 && g !== 6; };
const firstName = n => String(n || "").split(" ")[0];
const r1 = n => Math.round(n * 10) / 10;

/** Hours on one log = its crew allocations (same source as the Hours ledger). */
function logHours(log) {
  let s = 0;
  for (const c of log.crewBreakdown || []) for (const a of c.allocations || []) s += parseFloat(a.hours) || 0;
  return s;
}
function logWho(log) {
  const names = [...new Set([log.member, ...(log.crewBreakdown || []).map(c => c.name)].filter(Boolean))];
  return names.map(firstName).join(", ");
}

/* ── 1. Labor burn ───────────────────────────────────────────── */
export function laborBurn(project, laborPhases, schedule, today = todayIso()) {
  const t = laborTotals(project, laborPhases);
  if (t.bid <= 0) return null;
  const byDay = {};
  for (const l of project.dailyLogs || []) {
    if (!l?.date) continue;
    const h = logHours(l);
    (byDay[l.date] = byDay[l.date] || { date: l.date, hours: 0, logs: [] });
    byDay[l.date].hours += h; byDay[l.date].logs.push(l);
  }
  const days = Object.values(byDay).sort((a, b) => a.date.localeCompare(b.date)).filter(d => d.date <= today);
  // Manual adjustments (incl. hours carried over at migration) count from the start.
  const adj = r1(t.used - days.reduce((s, d) => s + d.hours, 0));
  let cum = adj;
  const pts = days.map(d => ({ ...d, cum: (cum += d.hours) }));
  if (!pts.length && !adj) return null;   // nothing burned yet — Hours by phase already shows the bid

  // Bid line: original bid, stepping up on each approved change order's date.
  const cos = (project.changeOrders || []).filter(c => c.status === "approved" && changeOrderTotalHours(c) !== 0)
    .map(c => ({ date: dayOf(c.date) || dayOf(c.updatedAt) || today, hours: changeOrderTotalHours(c), label: c.description }))
    .sort((a, b) => a.date.localeCompare(b.date));

  // Projection at the pace of the last (up to) 8 logged days, on scheduled days
  // first, then weekdays. Needs 3+ logged days to mean anything.
  let projection = null;
  const recent = pts.filter(p => p.hours > 0).slice(-8);
  if (recent.length >= 3 && t.remaining > 0) {
    const rate = recent.reduce((s, p) => s + p.hours, 0) / recent.length;
    const sched = new Set(projectDays(schedule || {}, project.id, addDays(today, 1)).map(d => d.date));
    const lastSched = [...sched].sort().pop() || today;
    let left = t.remaining, d = today, n = 0;
    const path = [];
    while (left > 0 && n < 260) {
      d = addDays(d, 1); n++;
      // Inside the scheduled window only scheduled days count; past it, every weekday.
      const workday = d <= lastSched ? sched.has(d) : isWeekday(d);
      if (!workday) continue;
      left -= rate; path.push(d);
    }
    if (left <= 0) projection = { rate: r1(rate), outDate: path[path.length - 1], workdays: path.length };
  }
  return { t, pts, cos, adj, projection };
}

function LaborBurnCard({ data, onOpen, today }) {
  const [hover, setHover] = useState(null);
  if (!data) return null;
  const { t, pts, cos, adj, projection } = data;
  const W = 268, H = 104, P = { l: 4, r: 6, t: 14, b: 14 };
  const start = pts[0]?.date || cos[0]?.date || today;
  const end = projection?.outDate && projection.outDate > today ? projection.outDate : addDays(today, 3);
  const span = Math.max(dayDiff(start, end), 1);
  const yMax = Math.max(t.bid, t.used, 1) * 1.12;
  const x = d => P.l + (dayDiff(start, d) / span) * (W - P.l - P.r);
  const y = h => H - P.b - (h / yMax) * (H - P.t - P.b);
  // bid step line
  let b = t.baseBid; const bidPts = [[x(start), y(b)]];
  for (const co of cos) { const cx = x(co.date < start ? start : co.date); bidPts.push([cx, y(b)]); b += co.hours; bidPts.push([cx, y(b)]); }
  bidPts.push([x(end), y(b)]);
  const actual = [[x(start), y(adj)], ...pts.map(p => [x(p.date), y(p.cum)])];
  const last = actual[actual.length - 1];
  const over = t.remaining < 0;
  const status = over ? { text: `Over by ${r1(-t.remaining)}h`, color: C.red }
    : projection ? { text: `Out of hours ~${fmt(projection.outDate)}`, color: projection.outDate <= (data.target || "9999") ? C.sub : C.amber }
    : { text: `${r1(t.remaining)}h left`, color: C.sub };
  const h = hover !== null ? pts[hover] : null;
  return (
    <div style={card}>
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
        <span style={title}>Labor burn</span>
        <span style={{ fontSize: 11, fontWeight: 700, color: status.color }}>{status.text}</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ display: "block", marginTop: 6 }} onMouseLeave={() => setHover(null)}>
        <polyline points={bidPts.map(p => p.join(",")).join(" ")} fill="none" stroke={C.gray} strokeWidth="1.4" strokeDasharray="4 3" />
        <text x={W - P.r} y={Math.max(y(t.bid) - 4, 10)} textAnchor="end" fontSize="10" fill={C.sub}>{t.coHours ? "Bid + CO" : "Bid"} {r1(t.bid)}h</text>
        {cos.map((co, i) => <circle key={i} cx={x(co.date < start ? start : co.date)} cy={y(t.baseBid + cos.slice(0, i + 1).reduce((s, c) => s + c.hours, 0))} r="2.5" fill={C.purple}><title>{`CO: ${co.label} +${co.hours}h`}</title></circle>)}
        {projection && projection.outDate > today && <line x1={last[0]} y1={last[1]} x2={x(projection.outDate)} y2={y(t.bid)} stroke={C.amber} strokeWidth="1.4" strokeDasharray="3 3" />}
        <polyline points={actual.map(p => p.join(",")).join(" ")} fill="none" stroke={over ? C.red : C.green} strokeWidth="2" strokeLinejoin="round" />
        <line x1={x(today)} y1={P.t - 6} x2={x(today)} y2={H - P.b} stroke={C.blue} strokeWidth="0.8" opacity="0.7" />
        {pts.map((p, i) => (
          <g key={p.date} style={{ cursor: "pointer" }} onMouseEnter={() => setHover(i)} onClick={() => onOpen("dailylog")}>
            <circle cx={x(p.date)} cy={y(p.cum)} r="8" fill="transparent" />
            <circle cx={x(p.date)} cy={y(p.cum)} r={hover === i ? 3.5 : 2} fill={over ? C.red : C.green} />
          </g>
        ))}
        <text x={P.l} y={H - 2} fontSize="10" fill={C.gray}>{fmt(start)}</text>
        <text x={W - P.r} y={H - 2} textAnchor="end" fontSize="10" fill={C.gray}>{fmt(end)}</text>
      </svg>
      <div style={hint}>
        {h ? <>{fmtW(h.date)} · {r1(h.hours)}h{logWho(h.logs[0]) ? ` · ${logWho(h.logs[0])}` : ""} · {r1(h.cum)}h total</>
          : projection ? <>~{projection.rate}h per work day → {projection.workdays} more day{projection.workdays === 1 ? "" : "s"} of hours</>
          : pts.length < 3 ? <>Projection starts after 3 logged days</> : <>{r1(t.used)} of {r1(t.bid)}h used</>}
      </div>
    </div>
  );
}

/* ── 2. Job timeline ─────────────────────────────────────────── */
export function jobTimeline(project, schedule, phases, today = todayIso()) {
  const kd = keyDates(project);
  const logged = new Set((project.dailyLogs || []).map(l => l?.date).filter(Boolean));
  const sched = projectDays(schedule || {}, project.id);
  const ms = milestoneStates(project, { phases, schedule, today })
    .filter(m => !m.na && (m.doneDate || m.due) && ["dates", "subApproved", "partsReceived", "roughIn", "installDone", "closeoutPkg", "finalInvoice"].includes(m.id))
    .map(m => ({ id: m.id, label: m.label, date: m.doneDate || m.due, state: m.done ? "done" : m.status === "overdue" ? "late" : "open" }));
  if (!logged.size && !sched.length && !kd.start && !kd.target) return null;
  // Window = the field work (start / first crew day) through target, plus a
  // little room either side. Award is usually weeks earlier and would squash
  // the crew days into a corner, so milestones before the window are dropped.
  const work = [kd.start, ...logged, ...sched.map(d => d.date)].filter(Boolean).sort();
  const start = addDays(work[0] && work[0] < today ? work[0] : addDays(today, -7), -2);
  const lastDate = [kd.target, ...logged, ...sched.map(d => d.date), addDays(today, 7)].filter(Boolean).sort().pop();
  const end = addDays(lastDate, 2);
  for (let i = ms.length - 1; i >= 0; i--) if (ms[i].date < start || ms[i].date > end) ms.splice(i, 1);
  const dots = [];
  const schedDates = new Set(sched.map(d => d.date));
  const names = Object.fromEntries(sched.map(d => [d.date, d.names]));
  for (const d of new Set([...logged, ...schedDates])) {
    const state = logged.has(d) ? "logged" : d < today ? "missed" : "planned";
    dots.push({ date: d, state, names: names[d] || [] });
  }
  dots.sort((a, b) => a.date.localeCompare(b.date));
  return { start, end, kd, dots, ms };
}

function TimelineCard({ data, onOpen, today }) {
  const [hover, setHover] = useState(null);
  if (!data) return null;
  const { start, end, kd, dots, ms } = data;
  const W = 268, H = 62, L = 6, R = 6, Y = 30;
  const span = Math.max(dayDiff(start, end), 1);
  const x = d => L + (dayDiff(start, d) / span) * (W - L - R);
  const col = { logged: C.green, missed: C.red, planned: C.gray };
  const mcol = { done: C.lime, late: C.red, open: C.sub };
  const missed = dots.filter(d => d.state === "missed").length;
  const h = hover;
  return (
    <div style={card}>
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
        <span style={title}>Job timeline</span>
        <span style={{ fontSize: 11, fontWeight: 700, color: missed ? C.red : C.sub }}>
          {missed ? `${missed} missed log${missed === 1 ? "" : "s"}` : kd.target ? `${Math.max(dayDiff(today, kd.target), 0)}d to target` : "No target date"}
        </span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ display: "block", marginTop: 6 }} onMouseLeave={() => setHover(null)}>
        <line x1={L} y1={Y} x2={W - R} y2={Y} stroke={C.line} strokeWidth="2" />
        {kd.start && kd.target && <rect x={x(kd.start)} y={Y - 4} width={Math.max(x(kd.target) - x(kd.start), 2)} height="8" rx="4" fill={C.green} opacity="0.18" />}
        {ms.map(m => (
          <g key={m.id} style={{ cursor: "pointer" }} onMouseEnter={() => setHover({ kind: "m", ...m })} onClick={() => onOpen("workflow")}>
            <rect x={x(m.date) - 6} y={Y - 26} width="12" height="16" fill="transparent" />
            <path d={`M ${x(m.date)} ${Y - 11} l -4 -6 h 8 z`} fill={mcol[m.state]} />
          </g>
        ))}
        {dots.map(d => (
          <g key={d.date} style={{ cursor: "pointer" }} onMouseEnter={() => setHover({ kind: "d", ...d })} onClick={() => onOpen(d.state === "planned" ? "schedule" : "dailylog")}>
            <circle cx={x(d.date)} cy={Y} r="7" fill="transparent" />
            <circle cx={x(d.date)} cy={Y} r={h?.date === d.date && h.kind === "d" ? 4 : 3} fill={d.state === "planned" ? "#0F2444" : col[d.state]} stroke={col[d.state]} strokeWidth="1.2" />
          </g>
        ))}
        <line x1={x(today)} y1={Y - 14} x2={x(today)} y2={Y + 10} stroke={C.blue} strokeWidth="1.4" />
        <text x={L} y={H - 4} fontSize="10" fill={C.gray}>{fmt(start)}</text>
        {kd.target && kd.target <= end && <text x={Math.min(x(kd.target), W - R)} y={H - 4} textAnchor="end" fontSize="10" fill={C.sub}>Target {fmt(kd.target)}</text>}
      </svg>
      <div style={hint}>
        {h?.kind === "d" ? <>{fmtW(h.date)} · {h.state === "logged" ? "Log in" : h.state === "missed" ? "Scheduled, no log" : "Scheduled"}{h.names.length ? ` · ${h.names.map(firstName).join(", ")}` : ""}</>
          : h?.kind === "m" ? <>{h.label} · {h.state === "done" ? `done ${fmt(h.date)}` : `${h.state === "late" ? "was due" : "due"} ${fmt(h.date)}`}</>
          : <><Dot c={C.green} /> logged <Dot c={C.red} /> missed <Dot c={C.gray} hollow /> scheduled <span style={{ color: C.lime }}>▼</span> milestone</>}
      </div>
    </div>
  );
}
const Dot = ({ c, hollow }) => <span style={{ display: "inline-block", width: 7, height: 7, borderRadius: "50%", background: hollow ? "transparent" : c, border: `1.2px solid ${c}`, margin: "0 3px 0 6px", verticalAlign: "0px" }} />;

/* ── 3. Billing vs work done ─────────────────────────────────── */
function BillingCard({ project, onOpen }) {
  const s = invoiceSnapshot(project);
  if (!(s.contract > 0)) return null;
  const rows = [
    s.pctComplete !== null && { label: "Work done", sub: "by labor hours", pct: Math.min(s.pctComplete, 1), color: C.green },
    { label: "Invoiced", sub: `$${Math.round(s.invoiced).toLocaleString()}`, pct: s.pctInvoiced, color: C.amber },
    { label: "Paid", sub: `$${Math.round(s.collected).toLocaleString()}`, pct: s.contract ? s.collected / s.contract : 0, color: C.purple },
  ].filter(Boolean);
  const gap = s.gapPct !== null && s.gapPct >= 0.15 && s.outstanding > 0;
  return (
    <div style={{ ...card, cursor: "pointer" }} onClick={() => onOpen("invoices")} title="Open invoices">
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8, marginBottom: 8 }}>
        <span style={title}>Billing vs work done</span>
        <span style={{ fontSize: 11, fontWeight: 700, color: gap ? C.amber : C.sub }}>
          {gap ? `${Math.round(s.gapPct * 100)}% unbilled` : s.unpaid > 0 ? `$${Math.round(s.unpaid).toLocaleString()} unpaid` : `$${Math.round(s.contract).toLocaleString()} contract`}
        </span>
      </div>
      {rows.map(r => (
        <div key={r.label} style={{ marginBottom: 7 }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: C.sub, marginBottom: 3 }}>
            <span><span style={{ color: C.text, fontWeight: 600 }}>{r.label}</span> · {r.sub}</span><span style={{ fontWeight: 700, color: C.text }}>{Math.round(r.pct * 100)}%</span>
          </div>
          <div style={{ height: 7, background: C.line, borderRadius: 4, overflow: "hidden" }}><div style={{ width: `${Math.min(r.pct, 1) * 100}%`, height: "100%", background: r.color, borderRadius: 4 }} /></div>
        </div>
      ))}
    </div>
  );
}

/* ── 4. Hours by phase ───────────────────────────────────────── */
function PhaseHoursCard({ project, laborPhases, onOpen }) {
  const rows = laborPhases.map(lp => ({ ...lp, bid: bidHours(project, lp.id), used: usedHours(project, lp.id) })).filter(r => r.bid > 0 || r.used > 0);
  if (!rows.length) return null;
  return (
    <div style={{ ...card, cursor: "pointer" }} onClick={() => onOpen("hours")} title="Open hours">
      <div style={{ ...title, marginBottom: 8 }}>Hours by phase</div>
      <div style={{ display: "grid", gridTemplateColumns: "84px 1fr auto", gap: "6px 8px", alignItems: "center" }}>
        {rows.map(r => {
          const over = r.bid > 0 ? r.used > r.bid : r.used > 0;
          const pct = r.bid > 0 ? Math.min(r.used / r.bid, 1) : 1;
          return [
            <span key={r.id + "n"} style={{ fontSize: 11, color: C.sub, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} title={r.name}>{r.name}</span>,
            <div key={r.id + "b"} style={{ height: 7, background: C.line, borderRadius: 4, overflow: "hidden" }}><div style={{ width: `${pct * 100}%`, height: "100%", background: over ? C.red : pct > 0.9 ? C.amber : C.green, borderRadius: 4 }} /></div>,
            <span key={r.id + "v"} style={{ fontSize: 11, fontWeight: 700, color: over ? C.red : C.text, textAlign: "right", whiteSpace: "nowrap" }}>{r1(r.used)} / {r1(r.bid)}h</span>,
          ];
        })}
      </div>
    </div>
  );
}

/* ── Panel ───────────────────────────────────────────────────── */
export default function ProjectMetrics({ project, schedule, phases, laborPhases, canSeeMoney, onOpen, collapsed, onToggle }) {
  const today = todayIso();
  const burn = useMemo(() => laborBurn(project, laborPhases, schedule, today), [project, schedule, today]);
  const timeline = useMemo(() => jobTimeline(project, schedule, phases, today), [project, schedule, phases, today]);
  if (burn) burn.target = keyDates(project).target;

  if (collapsed) return (
    <button onClick={onToggle} title="Show job metrics" aria-label="Show job metrics"
      style={{ position: "sticky", top: 12, width: 36, height: 36, borderRadius: 8, border: "1px solid #1A3050", background: "#0F2444", color: "#82CC4A", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
      <BarChart3 size={16} />
    </button>
  );

  const cards = [
    <LaborBurnCard key="burn" data={burn} onOpen={onOpen} today={today} />,
    <TimelineCard key="tl" data={timeline} onOpen={onOpen} today={today} />,
    canSeeMoney && <BillingCard key="bill" project={project} onOpen={onOpen} />,
    <PhaseHoursCard key="ph" project={project} laborPhases={laborPhases} onOpen={onOpen} />,
  ];
  const empty = !burn && !timeline && !(canSeeMoney && invoiceSnapshot(project).contract > 0) && !laborPhases.some(lp => bidHours(project, lp.id) > 0 || usedHours(project, lp.id) > 0);
  return (
    <aside aria-label="Job metrics" style={{ width: 290, flexShrink: 0, position: "sticky", top: 12, display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 2px" }}>
        <span style={{ fontSize: 11, fontWeight: 700, color: C.gray, textTransform: "uppercase", letterSpacing: "0.06em", display: "flex", alignItems: "center", gap: 6 }}><BarChart3 size={13} /> Job metrics</span>
        <button onClick={onToggle} title="Hide job metrics" aria-label="Hide job metrics" style={{ background: "none", border: "none", color: C.gray, cursor: "pointer", padding: 2, display: "flex" }}><ChevronRight size={16} /></button>
      </div>
      {cards}
      {empty && <div style={{ ...card, fontSize: 12, color: C.sub }}>Charts show up here once the job has bid hours, a schedule or daily logs.</div>}
    </aside>
  );
}
