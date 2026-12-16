import { useState, useEffect, useRef } from "react";
import { Plus, X, Edit2, Trash2, ClipboardList, Clock, Cable, CheckCircle2, Circle, FileText, Camera, MapPin, Phone, Mail, DollarSign, Building2, User, Layers, Package, Receipt, BookOpen, AlertTriangle, Image, FileSearch, TrendingUp, ClipboardCheck, Upload, Download, ExternalLink, ChevronDown, ShieldCheck, CalendarDays, ListChecks, Workflow, PenTool, History, ChevronRight, PencilLine } from "lucide-react";
import ProjectMetrics from "./ProjectMetrics.jsx";
import { buildSections, defaultSub, SECTION_OF, logStatus, logLabel, LOG_COLORS, isClosing } from "./projectNav.js";
import { PROJECT_TYPES, LABOR_PHASES, MATERIAL_STATUSES, TASK_CATEGORIES, genId } from "./App.jsx";
import { bidHours, baseBidHours, changeOrderHours, changeOrderTotalHours, usedHours, loggedHours, adjustment, remainingHours, laborTotals } from "./laborMath.js";
import { storage, storageRef, uploadBytes, getDownloadURL } from "./firebase.js";
import { uploadLogPhotos } from "./photoUtils.js";
import { WhereWeStand, ScheduleTab } from "./ProjectPlanning.jsx";
import { taskRef, setTaskDone, setTaskAssignee, assignmentStamp } from "./myTasks.js";
import { projectWarranty, WARRANTY_STATUS, WARRANTY_TERMS, daysLeftLabel, fmtDay, isoDay } from "./warranty.js";
import { invoiceSnapshot } from "./InvoiceProgress.jsx";
import ChecklistTab from "./ChecklistTab.jsx";
import { DrawingsTab, pendingRedlines } from "./Drawings.jsx";
import { useDrawingOutbox } from "./drawings.js";
import WorkflowTab from "./WorkflowTab.jsx";
import { jobSummary } from "./workflow.js";
import { checklistState, checklistProgress } from "./checklist.js";

const iS = { width: "100%", padding: "8px 12px", borderRadius: 8, border: "1px solid #1A3050", background: "#0F2444", color: "#e2e8f0", fontSize: 13, fontFamily: "'DM Sans',sans-serif", outline: "none" };
const lS = { fontSize: 11, fontWeight: 600, color: "#64748b", marginBottom: 4, display: "block", textTransform: "uppercase", letterSpacing: "0.05em" };
const sS = { fontSize: 10, fontWeight: 600, color: "#64748b", marginBottom: 3, display: "block", textTransform: "uppercase" };
function IR({ icon: Icon, label, value }) { return (<div><div style={lS}>{label}</div><div style={{ fontSize: 13, color: value ? "#e2e8f0" : "#334155", display: "flex", alignItems: "center", gap: 6 }}><Icon size={13} style={{ color: "#475569" }} />{value || "—"}</div></div>); }
function SC({ label, value, color }) { return (<div style={{ background: "#0A192F", borderRadius: 10, padding: "14px 16px", borderLeft: `3px solid ${color}` }}><div style={{ fontSize: 11, color: "#64748b", textTransform: "uppercase", letterSpacing: "0.05em", marginBottom: 4 }}>{label}</div><div style={{ fontSize: 20, fontWeight: 700, color, fontFamily: "'Outfit',sans-serif" }}>{value}</div></div>); }

/* ── Section rail helpers ── */
const SECTION_ICONS = { overview: ClipboardList, dailylog: BookOpen, workflow: Workflow, schedule: CalendarDays, scope: Cable, drawings: PenTool, tasks: ClipboardCheck, materials: Package, money: Receipt, docs: FileText };
function SectionIcon({ id, ...rest }) { const I = SECTION_ICONS[id] || ClipboardList; return <I {...rest} />; }
function RailBadge({ b }) {
  if (!b) return null;
  if (b.dot) return <span title={b.title} style={{ width: 8, height: 8, borderRadius: "50%", background: b.dot, flexShrink: 0 }} />;
  return <span title={b.title} style={{ fontSize: 10.5, fontWeight: 800, padding: "1px 7px", borderRadius: 10, background: b.color + "22", color: b.color === "#64748b" ? "#94a3b8" : b.color, flexShrink: 0, whiteSpace: "nowrap" }}>{b.text}</span>;
}
/** Top of Overview: only what needs a look, each one a link to the right place. */
function AttentionStrip({ items, onGo, isMobile }) {
  if (!items.length) return (
    <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: "#64748b", marginBottom: 14 }}>
      <CheckCircle2 size={14} style={{ color: "#10b981" }} /> Nothing needs attention right now.
    </div>
  );
  return (
    <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "repeat(auto-fill, minmax(230px, 1fr))", gap: 8, marginBottom: 16 }}>
      {items.map(it => (
        <button key={it.key} onClick={() => onGo(it.go)}
          style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 12px", borderRadius: 10, border: "1px solid #1A3050", borderLeft: `3px solid ${it.color}`, background: "#0A192F", cursor: "pointer", fontFamily: "inherit", textAlign: "left", minHeight: isMobile ? 48 : "auto" }}>
          <span style={{ flex: 1, minWidth: 0 }}>
            <span style={{ display: "block", fontSize: 12.5, fontWeight: 700, color: "#e2e8f0" }}>{it.text}</span>
            {it.sub && <span style={{ display: "block", fontSize: 11, color: "#64748b", marginTop: 2 }}>{it.sub}</span>}
          </span>
          <ChevronRight size={15} style={{ color: "#475569", flexShrink: 0 }} />
        </button>
      ))}
    </div>
  );
}

const FB_FUNCTIONS_URL = "https://us-central1-fwt-lv-tracker.cloudfunctions.net";

async function callFunction(name, data) {
  try {
    const { getAuth } = await import("firebase/auth");
    const token = await getAuth().currentUser?.getIdToken();
    const r = await fetch(`${FB_FUNCTIONS_URL}/${name}`, {
      method: "POST", headers: { "Content-Type": "application/json", "Authorization": `Bearer ${token}` },
      body: JSON.stringify({ data }),
    });
    return await r.json();
  } catch (e) { console.error(`Function ${name} failed:`, e); return null; }
}

export default function ProjectDetail({ project, phases, phaseMap, teamRoster, onUpdate, onDelete, detailTab, setDetailTab, assignTaskToMember, perms, schedule, projects, onScheduleChange, myName, jobRole, onChecklistSet, onPathSet, onWriteLog }) {
  const canSeeMoney = perms ? perms.seeFinancials : true;
  // Admins and foremen can put crew on a job; techs see the schedule read-only.
  const canSchedule = !!onScheduleChange && (perms ? (perms.isAdminRole || perms.jobRole === "foreman") : true);
  const canManageWarranty = perms ? perms.isAdminRole : true;
  const [editWarranty, setEditWarranty] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [form, setForm] = useState(project);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [showTabPicker, setShowTabPicker] = useState(false);
  const [showPhasePicker, setShowPhasePicker] = useState(false);
  const [isMobile, setIsMobile] = useState(() => window.innerWidth < 768);
  // Metrics panel: wide screens only, remembered open/closed per browser.
  // Measured on the page area (not the window) so an open app sidebar counts.
  const pageRef = useRef(null);
  const [isWide, setIsWide] = useState(() => window.innerWidth >= 1440);
  useEffect(() => {
    const host = pageRef.current?.parentElement;
    if (!host || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setIsWide(host.clientWidth >= 1400));
    ro.observe(host);
    return () => ro.disconnect();
  }, []);
  const [metricsHidden, setMetricsHidden] = useState(() => { try { return localStorage.getItem("fwt-metrics-hidden") === "1"; } catch { return false; } });
  const toggleMetrics = () => setMetricsHidden(h => { try { localStorage.setItem("fwt-metrics-hidden", h ? "0" : "1"); } catch {} return !h; });
  useEffect(() => { if (!editMode) setForm(project); }, [project, editMode]);
  useEffect(() => {
    const handler = () => setIsMobile(window.innerWidth < 768);
    window.addEventListener("resize", handler);
    return () => window.removeEventListener("resize", handler);
  }, []);

  const clProg = checklistProgress(checklistState(project, { schedule }));
  const showWorkflow = !!onPathSet && (jobRole === "admin" || jobRole === "foreman");
  const wfLate = showWorkflow ? jobSummary(project, { phases, schedule, laborPhases: LABOR_PHASES, money: !!perms?.seeFinancials }).overdue.length : 0;
  const checklistLabel = `Checklist ${clProg.pct}%`;
  const drawOutbox = useDrawingOutbox();
  const redlinesToReview = perms?.isAdminRole ? pendingRedlines(project, drawOutbox) : 0;
  /* ── Navigation: sections + sub-views (see projectNav.js) ── */
  const role = jobRole || perms?.jobRole || "admin";
  const sections = buildSections({ jobRole: role, phaseId: project.phaseId, flags: { workflow: showWorkflow, checklist: !!onChecklistSet, schedule: !!schedule, money: canSeeMoney } });
  const allSubs = sections.flatMap(s => s.subs.map(sub => sub.id));
  // "notes" (Activity) lives in the History drawer now — old links still land there.
  const [showHistory, setShowHistory] = useState(false);
  useEffect(() => { if (detailTab === "notes") { setShowHistory(true); setDetailTab("overview"); } }, [detailTab]);
  const visibleTab = allSubs.includes(detailTab) ? detailTab : "overview";
  const cp = phaseMap[project.phaseId];
  const currentSection = sections.find(s => s.subs.some(sub => sub.id === visibleTab)) || sections[0];
  const currentSub = currentSection.subs.find(sub => sub.id === visibleTab) || currentSection.subs[0];
  // Remember the last sub-view per section for this visit (e.g. Scope → RFIs).
  const lastSub = useRef({});
  useEffect(() => { lastSub.current[currentSection.id] = visibleTab; }, [visibleTab, currentSection.id]);
  useEffect(() => { lastSub.current = {}; }, [project.id]);
  const openSection = sec => setDetailTab(lastSub.current[sec.id] && sec.subs.some(s => s.id === lastSub.current[sec.id]) ? lastSub.current[sec.id] : defaultSub(sec, project.phaseId));
  const openTab = id => {
    if (id === "notes") { setShowHistory(true); return; }
    if (allSubs.includes(id)) setDetailTab(id);
  };

  /* ── Status used by the header, rail badges and Overview strip ── */
  const log = logStatus(project, schedule || {});
  const openTasks = (project.tasks || []).filter(t => !t.done).length;
  const openPunch = (project.punchList || []).filter(p => !p.done).length;
  const billGap = (() => { if (!canSeeMoney) return false; const s = invoiceSnapshot(project); return s.contract > 0 && s.gapPct !== null && s.gapPct >= 0.15 && s.outstanding > 0; })();
  const badges = {
    dailylog: { dot: LOG_COLORS[log.state], title: logLabel(log) },
    workflow: wfLate ? { text: `${wfLate} late`, color: "#ef4444" } : (onChecklistSet ? { text: `${clProg.pct}%`, color: "#64748b" } : null),
    drawings: redlinesToReview ? { text: String(redlinesToReview), color: "#f59e0b", title: "Redlines to review" } : null,
    tasks: (openTasks + openPunch) ? { text: String(openTasks + openPunch), color: openPunch && isClosing(project.phaseId) ? "#ef4444" : "#64748b", title: `${openTasks} open task${openTasks === 1 ? "" : "s"} · ${openPunch} open punch` } : null,
    money: billGap ? { text: "bill", color: "#f59e0b", title: "Work is ahead of billing" } : null,
  };
  const subBadge = {
    workflow: wfLate ? `${wfLate} late` : "",
    checklist: `${clProg.pct}%`,
    tasks: openTasks ? String(openTasks) : "",
    punchlist: openPunch ? String(openPunch) : "",
    photos: String((project.photoLog || []).length + (project.dailyLogs || []).reduce((n, l) => n + (l.photos || []).length, 0) || ""),
  };
  // Foremen with a log due go straight to writing it; everyone else opens the Daily Log section.
  const logBtnWrites = !!onWriteLog && role === "foreman" && (log.state === "due" || log.state === "missed");

  return (
    <div ref={pageRef} style={{ maxWidth: isMobile ? 940 : isWide && !metricsHidden ? 1520 : 1180, margin: "0 auto", padding: isMobile ? "14px 14px" : "20px 24px" }}>
      {/* Header — stacks vertically on mobile */}
      <div style={{ display: "flex", flexDirection: isMobile ? "column" : "row", alignItems: isMobile ? "stretch" : "flex-start", justifyContent: "space-between", marginBottom: 16, gap: 12 }}>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 4, flexWrap: "wrap" }}>
            <h1 style={{ fontSize: isMobile ? 20 : 22, fontWeight: 700, color: "#fff", fontFamily: "'Outfit',sans-serif", margin: 0, lineHeight: 1.2, wordBreak: "break-word" }}>{project.jobNumber && <span style={{ color: "#69BE28", marginRight: 8 }}>#{project.jobNumber}</span>}{project.name}</h1>
            {cp && <span style={{ fontSize: 12, padding: "4px 12px", borderRadius: 20, background: cp.color + "22", color: cp.color, fontWeight: 600, whiteSpace: "nowrap" }}>{cp.name}</span>}
          </div>
          <div style={{ fontSize: 14, color: "#94a3b8" }}>{project.customer}</div>
        </div>
        <div style={{ display: "flex", gap: 8, flexShrink: 0, flexWrap: isMobile ? "wrap" : "nowrap" }}>
          {/* Daily log — always one click away, with today's status */}
          <button onClick={() => logBtnWrites ? onWriteLog(project.id) : openTab("dailylog")} title={logBtnWrites ? "Write today's log for this job" : log.last ? `Last log ${log.last}` : "No logs yet"}
            style={{ flex: isMobile ? "1 1 100%" : "0 0 auto", padding: isMobile ? "10px 14px" : "7px 14px", borderRadius: 8, border: `1px solid ${LOG_COLORS[log.state]}88`, background: LOG_COLORS[log.state] + "18", color: log.state === "idle" ? "#cbd5e1" : "#fff", fontSize: 13, fontWeight: 700, cursor: "pointer", fontFamily: "inherit", display: "flex", alignItems: "center", justifyContent: "center", gap: 7, minHeight: isMobile ? 44 : "auto", whiteSpace: "nowrap" }}>
            <span style={{ width: 8, height: 8, borderRadius: "50%", background: LOG_COLORS[log.state], flexShrink: 0 }} />
            {logBtnWrites ? <><PencilLine size={14} /> {log.state === "missed" ? logLabel(log) : "Write today's log"}</> : <><BookOpen size={14} /> {logLabel(log)}</>}
          </button>
          <button onClick={() => setShowHistory(true)} title="Activity & notes" style={{ flex: isMobile ? 1 : "0 0 auto", padding: isMobile ? "10px 14px" : "7px 12px", borderRadius: 8, border: "1px solid #1A3050", background: "#0F2444", color: "#cbd5e1", fontSize: 13, fontWeight: 600, cursor: "pointer", fontFamily: "inherit", display: "flex", alignItems: "center", justifyContent: "center", gap: 6, minHeight: isMobile ? 44 : "auto" }}><History size={14} />{isMobile && " Activity"}</button>
          <button onClick={() => { setForm(project); setEditMode(!editMode); }} style={{ flex: isMobile ? 1 : "0 0 auto", padding: isMobile ? "10px 14px" : "7px 14px", borderRadius: 8, border: "1px solid #1A3050", background: "#0F2444", color: "#cbd5e1", fontSize: 13, fontWeight: 600, cursor: "pointer", fontFamily: "inherit", display: "flex", alignItems: "center", justifyContent: "center", gap: 6, minHeight: isMobile ? 44 : "auto" }}><Edit2 size={14} /> Edit</button>
          {!confirmDelete ? <button onClick={() => setConfirmDelete(true)} style={{ flex: isMobile ? 1 : "0 0 auto", padding: isMobile ? "10px 14px" : "7px 14px", borderRadius: 8, border: "1px solid #7f1d1d", background: "transparent", color: "#ef4444", fontSize: 13, fontWeight: 600, cursor: "pointer", fontFamily: "inherit", display: "flex", alignItems: "center", justifyContent: "center", gap: 6, minHeight: isMobile ? 44 : "auto" }}><Trash2 size={14} /> Delete</button>
          : <button onClick={onDelete} style={{ flex: isMobile ? 1 : "0 0 auto", padding: isMobile ? "10px 14px" : "7px 14px", borderRadius: 8, border: "none", background: "#dc2626", color: "#fff", fontSize: 13, cursor: "pointer", fontFamily: "inherit", fontWeight: 700, minHeight: isMobile ? 44 : "auto" }}>Confirm Delete</button>}
        </div>
      </div>

      {/* Phase row — on mobile, single button that opens picker; on desktop, pills */}
      {isMobile ? (
        <button
          onClick={() => setShowPhasePicker(true)}
          style={{
            width: "100%", padding: "12px 14px", borderRadius: 10,
            border: cp ? `2px solid ${cp.color}` : "1px solid #1A3050",
            background: cp ? cp.color + "11" : "#0F2444",
            color: "#fff", fontFamily: "inherit",
            fontSize: 14, fontWeight: 600,
            cursor: "pointer", marginBottom: 14,
            display: "flex", alignItems: "center", gap: 10,
            minHeight: 48,
          }}
        >
          <div style={{ width: 12, height: 12, borderRadius: "50%", background: cp?.color || "#64748b", flexShrink: 0 }} />
          <span style={{ flex: 1, textAlign: "left" }}>Phase: {cp?.name || "—"}</span>
          <span style={{ fontSize: 11, color: "#94a3b8", fontWeight: 500 }}>Tap to change</span>
        </button>
      ) : (
        <div style={{ display: "flex", gap: 4, marginBottom: 20, flexWrap: "wrap" }}>
          {phases.map(ph => (<button key={ph.id} onClick={() => onUpdate({ phaseId: ph.id })} style={{ padding: "5px 12px", borderRadius: 20, border: project.phaseId === ph.id ? `2px solid ${ph.color}` : "1px solid #1A3050", background: project.phaseId === ph.id ? ph.color + "22" : "transparent", color: project.phaseId === ph.id ? ph.color : "#64748b", fontSize: 11, fontWeight: 600, cursor: "pointer", fontFamily: "inherit" }}>{ph.name}</button>))}
        </div>
      )}

      {/* Move to Warranty — only shown when project is in Closeout phase and not yet handed off */}
      {project.phaseId === "closeout" && !project.movedToWarranty && (
        <div style={{
          background: "#0F2444",
          borderLeft: "4px solid #69BE28",
          borderRadius: 10,
          padding: isMobile ? "12px 14px" : "14px 18px",
          marginBottom: 14,
          display: "flex",
          flexDirection: isMobile ? "column" : "row",
          alignItems: isMobile ? "stretch" : "center",
          gap: 12,
        }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 13, fontWeight: 700, color: "#fff", marginBottom: 2, display: "flex", alignItems: "center", gap: 8 }}>
              <ShieldCheck size={16} style={{ color: "#69BE28" }} />
              Ready to hand off to warranty?
            </div>
            <div style={{ fontSize: 12, color: "#94a3b8" }}>
              Takes it off the Kanban board and starts a 1-year warranty today (adjustable). The job stays viewable from Warranties, including in Field Mode.
            </div>
          </div>
          <button
            onClick={() => {
              if (confirm(`Move "${project.name}" to warranty tracking?\n\nIt comes off the project board, but stays viewable from Warranties (and in Field Mode for foremen). Warranty starts today for 1 year — you can change the dates afterward.`)) {
                onUpdate({ movedToWarranty: true, warrantyStartDate: isoDay(new Date()) });
              }
            }}
            style={{
              padding: isMobile ? "12px 16px" : "10px 18px",
              borderRadius: 8,
              border: "none",
              background: "#69BE28",
              color: "#fff",
              fontSize: 13,
              fontWeight: 700,
              cursor: "pointer",
              fontFamily: "inherit",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: 6,
              minHeight: isMobile ? 44 : "auto",
              flexShrink: 0,
            }}
          >
            <ShieldCheck size={15} /> Move to Warranty
          </button>
        </div>
      )}

      {/* Already in warranty — status, end date, and (admins) term editing */}
      {project.movedToWarranty && (() => {
        const w = projectWarranty(project);
        const st = WARRANTY_STATUS[w.status];
        const termValue = project.warrantyEndDate ? "custom" : String(w.months);
        const btn = { padding: isMobile ? "12px 16px" : "9px 14px", borderRadius: 8, border: "1px solid #1A3050", background: "#0F2444", color: "#cbd5e1", fontSize: 12.5, fontWeight: 600, cursor: "pointer", fontFamily: "inherit", minHeight: isMobile ? 44 : "auto", flexShrink: 0 };
        const fld = { padding: "7px 10px", borderRadius: 8, border: "1px solid #1A3050", background: "#0A192F", color: "#e2e8f0", fontSize: 12.5, fontFamily: "inherit", outline: "none", colorScheme: "dark" };
        return (
          <div style={{ background: st.color + "11", borderLeft: `4px solid ${st.color}`, borderRadius: 10, padding: isMobile ? "12px 14px" : "14px 18px", marginBottom: 14 }}>
            <div style={{ display: "flex", flexDirection: isMobile ? "column" : "row", alignItems: isMobile ? "stretch" : "center", gap: 12 }}>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: st.color, marginBottom: 2, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <ShieldCheck size={16} />
                  {w.status === "expired" ? "Warranty ended" : "In warranty"}
                  <span style={{ fontSize: 12, fontWeight: 700 }}>· {daysLeftLabel(w)}</span>
                </div>
                <div style={{ fontSize: 12, color: "#94a3b8" }}>
                  {fmtDay(w.start)} → <strong style={{ color: "#e2e8f0" }}>{fmtDay(w.end)}</strong>
                  {w.custom ? " (custom end date)" : ` (${w.months % 12 === 0 ? `${w.months / 12}-year` : `${w.months}-month`} term)`}
                  . Off the project board; open it any time from Warranties.
                </div>
              </div>
              {canManageWarranty && (
                <div style={{ display: "flex", gap: 8, flexDirection: isMobile ? "column" : "row" }}>
                  <button onClick={() => setEditWarranty(!editWarranty)} style={btn}>{editWarranty ? "Done" : "Edit dates"}</button>
                  <button onClick={() => { if (confirm("Return this project to the active board?")) onUpdate({ movedToWarranty: false }); }} style={btn}>Return to Active</button>
                </div>
              )}
            </div>
            {canManageWarranty && editWarranty && (
              <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginTop: 12, paddingTop: 12, borderTop: "1px solid #1A305088", alignItems: "flex-end" }}>
                <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 10, fontWeight: 600, color: "#64748b", textTransform: "uppercase" }}>
                  Start date
                  <input type="date" style={fld} value={isoDay(w.start)} onChange={e => e.target.value && onUpdate({ warrantyStartDate: e.target.value })} />
                </label>
                <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 10, fontWeight: 600, color: "#64748b", textTransform: "uppercase" }}>
                  Term
                  <select style={fld} value={termValue} onChange={e => {
                    const v = e.target.value;
                    if (v === "custom") onUpdate({ warrantyEndDate: isoDay(w.end || new Date()) });
                    else onUpdate({ warrantyMonths: parseInt(v), warrantyEndDate: null });
                  }}>
                    {WARRANTY_TERMS.map(m => <option key={m} value={m}>{m / 12} year{m > 12 ? "s" : ""}{m === 12 ? " (standard)" : ""}</option>)}
                    {!WARRANTY_TERMS.includes(w.months) && !project.warrantyEndDate && <option value={w.months}>{w.months} months</option>}
                    <option value="custom">Custom end date…</option>
                  </select>
                </label>
                {project.warrantyEndDate && (
                  <label style={{ display: "flex", flexDirection: "column", gap: 4, fontSize: 10, fontWeight: 600, color: "#64748b", textTransform: "uppercase" }}>
                    End date
                    <input type="date" style={fld} value={isoDay(w.end)} onChange={e => e.target.value && onUpdate({ warrantyEndDate: e.target.value })} />
                  </label>
                )}
              </div>
            )}
          </div>
        );
      })()}

      {/* Sections — desktop: left rail, everything visible; mobile: "Jump to" sheet */}
      {isMobile && (
        <button
          onClick={() => setShowTabPicker(true)}
          style={{
            width: "100%", padding: "12px 14px", borderRadius: 10,
            border: "1px solid #69BE28",
            background: "#69BE2811",
            color: "#fff", fontFamily: "inherit",
            fontSize: 14, fontWeight: 600,
            cursor: "pointer", marginBottom: 14,
            display: "flex", alignItems: "center", gap: 10,
            minHeight: 48,
          }}
        >
          <SectionIcon id={currentSection.id} size={16} style={{ color: "#82CC4A", flexShrink: 0 }} />
          <span style={{ flex: 1, textAlign: "left" }}>{currentSection.label}</span>
          <ChevronDown size={18} style={{ color: "#82CC4A" }} />
        </button>
      )}

      <div style={{ display: "flex", gap: 18, alignItems: "flex-start" }}>
        {!isMobile && (
          <nav aria-label="Project sections" style={{ width: 196, flexShrink: 0, position: "sticky", top: 12, display: "flex", flexDirection: "column", gap: 2 }}>
            {sections.map(sec => {
              const active = sec.id === currentSection.id;
              return (
                <button key={sec.id} onClick={() => openSection(sec)} aria-current={active ? "page" : undefined}
                  style={{ display: "flex", alignItems: "center", gap: 9, width: "100%", padding: "9px 10px", borderRadius: 8, border: "none", borderLeft: active ? "3px solid #69BE28" : "3px solid transparent", background: active ? "#0F2444" : "transparent", color: active ? "#fff" : "#94a3b8", fontSize: 13, fontWeight: active ? 700 : 600, cursor: "pointer", fontFamily: "inherit", textAlign: "left" }}>
                  <SectionIcon id={sec.id} size={15} style={{ color: active ? "#82CC4A" : "#64748b", flexShrink: 0 }} />
                  <span style={{ flex: 1, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{sec.label}</span>
                  <RailBadge b={badges[sec.id]} />
                </button>
              );
            })}
          </nav>
        )}

        <div style={{ flex: 1, minWidth: 0, background: "#0F2444", borderRadius: 12, border: "1px solid #1A3050", padding: isMobile ? 14 : 20 }}>
          {currentSection.subs.length > 1 && (
            <div role="tablist" style={{ display: "flex", gap: 4, marginBottom: 16, padding: 3, background: "#0A192F", borderRadius: 9, width: isMobile ? "100%" : "fit-content", maxWidth: "100%", overflowX: "auto" }}>
              {currentSection.subs.map(sub => {
                const on = sub.id === currentSub.id;
                return (
                  <button key={sub.id} role="tab" aria-selected={on} onClick={() => setDetailTab(sub.id)}
                    style={{ flex: isMobile ? 1 : "0 0 auto", padding: isMobile ? "9px 10px" : "6px 14px", borderRadius: 7, border: "none", background: on ? "#1A3050" : "transparent", color: on ? "#fff" : "#64748b", fontSize: 12.5, fontWeight: 700, cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap", display: "flex", alignItems: "center", justifyContent: "center", gap: 6, minHeight: isMobile ? 40 : "auto" }}>
                    {sub.label}
                    {subBadge[sub.id] && <span style={{ fontSize: 10.5, fontWeight: 800, color: sub.id === "workflow" ? "#ef4444" : on ? "#82CC4A" : "#475569" }}>{subBadge[sub.id]}</span>}
                  </button>
                );
              })}
            </div>
          )}

          {visibleTab === "overview" && <>
            {!editMode && <AttentionStrip items={[
              log.state === "missed" && { key: "log", color: LOG_COLORS.missed, text: `Daily log missing for ${log.missed.length} scheduled day${log.missed.length === 1 ? "" : "s"}`, sub: log.missed.slice(-3).map(d => new Date(d + "T12:00:00").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })).join(", "), go: "dailylog" },
              log.state === "due" && { key: "log", color: LOG_COLORS.due, text: "Crew is scheduled today — no log yet", go: "dailylog" },
              wfLate > 0 && { key: "wf", color: "#ef4444", text: `${wfLate} workflow step${wfLate === 1 ? "" : "s"} late`, go: "workflow" },
              redlinesToReview > 0 && { key: "red", color: "#f59e0b", text: `${redlinesToReview} redline${redlinesToReview === 1 ? "" : "s"} to review`, go: "drawings" },
              openPunch > 0 && isClosing(project.phaseId) && { key: "punch", color: "#ef4444", text: `${openPunch} open punch item${openPunch === 1 ? "" : "s"}`, go: "punchlist" },
              billGap && { key: "bill", color: "#f59e0b", text: "Work is ahead of billing", go: "invoices" },
            ].filter(Boolean)} onGo={openTab} isMobile={isMobile} />}
            {!editMode && <WhereWeStand project={project} phaseMap={phaseMap} schedule={schedule || {}} canSeeMoney={canSeeMoney} laborPhases={LABOR_PHASES} onUpdate={onUpdate} myName={myName} onOpenTab={openTab} isMobile={isMobile} />}
            <OverviewTab project={project} form={form} setForm={setForm} editMode={editMode} setEditMode={setEditMode} onUpdate={onUpdate} teamRoster={teamRoster} isMobile={isMobile} canSeeMoney={canSeeMoney} />
          </>}
          {visibleTab === "schedule" && <ScheduleTab project={project} schedule={schedule || {}} teamRoster={teamRoster} projects={projects || []} onScheduleChange={onScheduleChange} canSchedule={canSchedule} isMobile={isMobile} />}
          {visibleTab === "workflow" && showWorkflow && <WorkflowTab project={project} phases={phases} jobRole={jobRole} canSeeMoney={!!perms?.seeFinancials} myName={myName} schedule={schedule || {}} onSet={onPathSet} onUpdate={onUpdate} genId={genId} isMobile={isMobile} />}
          {visibleTab === "checklist" && <ChecklistTab project={project} jobRole={role} myName={myName} schedule={schedule || {}} onSet={onChecklistSet} isMobile={isMobile} />}
          {visibleTab === "hours" && <HoursTab project={project} onUpdate={onUpdate} />}
          {visibleTab === "materials" && <MaterialsTab canSeeMoney={canSeeMoney} project={project} onUpdate={onUpdate} />}
          {visibleTab === "invoices" && <InvoiceTab project={project} onUpdate={onUpdate} />}
          {visibleTab === "changeorders" && <ChangeOrdersTab project={project} onUpdate={onUpdate} />}
          {visibleTab === "scope" && <ScopeTab project={project} onUpdate={onUpdate} canSeeMoney={canSeeMoney} onOpenTab={openTab} />}
          {visibleTab === "tasks" && <TasksTab project={project} onUpdate={onUpdate} teamRoster={teamRoster} myName={myName} />}
          {visibleTab === "dailylog" && <DailyLogTab project={project} onUpdate={onUpdate} log={log} onWriteLog={onWriteLog && (role === "foreman" || role === "admin") ? () => onWriteLog(project.id) : null} />}
          {visibleTab === "photos" && <PhotoLogTab project={project} onUpdate={onUpdate} />}
          {visibleTab === "rfis" && <RFITab project={project} onUpdate={onUpdate} />}
          {visibleTab === "profit" && <ProfitTab project={project} />}
          {visibleTab === "punchlist" && <PunchListTab project={project} onUpdate={onUpdate} />}
          {visibleTab === "docs" && <DocsTab project={project} onUpdate={onUpdate} />}
          {visibleTab === "drawings" && <DrawingsTab project={project} myName={myName} perms={perms} onUpdate={onUpdate} isMobile={isMobile} />}
        </div>
        {isWide && <ProjectMetrics project={project} schedule={schedule || {}} phases={phases} laborPhases={LABOR_PHASES} canSeeMoney={canSeeMoney} onOpen={openTab} collapsed={metricsHidden} onToggle={toggleMetrics} />}
      </div>

      {/* History drawer — Activity notes, opened from the header */}
      {showHistory && (
        <>
          <div onClick={() => setShowHistory(false)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 200 }} />
          <aside aria-label="Activity" style={isMobile
            ? { position: "fixed", left: 0, right: 0, bottom: 0, maxHeight: "80vh", overflowY: "auto", background: "#0F2444", borderTop: "1px solid #334155", borderRadius: "16px 16px 0 0", padding: 16, paddingBottom: "max(16px, env(safe-area-inset-bottom))", zIndex: 201 }
            : { position: "fixed", top: 0, right: 0, bottom: 0, width: 420, maxWidth: "92vw", overflowY: "auto", background: "#0F2444", borderLeft: "1px solid #334155", padding: 20, zIndex: 201, boxShadow: "-12px 0 32px rgba(0,0,0,0.35)" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14 }}>
              <div style={{ fontSize: 15, fontWeight: 700, color: "#fff", display: "flex", alignItems: "center", gap: 8 }}><History size={16} style={{ color: "#82CC4A" }} /> Activity</div>
              <button onClick={() => setShowHistory(false)} style={{ width: 36, height: 36, borderRadius: 8, border: "none", background: "#0A192F", color: "#94a3b8", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}><X size={18} /></button>
            </div>
            <NotesTab project={project} onUpdate={onUpdate} />
          </aside>
        </>
      )}

      {/* Bottom-sheet pickers — mobile only */}
      {showTabPicker && (
        <>
          <div onClick={() => setShowTabPicker(false)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 200 }} />
          <div style={{ position: "fixed", left: 0, right: 0, bottom: 0, background: "#0F2444", borderTop: "1px solid #334155", borderRadius: "16px 16px 0 0", padding: 16, paddingBottom: "max(16px, env(safe-area-inset-bottom))", zIndex: 201, maxHeight: "75vh", overflowY: "auto" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
              <div style={{ fontSize: 15, fontWeight: 700, color: "#fff" }}>Jump to section</div>
              <button onClick={() => setShowTabPicker(false)} style={{ width: 40, height: 40, borderRadius: 8, border: "none", background: "#0A192F", color: "#94a3b8", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}><X size={20} /></button>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
              {sections.map(sec => {
                const on = sec.id === currentSection.id;
                return (
                  <button
                    key={sec.id}
                    onClick={() => { openSection(sec); setShowTabPicker(false); }}
                    style={{
                      display: "flex", alignItems: "center", gap: 10,
                      padding: "12px 12px",
                      borderRadius: 10,
                      border: on ? "2px solid #69BE28" : "1px solid #334155",
                      background: on ? "#69BE2822" : "#0A192F",
                      color: on ? "#82CC4A" : "#cbd5e1",
                      cursor: "pointer", fontFamily: "inherit",
                      fontSize: 13, fontWeight: 600,
                      minHeight: 48, textAlign: "left",
                    }}
                  >
                    <SectionIcon id={sec.id} size={16} style={{ flexShrink: 0 }} />
                    <span style={{ flex: 1 }}>{sec.label}</span>
                    <RailBadge b={badges[sec.id]} />
                  </button>
                );
              })}
            </div>
          </div>
        </>
      )}

      {showPhasePicker && (
        <>
          <div onClick={() => setShowPhasePicker(false)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 200 }} />
          <div style={{ position: "fixed", left: 0, right: 0, bottom: 0, background: "#0F2444", borderTop: "1px solid #334155", borderRadius: "16px 16px 0 0", padding: 16, paddingBottom: "max(16px, env(safe-area-inset-bottom))", zIndex: 201, maxHeight: "75vh", overflowY: "auto" }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
              <div style={{ fontSize: 15, fontWeight: 700, color: "#fff" }}>Move to phase</div>
              <button onClick={() => setShowPhasePicker(false)} style={{ width: 40, height: 40, borderRadius: 8, border: "none", background: "#0A192F", color: "#94a3b8", cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center" }}><X size={20} /></button>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {phases.map(ph => {
                const isCurrent = ph.id === project.phaseId;
                return (
                  <button
                    key={ph.id}
                    onClick={() => { if (!isCurrent) onUpdate({ phaseId: ph.id }); setShowPhasePicker(false); }}
                    style={{
                      display: "flex", alignItems: "center", gap: 12,
                      padding: "14px 14px", borderRadius: 10,
                      border: isCurrent ? `2px solid ${ph.color}` : "1px solid #334155",
                      background: isCurrent ? ph.color + "22" : "#0A192F",
                      cursor: isCurrent ? "default" : "pointer",
                      fontFamily: "inherit", minHeight: 56, textAlign: "left",
                      opacity: isCurrent ? 0.7 : 1,
                    }}
                  >
                    <div style={{ width: 14, height: 14, borderRadius: "50%", background: ph.color, flexShrink: 0 }} />
                    <span style={{ flex: 1, fontSize: 15, color: "#fff", fontWeight: 600 }}>{ph.name}</span>
                    {isCurrent && <span style={{ fontSize: 11, color: ph.color, fontWeight: 700, textTransform: "uppercase" }}>Current</span>}
                  </button>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/* ── OVERVIEW ── */
function OverviewTab({ project, form, setForm, editMode, setEditMode, onUpdate, teamRoster, isMobile, canSeeMoney = true }) {
  const gridCols = isMobile ? "1fr" : "1fr 1fr";
  if (editMode) return (
    <div style={{ display: "grid", gridTemplateColumns: gridCols, gap: 16 }}>
      <div><label style={lS}>Project Name</label><input style={iS} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} /></div>
      <div><label style={lS}>Job Number</label><input style={iS} value={form.jobNumber || ""} onChange={e => setForm({ ...form, jobNumber: e.target.value })} placeholder="260300" /></div>
      <div><label style={lS}>Customer</label><input style={iS} value={form.customer} onChange={e => setForm({ ...form, customer: e.target.value })} /></div>
      <div><label style={lS}>Contact</label><input style={iS} value={form.contactName} onChange={e => setForm({ ...form, contactName: e.target.value })} /></div>
      <div><label style={lS}>Phone</label><input style={iS} value={form.contactPhone} onChange={e => setForm({ ...form, contactPhone: e.target.value })} /></div>
      <div><label style={lS}>Email</label><input style={iS} value={form.contactEmail} onChange={e => setForm({ ...form, contactEmail: e.target.value })} /></div>
      <div><label style={lS}>Site Address</label><input style={iS} value={form.siteAddress} onChange={e => setForm({ ...form, siteAddress: e.target.value })} /></div>
      <div><label style={lS}>Anticipated Start</label><input type="date" style={{ ...iS, colorScheme: "dark" }} value={form.anticipatedStart || ""} onChange={e => setForm({ ...form, anticipatedStart: e.target.value })} /></div>
      <div><label style={lS}>Type</label><select style={iS} value={form.type} onChange={e => setForm({ ...form, type: e.target.value })}><option value="retrofit">Retrofit</option><option value="new-construction">New Construction</option></select></div>
      <div><label style={lS}>Prevailing Wage</label><label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, color: "#e2e8f0", cursor: "pointer", padding: "9px 0" }}><input type="checkbox" checked={!!form.prevailingWage} onChange={e => setForm({ ...form, prevailingWage: e.target.checked })} /> Prevailing wage job <span style={{ color: "#64748b", fontSize: 11.5 }}>(set from the PIF on import)</span></label></div>
      <div><label style={lS}>Systems</label><div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>{PROJECT_TYPES.map(pt => (<button key={pt} onClick={() => { const t = form.projectTypes || []; setForm({ ...form, projectTypes: t.includes(pt) ? t.filter(x => x !== pt) : [...t, pt] }); }} style={{ padding: "4px 10px", borderRadius: 6, border: "1px solid #1A3050", fontSize: 11, cursor: "pointer", fontFamily: "inherit", background: (form.projectTypes || []).includes(pt) ? "#69BE28" : "transparent", color: (form.projectTypes || []).includes(pt) ? "#fff" : "#94a3b8" }}>{pt}</button>))}</div></div>
      <div style={{ gridColumn: "1/-1", marginTop: 6 }}>
        <div style={{ fontSize: 11, fontWeight: 700, color: "#69BE28", textTransform: "uppercase", letterSpacing: "0.06em", marginBottom: 8, display: "flex", alignItems: "center", gap: 6 }}>⚡ Site Info — shows on techs' Field Mode home screen</div>
        <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr", gap: 12 }}>
          <div><label style={lS}>Gate Code</label><input style={iS} value={form.siteInfo?.gateCode || ""} onChange={e => setForm({ ...form, siteInfo: { ...(form.siteInfo || {}), gateCode: e.target.value } })} placeholder="#4482" /></div>
          <div><label style={lS}>Lockbox</label><input style={iS} value={form.siteInfo?.lockbox || ""} onChange={e => setForm({ ...form, siteInfo: { ...(form.siteInfo || {}), lockbox: e.target.value } })} placeholder="2580 — N. office door" /></div>
          <div><label style={lS}>Site Contact</label><input style={iS} value={form.siteInfo?.siteContact || ""} onChange={e => setForm({ ...form, siteInfo: { ...(form.siteInfo || {}), siteContact: e.target.value } })} placeholder="Mark R. · (425) 555-0142" /></div>
          <div><label style={lS}>IDF / Head End Location</label><input style={iS} value={form.siteInfo?.idf || ""} onChange={e => setForm({ ...form, siteInfo: { ...(form.siteInfo || {}), idf: e.target.value } })} placeholder="Bldg C, 2nd flr closet" /></div>
          <div style={{ gridColumn: "1/-1" }}><label style={lS}>Parking / Access Warning</label><input style={iS} value={form.siteInfo?.parking || ""} onChange={e => setForm({ ...form, siteInfo: { ...(form.siteInfo || {}), parking: e.target.value } })} placeholder="Behind Bldg D — towing enforced" /></div>
        </div>
      </div>
      <div><label style={lS}>Project Manager</label><input style={iS} value={form.projectManager || ""} onChange={e => setForm({ ...form, projectManager: e.target.value })} placeholder="Austin" /></div>
      <div><label style={lS}>Estimator</label><input style={iS} value={form.estimator || ""} onChange={e => setForm({ ...form, estimator: e.target.value })} placeholder="Tim" /></div>
      <div><label style={lS}>Target Completion</label><input type="date" style={{ ...iS, colorScheme: "dark" }} value={form.targetCompletion || ""} onChange={e => setForm({ ...form, targetCompletion: e.target.value })} /></div>
      <div><label style={lS}>Permit # / AHJ</label><input style={iS} value={form.permitNumber || ""} onChange={e => setForm({ ...form, permitNumber: e.target.value })} placeholder="ELEC-26-0412 · City of University Place" /></div>
      <OtherContactsEditor form={form} setForm={setForm} isMobile={isMobile} />
      {canSeeMoney && (
        <div style={{ gridColumn: "1/-1", marginTop: 6 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: "#94a3b8", textTransform: "uppercase", letterSpacing: "0.06em", marginBottom: 8 }}>Contract & billing</div>
          <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr", gap: 12 }}>
            <div><label style={lS}>PO / Contract #</label><input style={iS} value={form.poNumber || ""} onChange={e => setForm({ ...form, poNumber: e.target.value })} placeholder="PO 4471 or executed contract #" /></div>
            <div><label style={lS}>Payment Terms</label><input style={iS} value={form.paymentTerms || ""} onChange={e => setForm({ ...form, paymentTerms: e.target.value })} placeholder="Net 30, progress billing" /></div>
            <div><label style={lS}>Billing Contact</label><input style={iS} value={form.billingContact || ""} onChange={e => setForm({ ...form, billingContact: e.target.value })} /></div>
            <div><label style={lS}>Invoices To (email)</label><input style={iS} value={form.billingEmail || ""} onChange={e => setForm({ ...form, billingEmail: e.target.value })} placeholder="invoices@customer.com" /></div>
            <div style={{ gridColumn: "1/-1" }}><label style={lS}>Billing Address</label><input style={iS} value={form.billingAddress || ""} onChange={e => setForm({ ...form, billingAddress: e.target.value })} /></div>
            <div><label style={lS}>Sales Tax</label><label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, color: "#e2e8f0", cursor: "pointer", padding: "9px 0" }}><input type="checkbox" checked={!!form.taxable} onChange={e => setForm({ ...form, taxable: e.target.checked })} /> Taxable job <span style={{ color: "#64748b", fontSize: 11.5 }}>(WA sales tax on each invoice)</span></label></div>
          </div>
        </div>
      )}
      <div><label style={lS}>Bid Amount</label><input style={iS} value={form.bidAmount} onChange={e => setForm({ ...form, bidAmount: e.target.value })} placeholder="$" /></div>
      <div><label style={lS}>Contract Amount</label><input style={iS} value={form.contractAmount} onChange={e => setForm({ ...form, contractAmount: e.target.value })} placeholder="$" /></div>
      <div style={{ gridColumn: "1/-1", display: "flex", gap: 8, justifyContent: "flex-end" }}><button onClick={() => setEditMode(false)} style={{ padding: "8px 20px", borderRadius: 8, border: "1px solid #1A3050", background: "transparent", color: "#94a3b8", fontSize: 13, cursor: "pointer", fontFamily: "inherit" }}>Cancel</button><button onClick={() => { onUpdate(form); setEditMode(false); }} style={{ padding: "8px 20px", borderRadius: 8, border: "none", background: "#69BE28", color: "#fff", fontSize: 13, fontWeight: 600, cursor: "pointer", fontFamily: "inherit" }}>Save</button></div>
    </div>
  );
  return (
    <div style={{ display: "grid", gridTemplateColumns: gridCols, gap: isMobile ? 14 : 20 }}>
      <IR icon={Building2} label="Customer" value={project.customer} /><IR icon={User} label="Contact" value={project.contactName} />
      <IR icon={Phone} label="Phone" value={project.contactPhone} /><IR icon={Mail} label="Email" value={project.contactEmail} />
      <IR icon={MapPin} label="Site Address" value={project.siteAddress} /><IR icon={Layers} label="Type" value={(project.type === "retrofit" ? "Retrofit" : "New Construction") + (project.prevailingWage ? " · Prevailing wage" : "")} />
      <IR icon={CalendarDays} label="Anticipated Start" value={project.anticipatedStart ? new Date(project.anticipatedStart + "T12:00:00").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" }) : ""} />
      {project.targetCompletion && <IR icon={CalendarDays} label="Target Completion" value={new Date(project.targetCompletion + "T12:00:00").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" })} />}
      {(project.projectManager || project.estimator) && <IR icon={User} label="PM / Estimator" value={[project.projectManager, project.estimator].filter(Boolean).join(" · ")} />}
      {project.permitNumber && <IR icon={FileText} label="Permit # / AHJ" value={project.permitNumber} />}
      {canSeeMoney && <><IR icon={DollarSign} label="Bid Amount" value={project.bidAmount} /><IR icon={DollarSign} label="Contract Amount" value={project.contractAmount} /></>}
      {otherContacts(project).length > 0 && (
        <div style={{ gridColumn: "1/-1" }}>
          <div style={lS}>Other Contacts</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {otherContacts(project).map((c, i) => (
              <div key={c.id || i} style={{ display: "flex", gap: 10, flexWrap: "wrap", fontSize: 13, color: "#e2e8f0" }}>
                <strong>{c.name}</strong>{c.role && <span style={{ color: "#94a3b8" }}>{c.role}</span>}
                {c.phone && <a href={`tel:${String(c.phone).replace(/[^\d+]/g, "")}`} style={{ color: "#82CC4A" }}>{c.phone}</a>}
                {c.email && <a href={`mailto:${c.email}`} style={{ color: "#82CC4A" }}>{c.email}</a>}
              </div>
            ))}
          </div>
        </div>
      )}
      {canSeeMoney && (project.poNumber || project.billingContact || project.billingEmail || project.billingAddress || project.paymentTerms || project.taxable) && (
        <div style={{ gridColumn: "1/-1", background: "#0A192F", border: "1px solid #1A3050", borderRadius: 10, padding: "12px 14px" }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: "#94a3b8", textTransform: "uppercase", letterSpacing: "0.06em", marginBottom: 8 }}>Contract & billing</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 20px", fontSize: 12.5, color: "#94a3b8" }}>
            <span>PO / Contract # <strong style={{ color: project.poNumber ? "#e2e8f0" : "#f59e0b" }}>{project.poNumber || "not entered"}</strong></span>
            {project.paymentTerms && <span>Terms <strong style={{ color: "#e2e8f0" }}>{project.paymentTerms}</strong></span>}
            <span>Sales tax <strong style={{ color: "#e2e8f0" }}>{project.taxable ? "Taxable" : "Not taxable"}</strong></span>
            {project.billingContact && <span>Billing <strong style={{ color: "#e2e8f0" }}>{project.billingContact}</strong></span>}
            {project.billingEmail && <span>Invoices to <a href={`mailto:${project.billingEmail}`} style={{ color: "#82CC4A" }}>{project.billingEmail}</a></span>}
            {project.billingAddress && <span>{project.billingAddress}</span>}
          </div>
        </div>
      )}
      {project.siteInfo && (project.siteInfo.gateCode || project.siteInfo.lockbox || project.siteInfo.siteContact || project.siteInfo.idf || project.siteInfo.parking) && (
        <div style={{ gridColumn: "1/-1", background: "#69BE2808", border: "1px solid #69BE2833", borderRadius: 10, padding: "12px 14px" }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: "#69BE28", textTransform: "uppercase", letterSpacing: "0.06em", marginBottom: 8 }}>⚡ Site Info (Field Mode)</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 18px", fontSize: 12.5, color: "#94a3b8" }}>
            {project.siteInfo.gateCode && <span>🔑 Gate <strong style={{ color: "#e2e8f0" }}>{project.siteInfo.gateCode}</strong></span>}
            {project.siteInfo.lockbox && <span>🔒 <strong style={{ color: "#e2e8f0" }}>{project.siteInfo.lockbox}</strong></span>}
            {project.siteInfo.siteContact && <span>📞 <strong style={{ color: "#e2e8f0" }}>{project.siteInfo.siteContact}</strong></span>}
            {project.siteInfo.idf && <span>🖥 <strong style={{ color: "#e2e8f0" }}>{project.siteInfo.idf}</strong></span>}
            {project.siteInfo.parking && <span style={{ color: "#f59e0b" }}>🚧 {project.siteInfo.parking}</span>}
          </div>
        </div>
      )}
      <div style={{ gridColumn: "1/-1" }}><div style={lS}>Systems</div><div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>{(project.projectTypes || []).map(t => <span key={t} style={{ fontSize: 12, padding: "4px 10px", borderRadius: 6, background: "#69BE2822", color: "#82CC4A" }}>{t}</span>)}{!project.projectTypes?.length && <span style={{ fontSize: 12, color: "#475569" }}>None</span>}</div></div>
      <div style={{ gridColumn: "1/-1" }}><div style={lS}>Team</div><div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>{(project.teamMembers || []).map(tm => (<span key={tm} style={{ fontSize: 12, padding: "4px 10px", borderRadius: 6, background: "#1A3050", color: "#94a3b8", display: "flex", alignItems: "center", gap: 4 }}><User size={11} /> {tm}<button onClick={() => onUpdate({ teamMembers: project.teamMembers.filter(m => m !== tm) })} style={{ background: "none", border: "none", color: "#64748b", cursor: "pointer", padding: 0 }}><X size={11} /></button></span>))}</div>
      {teamRoster.length > 0 && <select style={{ ...iS, maxWidth: 200, marginTop: 8, fontSize: 12 }} value="" onChange={e => { if (e.target.value && !(project.teamMembers || []).includes(e.target.value)) onUpdate({ teamMembers: [...(project.teamMembers || []), e.target.value] }); }}><option value="">+ Assign</option>{teamRoster.filter(t => !(project.teamMembers || []).includes(t.name)).map(t => <option key={t.id} value={t.name}>{t.name}</option>)}</select>}</div>
    </div>
  );
}

/* ── HOURS ── */
function HoursTab({ project, onUpdate }) {
  /* Ledger model: `bid` is the only stored balance. `used` is computed from
     the project's daily logs (laborMath.js) plus a manual adjustment for
     office true-ups. Deleting or fixing a log self-corrects everything. */
  const lh = project.laborHours || {};
  const adj = project.laborAdjustments || {};
  function updBid(pid, v) { onUpdate({ laborHours: { ...lh, [pid]: { ...(lh[pid] || {}), bid: parseFloat(v) || 0 } } }); }
  function updAdj(pid, v) { onUpdate({ laborAdjustments: { ...adj, [pid]: parseFloat(v) || 0 } }); }
  const t = laborTotals(project, LABOR_PHASES);
  const hS = { ...iS, background: "#0A192F", textAlign: "center" };
  return (<div>
    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1fr", gap: 12, marginBottom: 24 }}><SC label={t.coHours ? "Bid + Change Orders" : "Total Bid"} value={`${t.bid.toFixed(1)}h`} color="#69BE28" /><SC label="Used" value={`${t.used.toFixed(1)}h`} color="#f59e0b" /><SC label="Remaining" value={`${t.remaining.toFixed(1)}h`} color={t.remaining < 0 ? "#ef4444" : "#10b981"} /><SC label="Complete" value={`${t.pctUsed}%`} color={t.pctUsed > 90 ? "#ef4444" : t.pctUsed > 70 ? "#f59e0b" : "#10b981"} /></div>
    <div style={{ fontSize: 11, color: "#64748b", marginBottom: 12 }}>Used hours come from submitted daily logs and self-correct when logs are edited or deleted. Use Adjust (±) for manual true-ups — it adds to Used.{t.coHours ? ` Approved change orders add ${t.coHours}h to the ${t.baseBid}h original bid; edit those hours on the Change Orders tab.` : ""}</div>
    <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1fr 1fr 1fr 1fr", gap: 8, padding: "0 12px 10px", fontSize: 11, fontWeight: 600, color: "#64748b", textTransform: "uppercase" }}><span>Phase</span><span style={{ textAlign: "center" }}>Bid</span><span style={{ textAlign: "center" }}>Logged</span><span style={{ textAlign: "center" }}>Adjust ±</span><span style={{ textAlign: "center" }}>Remaining</span><span style={{ textAlign: "center" }}>%</span></div>
    {LABOR_PHASES.map(lp => {
      const b = bidHours(project, lp.id), lg = loggedHours(project, lp.id), a = adjustment(project, lp.id);
      const u = usedHours(project, lp.id), r = remainingHours(project, lp.id);
      const p = b > 0 ? Math.round(u / b * 100) : 0, o = r < 0;
      return (
      <div key={lp.id} style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1fr 1fr 1fr 1fr", gap: 8, alignItems: "center", padding: "10px 12px", background: "#0A192F", borderRadius: 8, marginBottom: 4, border: o ? "1px solid #7f1d1d" : "1px solid transparent" }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: "#e2e8f0" }}>{lp.name}</span>
        <div>
          <input type="number" step="0.5" min="0" style={hS} value={baseBidHours(project, lp.id) || ""} onChange={e => updBid(lp.id, e.target.value)} placeholder="0" />
          {changeOrderHours(project, lp.id) !== 0 && <div title="Hours from approved change orders" style={{ textAlign: "center", fontSize: 10.5, fontWeight: 700, color: "#a78bfa", marginTop: 3 }}>{changeOrderHours(project, lp.id) > 0 ? "+" : ""}{changeOrderHours(project, lp.id)}h CO = {b}h</div>}
        </div>
        <div style={{ textAlign: "center", fontSize: 13, color: lg > 0 ? "#f59e0b" : "#475569", fontWeight: 600 }}>{lg.toFixed(1)}h</div>
        <input type="number" step="0.5" style={hS} value={a || ""} onChange={e => updAdj(lp.id, e.target.value)} placeholder="0" />
        <div style={{ textAlign: "center", fontSize: 13, color: o ? "#ef4444" : "#10b981", fontWeight: 700 }}>{r.toFixed(1)}h</div>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}><div style={{ flex: 1, height: 6, borderRadius: 3, background: "#1A3050", overflow: "hidden" }}><div style={{ width: `${Math.min(p, 100)}%`, height: "100%", borderRadius: 3, background: o ? "#ef4444" : p > 90 ? "#f59e0b" : "#10b981" }} /></div><span style={{ fontSize: 11, color: "#64748b", fontWeight: 600, minWidth: 28, textAlign: "right" }}>{p}%</span></div>
      </div>); })}
  </div>);
}

/* ── MATERIALS ── */
function MaterialsTab({ project, onUpdate, canSeeMoney = true }) {
  const [item, setItem] = useState(""); const [mfr, setMfr] = useState(""); const [qty, setQty] = useState(""); const [vendor, setVendor] = useState(""); const [status, setStatus] = useState("Pending Quote"); const [cost, setCost] = useState("");
  const [filter, setFilter] = useState("all"); const [editIdx, setEditIdx] = useState(null);
  const materials = project.materials || [];
  const sC = { "Pending Quote": "#f59e0b", Quoted: "#69BE28", "PO Issued": "#8b5cf6", Ordered: "#3b82f6", Backordered: "#ef4444", Shipped: "#0ea5e9", Delivered: "#10b981", Installed: "#6b7280", Returned: "#f06595" };
  function add() { if (!item.trim()) return; onUpdate({ materials: [...materials, { id: genId(), item: item.trim(), manufacturer: mfr, vendor, qtyNeeded: qty, qtyOnHand: "", poNumber: "", status, deliveryDate: "", cost, notes: "" }] }); setItem(""); setMfr(""); setQty(""); setVendor(""); setStatus("Pending Quote"); setCost(""); }
  function upd(idx, f, v) { onUpdate({ materials: materials.map((m, i) => i === idx ? { ...m, [f]: v } : m) }); }
  const filtered = filter === "all" ? materials : materials.filter(m => m.status === filter);
  const totalCost = materials.reduce((s, m) => s + (parseFloat(m.cost) || 0) * (parseInt(m.qtyNeeded) || 1), 0);
  return (<div>
    <div style={{ display: "grid", gridTemplateColumns: canSeeMoney ? "1fr 1fr 1fr 1fr" : "1fr 1fr 1fr", gap: 12, marginBottom: 16 }}><SC label="Items" value={materials.length} color="#69BE28" /><SC label="Delivered" value={materials.filter(m => m.status === "Delivered" || m.status === "Installed").length} color="#10b981" /><SC label="Backordered" value={materials.filter(m => m.status === "Backordered").length} color="#ef4444" />{canSeeMoney && <SC label="Est. Cost" value={`$${totalCost.toLocaleString()}`} color="#f59e0b" />}</div>
    <div style={{ display: "flex", gap: 4, marginBottom: 14, flexWrap: "wrap" }}>
      <button onClick={() => setFilter("all")} style={{ padding: "4px 10px", borderRadius: 20, border: filter === "all" ? "2px solid #69BE28" : "1px solid #1A3050", background: filter === "all" ? "#69BE2822" : "transparent", color: filter === "all" ? "#82CC4A" : "#64748b", fontSize: 11, fontWeight: 600, cursor: "pointer", fontFamily: "inherit" }}>All</button>
      {MATERIAL_STATUSES.map(s => { const c = materials.filter(m => m.status === s).length; return c > 0 ? <button key={s} onClick={() => setFilter(s)} style={{ padding: "4px 10px", borderRadius: 20, border: filter === s ? `2px solid ${sC[s]}` : "1px solid #1A3050", background: filter === s ? sC[s] + "22" : "transparent", color: filter === s ? sC[s] : "#64748b", fontSize: 11, fontWeight: 600, cursor: "pointer", fontFamily: "inherit" }}>{s} ({c})</button> : null; })}
    </div>
    {filtered.map(m => { const idx = materials.indexOf(m); return (
      <div key={m.id} style={{ background: "#0A192F", borderRadius: 10, border: "1px solid #1A3050", padding: "12px 14px", marginBottom: 6 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ fontSize: 10, padding: "2px 8px", borderRadius: 20, background: (sC[m.status] || "#6b7280") + "22", color: sC[m.status], fontWeight: 600 }}>{m.status}</span>
          <div style={{ flex: 1 }}><span style={{ fontSize: 13, fontWeight: 600, color: "#fff" }}>{m.item}</span><span style={{ fontSize: 11, color: "#64748b", marginLeft: 8 }}>{m.manufacturer}{m.vendor ? ` · ${m.vendor}` : ""}</span></div>
          <span style={{ fontSize: 12, color: "#94a3b8" }}>×{m.qtyNeeded || 0}</span>
          <button onClick={() => setEditIdx(editIdx === idx ? null : idx)} style={{ background: "none", border: "none", color: "#475569", cursor: "pointer" }}><Edit2 size={12} /></button>
          <button onClick={() => onUpdate({ materials: materials.filter((_, i) => i !== idx) })} style={{ background: "none", border: "none", color: "#334155", cursor: "pointer" }}><X size={12} /></button>
        </div>
        {editIdx === idx && (<div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 6, paddingTop: 10, marginTop: 10, borderTop: "1px solid #1A3050" }}>
          <div><label style={sS}>Item</label><input style={{ ...iS, fontSize: 12 }} value={m.item} onChange={e => upd(idx, "item", e.target.value)} /></div>
          <div><label style={sS}>Manufacturer</label><input style={{ ...iS, fontSize: 12 }} value={m.manufacturer} onChange={e => upd(idx, "manufacturer", e.target.value)} /></div>
          <div><label style={sS}>Vendor</label><input style={{ ...iS, fontSize: 12 }} value={m.vendor} onChange={e => upd(idx, "vendor", e.target.value)} /></div>
          <div><label style={sS}>Qty</label><input type="number" style={{ ...iS, fontSize: 12 }} value={m.qtyNeeded} onChange={e => upd(idx, "qtyNeeded", e.target.value)} /></div>
          <div><label style={sS}>Status</label><select style={{ ...iS, fontSize: 12 }} value={m.status} onChange={e => upd(idx, "status", e.target.value)}>{MATERIAL_STATUSES.map(s => <option key={s}>{s}</option>)}</select></div>
          {canSeeMoney && <div><label style={sS}>Unit Cost</label><input type="number" step="0.01" style={{ ...iS, fontSize: 12 }} value={m.cost} onChange={e => upd(idx, "cost", e.target.value)} /></div>}
          <div><label style={sS}>PO #</label><input style={{ ...iS, fontSize: 12 }} value={m.poNumber} onChange={e => upd(idx, "poNumber", e.target.value)} /></div>
          <div><label style={sS}>Delivery</label><input type="date" style={{ ...iS, fontSize: 12 }} value={m.deliveryDate} onChange={e => upd(idx, "deliveryDate", e.target.value)} /></div>
          <div><label style={sS}>Notes</label><input style={{ ...iS, fontSize: 12 }} value={m.notes} onChange={e => upd(idx, "notes", e.target.value)} /></div>
        </div>)}
      </div>); })}
    {filtered.length === 0 && <div style={{ textAlign: "center", padding: 20, color: "#334155", fontSize: 13 }}>No materials{filter !== "all" ? " match filter" : " yet"}.</div>}
    <div style={{ display: "flex", gap: 6, marginTop: 14 }}>
      <input style={{ ...iS, flex: 2 }} placeholder="Item name *" value={item} onChange={e => setItem(e.target.value)} />
      <input style={{ ...iS, flex: 1 }} placeholder="Manufacturer" value={mfr} onChange={e => setMfr(e.target.value)} />
      <input style={{ ...iS, flex: 0.5 }} placeholder="Qty" type="number" value={qty} onChange={e => setQty(e.target.value)} />
      <button onClick={add} style={{ padding: "8px 14px", borderRadius: 8, border: "none", background: "#69BE28", color: "#fff", cursor: "pointer", flexShrink: 0, opacity: item.trim() ? 1 : 0.4 }}><Plus size={14} /></button>
    </div>
  </div>);
}

/* ── INVOICES ── */
function InvoiceTab({ project, onUpdate }) {
  const [num, setNum] = useState(""); const [amt, setAmt] = useState(""); const [date, setDate] = useState(new Date().toISOString().split("T")[0]); const [desc, setDesc] = useState(""); const [st, setSt] = useState("requested");
  const inv = project.invoices || [];
  // Same numbers the dashboard's Invoice progress panel shows: this tab is its
  // source of truth. Contract = contract amount + approved change orders.
  const snap = invoiceSnapshot(project);
  const contract = snap.contract, totalInv = snap.invoiced, paid = snap.collected;
  const pct = Math.round(snap.pctInvoiced * 100);

  // Status config: value → { label, color }
  const STATUS_OPTIONS = [
    { value: "requested", label: "Invoice Requested", color: "#f59e0b" },
    { value: "sent",      label: "Invoice Approved/Sent", color: "#3b82f6" },
    { value: "paid",      label: "Paid",                  color: "#10b981" },
    { value: "overdue",   label: "Overdue",               color: "#ef4444" },
  ];
  const statusMap = Object.fromEntries(STATUS_OPTIONS.map(s => [s.value, s]));

  function add() {
    if (!num.trim() || !amt) return;
    onUpdate({ invoices: [...inv, { id: genId(), invoiceNumber: num, amount: amt, date, description: desc, status: st, createdAt: new Date().toISOString() }] });
    setNum(""); setAmt(""); setDesc("");
  }

  return (<div>
    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1fr", gap: 12, marginBottom: 16 }}>
      <SC label="Contract"   value={contract ? `$${contract.toLocaleString()}` : "—"} color="#69BE28" />
      <SC label="Invoiced"   value={`$${totalInv.toLocaleString()}`}                  color="#f59e0b" />
      <SC label="Collected"  value={`$${paid.toLocaleString()}`}                      color="#10b981" />
      <SC label="% Invoiced" value={`${pct}%`}                                        color={pct >= 100 ? "#10b981" : "#f59e0b"} />
    </div>
    {pct > 0 && <div style={{ height: 8, background: "#1A3050", borderRadius: 4, overflow: "hidden", marginBottom: 16 }}><div style={{ width: `${Math.min(pct, 100)}%`, height: "100%", background: "linear-gradient(90deg, #69BE28, #10b981)", borderRadius: 4 }} /></div>}

    {snap.approvedCOs > 0 && <div style={{ fontSize: 11, color: "#64748b", marginTop: -8, marginBottom: 12 }}>Contract includes ${snap.approvedCOs.toLocaleString()} in approved change orders.</div>}
    {snap.missingVsPif > 0 && <div style={{ fontSize: 12, color: "#f87171", background: "#ef44440f", border: "1px solid #ef444433", borderRadius: 8, padding: "8px 12px", marginBottom: 12 }}>The PIF showed ${(totalInv + snap.missingVsPif).toLocaleString()} billed when it was imported, but only ${totalInv.toLocaleString()} is logged here. Check for a missing invoice.</div>}

    {[...inv].sort((a, b) => (b.date || "").localeCompare(a.date || "")).map(v => {
      const s = statusMap[v.status] || statusMap["requested"];
      return (
        <div key={v.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 14px", background: "#0A192F", borderRadius: 10, border: "1px solid #1A3050", marginBottom: 6 }}>
          <div style={{ width: 36, textAlign: "center", fontSize: 11, fontWeight: 700, color: "#82CC4A" }}>#{v.invoiceNumber}</div>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: "#fff" }}>${parseFloat(v.amount).toLocaleString()}</div>
            <div style={{ fontSize: 11, color: "#64748b" }}>{v.date}{v.description ? ` — ${v.description}` : ""}</div>
          </div>
          <select
            value={v.status}
            onChange={e => onUpdate({ invoices: inv.map(x => x === v ? { ...x, status: e.target.value } : x) })}
            style={{ padding: "4px 8px", borderRadius: 8, border: "1px solid #1A3050", background: s.color + "22", color: s.color, fontSize: 11, fontWeight: 600, fontFamily: "inherit", outline: "none", cursor: "pointer" }}
          >
            {STATUS_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          <button onClick={() => onUpdate({ invoices: inv.filter(x => x !== v) })} style={{ background: "none", border: "none", color: "#334155", cursor: "pointer" }}><X size={12} /></button>
        </div>
      );
    })}

    {inv.length === 0 && <div style={{ textAlign: "center", padding: 20, color: "#334155", fontSize: 13 }}>No invoices yet.</div>}

    <div style={{ display: "flex", gap: 6, marginTop: 14 }}>
      <input style={{ ...iS, flex: 0.5 }} placeholder="Inv #" value={num} onChange={e => setNum(e.target.value)} />
      <input type="number" step="0.01" style={{ ...iS, flex: 0.8 }} placeholder="Amount" value={amt} onChange={e => setAmt(e.target.value)} />
      <input type="date" style={{ ...iS, flex: 0.8 }} value={date} onChange={e => setDate(e.target.value)} />
      <input style={{ ...iS, flex: 1.5 }} placeholder="Description" value={desc} onChange={e => setDesc(e.target.value)} />
      <select style={{ ...iS, flex: 1 }} value={st} onChange={e => setSt(e.target.value)}>
        {STATUS_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      <button onClick={add} style={{ padding: "8px 14px", borderRadius: 8, border: "none", background: "#69BE28", color: "#fff", cursor: "pointer", flexShrink: 0, opacity: num.trim() && amt ? 1 : 0.4 }}><Plus size={14} /></button>
    </div>
  </div>);
}

/* ── CHANGE ORDERS ── */
function ChangeOrdersTab({ project, onUpdate }) {
  /* A change order carries three things the old one-line form had no room for:
       scope  - what the crew is actually being asked to do; shown on the job
                in Field Mode once the change order is approved
       hours  - labor added per phase. They are NOT written into the bid. The
                Hours tab computes budget = original bid + approved change
                orders, so rejecting, editing or deleting one corrects it.
       amount - unchanged; still feeds the adjusted contract total.            */
  const blank = { description: "", amount: "", status: "pending", scope: "", hours: {} };
  const [form, setForm] = useState(null);          // null = closed; otherwise the change order being added or edited
  const [nudge, setNudge] = useState("");
  const cos = project.changeOrders || [];
  const approved = cos.filter(c => c.status === "approved");
  const totalApproved = approved.reduce((s, c) => s + (parseFloat(c.amount) || 0), 0);
  const origContract = parseFloat(project.contractAmount) || 0;
  const stC = { pending: "#f59e0b", approved: "#10b981", rejected: "#ef4444" };
  const t = laborTotals(project, LABOR_PHASES);
  const formHours = form ? changeOrderTotalHours(form) : 0;
  const lS2 = { fontSize: 11, fontWeight: 600, color: "#64748b", marginBottom: 4, display: "block", textTransform: "uppercase", letterSpacing: "0.05em" };

  function cleanHours(h) {
    const out = {};
    Object.entries(h || {}).forEach(([k, v]) => { const n = parseFloat(v); if (n) out[k] = n; });
    return out;
  }
  function save() {
    if (!form.description.trim()) return;
    const rec = {
      description: form.description.trim(), amount: form.amount, status: form.status,
      scope: (form.scope || "").trim(), hours: cleanHours(form.hours),
      updatedAt: new Date().toISOString(),
    };
    if (form.id) onUpdate({ changeOrders: cos.map(c => c.id === form.id ? { ...c, ...rec } : c) });
    else onUpdate({ changeOrders: [...cos, { id: genId(), ...rec, date: new Date().toISOString().split("T")[0], createdAt: new Date().toISOString() }] });
    setForm(null); setNudge("");
  }
  function setStatus(co, status) {
    onUpdate({ changeOrders: cos.map(c => c.id === co.id ? { ...c, status } : c) });
    // Approving is the moment the work becomes real. If the change order has
    // no hours or no scope yet, open it so they get filled in now.
    if (status === "approved" && (!changeOrderTotalHours(co) || !(co.scope || "").trim())) {
      const missing = [!changeOrderTotalHours(co) && "labor hours", !(co.scope || "").trim() && "a scope of work"].filter(Boolean).join(" and ");
      setNudge(`Approved. This change order has no ${missing} yet. Add ${missing.includes(" and ") ? "them" : "it"} so the Hours tab and the field crew are working from it.`);
      setForm({ ...blank, ...co, status, hours: { ...(co.hours || {}) } });
    }
  }

  return (<div>
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 12, marginBottom: 16 }}>
      <SC label="Original Contract" value={origContract ? `$${origContract.toLocaleString()}` : "—"} color="#69BE28" />
      <SC label="Approved COs" value={`$${totalApproved.toLocaleString()}`} color="#10b981" />
      <SC label="Adjusted Total" value={`$${(origContract + totalApproved).toLocaleString()}`} color="#f59e0b" />
      <SC label="CO Hours Added" value={`${t.coHours > 0 ? "+" : ""}${t.coHours}h`} color="#a78bfa" />
    </div>

    {cos.map((co, idx) => {
      const h = changeOrderTotalHours(co);
      const isApproved = co.status === "approved";
      const gaps = [!h && "no hours", !(co.scope || "").trim() && "no scope"].filter(Boolean);
      return (
      <div key={co.id} style={{ padding: "12px 14px", background: "#0A192F", borderRadius: 10, border: "1px solid #1A3050", marginBottom: 6 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <span style={{ fontSize: 11, fontWeight: 700, color: "#64748b" }}>CO-{idx + 1}</span>
          <div style={{ flex: 1, minWidth: 160 }}><div style={{ fontSize: 13, fontWeight: 600, color: "#fff" }}>{co.description}</div><div style={{ fontSize: 11, color: "#64748b" }}>{co.date}</div></div>
          {h !== 0 && <span title={isApproved ? "Added to the labor budget" : "Counts toward the labor budget once approved"} style={{ fontSize: 12, fontWeight: 700, color: isApproved ? "#a78bfa" : "#64748b" }}>{h > 0 ? "+" : ""}{h}h</span>}
          {co.amount && <span style={{ fontSize: 13, fontWeight: 600, color: "#10b981" }}>${parseFloat(co.amount).toLocaleString()}</span>}
          <select value={co.status} onChange={e => setStatus(co, e.target.value)} style={{ padding: "4px 8px", borderRadius: 8, border: "1px solid #1A3050", background: (stC[co.status]) + "22", color: stC[co.status], fontSize: 11, fontWeight: 600, fontFamily: "inherit", outline: "none", cursor: "pointer" }}><option value="pending">Pending</option><option value="approved">Approved</option><option value="rejected">Rejected</option></select>
          <button title="Edit scope and hours" onClick={() => { setNudge(""); setForm({ ...blank, ...co, hours: { ...(co.hours || {}) } }); }} style={{ background: "none", border: "none", color: "#64748b", cursor: "pointer" }}><Edit2 size={13} /></button>
          <button onClick={() => { if (confirm(`Delete CO-${idx + 1} "${co.description}"?${isApproved && h ? `\n\nIts ${h}h will come back out of the labor budget.` : ""}`)) onUpdate({ changeOrders: cos.filter((_, i) => i !== idx) }); }} style={{ background: "none", border: "none", color: "#334155", cursor: "pointer" }}><X size={12} /></button>
        </div>
        {(co.scope || "").trim() && <div style={{ fontSize: 12.5, color: "#94a3b8", whiteSpace: "pre-wrap", lineHeight: 1.55, marginTop: 8, paddingTop: 8, borderTop: "1px solid #13294d" }}>{co.scope}</div>}
        {h !== 0 && <div style={{ fontSize: 11.5, color: "#64748b", marginTop: 6 }}>{LABOR_PHASES.filter(lp => parseFloat((co.hours || {})[lp.id])).map(lp => `${lp.name} ${co.hours[lp.id]}h`).join(" · ")}</div>}
        {isApproved && gaps.length > 0 && <div style={{ fontSize: 11.5, color: "#f59e0b", fontWeight: 600, marginTop: 6 }}>Approved with {gaps.join(" and ")}. <button onClick={() => { setNudge(""); setForm({ ...blank, ...co, hours: { ...(co.hours || {}) } }); }} style={{ background: "none", border: "none", color: "#f59e0b", textDecoration: "underline", cursor: "pointer", fontFamily: "inherit", fontSize: 11.5, padding: 0 }}>Add now</button></div>}
        {isApproved && (co.scope || "").trim() && <div style={{ fontSize: 10.5, color: "#475569", marginTop: 6 }}>Scope is showing on this job in Field Mode.</div>}
      </div>);
    })}
    {cos.length === 0 && !form && <div style={{ textAlign: "center", padding: 20, color: "#334155", fontSize: 13 }}>No change orders.</div>}

    {!form && <button onClick={() => { setNudge(""); setForm({ ...blank }); }} style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 14, padding: "9px 16px", borderRadius: 8, border: "none", background: "#69BE28", color: "#fff", fontSize: 13, fontWeight: 600, cursor: "pointer", fontFamily: "inherit" }}><Plus size={14} /> Add Change Order</button>}

    {form && (
      <div style={{ marginTop: 14, padding: 16, background: "#0F2444", borderRadius: 12, border: "1px solid #69BE2855" }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: "#fff", marginBottom: 12 }}>{form.id ? "Edit change order" : "New change order"}</div>
        {nudge && <div style={{ fontSize: 12.5, color: "#f0a93b", background: "#f59e0b12", border: "1px solid #f59e0b33", borderRadius: 8, padding: "9px 12px", marginBottom: 12, lineHeight: 1.5 }}>{nudge}</div>}

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10, marginBottom: 12 }}>
          <div style={{ gridColumn: "1 / -1" }}><label style={lS2}>Title *</label><input style={iS} placeholder="Add 4 cameras at the north gate" value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} /></div>
          <div><label style={lS2}>Amount</label><input type="number" step="0.01" style={iS} placeholder="$" value={form.amount} onChange={e => setForm({ ...form, amount: e.target.value })} /></div>
          <div><label style={lS2}>Status</label><select style={iS} value={form.status} onChange={e => setForm({ ...form, status: e.target.value })}><option value="pending">Pending</option><option value="approved">Approved</option><option value="rejected">Rejected</option></select></div>
        </div>

        <div style={{ marginBottom: 12 }}>
          <label style={lS2}>Scope of work for the field crew</label>
          <textarea style={{ ...iS, minHeight: 96, resize: "vertical", lineHeight: 1.5 }} placeholder={"What the crew needs to do, where, and anything different from the original scope.\nThe crew reads this on the job page in Field Mode once the change order is approved. Leave pricing out of it."} value={form.scope} onChange={e => setForm({ ...form, scope: e.target.value })} />
        </div>

        <div style={{ background: "#0A192F", borderRadius: 10, padding: "12px 14px", marginBottom: 14 }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
            <span style={{ fontSize: 11, fontWeight: 700, color: "#a78bfa", textTransform: "uppercase", letterSpacing: "0.05em" }}>Labor hours this change order adds</span>
            <span style={{ fontSize: 12, color: formHours ? "#e2e8f0" : "#475569", fontWeight: 700, marginLeft: "auto" }}>{formHours > 0 ? "+" : ""}{formHours}h</span>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(128px, 1fr))", gap: 8 }}>
            {LABOR_PHASES.map(lp => (
              <div key={lp.id}>
                <label style={{ ...lS2, textTransform: "none", letterSpacing: 0, fontSize: 11.5 }}>{lp.name}</label>
                <input type="number" step="0.5" style={{ ...iS, textAlign: "center" }} placeholder="0" value={form.hours[lp.id] ?? ""} onChange={e => setForm({ ...form, hours: { ...form.hours, [lp.id]: e.target.value } })} />
              </div>
            ))}
          </div>
          <div style={{ fontSize: 11.5, color: "#64748b", marginTop: 10, lineHeight: 1.5 }}>
            {form.status === "approved"
              ? `Saving puts these on the Hours tab: ${t.baseBid}h original bid plus approved change orders.`
              : "These join the labor budget when the change order is marked Approved. Until then the Hours tab is unchanged."}
            {" "}A deduct can be entered as a negative.
          </div>
        </div>

        {!formHours && form.description.trim() && <div style={{ fontSize: 12, color: "#f59e0b", marginBottom: 10 }}>No labor hours entered. Fine for a material-only change order; otherwise add them above so the crew's budget moves with the scope.</div>}
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
          <button onClick={() => { setForm(null); setNudge(""); }} style={{ padding: "9px 16px", borderRadius: 8, border: "1px solid #1A3050", background: "transparent", color: "#94a3b8", fontSize: 13, cursor: "pointer", fontFamily: "inherit" }}>Cancel</button>
          <button onClick={save} disabled={!form.description.trim()} style={{ padding: "9px 18px", borderRadius: 8, border: "none", background: form.description.trim() ? "#69BE28" : "#1A3050", color: form.description.trim() ? "#fff" : "#475569", fontSize: 13, fontWeight: 700, cursor: form.description.trim() ? "pointer" : "default", fontFamily: "inherit" }}>{form.id ? "Save changes" : "Add change order"}</button>
        </div>
      </div>
    )}
  </div>);
}

/* ── SCOPE ── */
function ScopeTab({ project, onUpdate, canSeeMoney = true, onOpenTab }) {
  const [ndN, setNdN] = useState(""); const [ndQ, setNdQ] = useState(""); const [ndL, setNdL] = useState("");
  const [ncT, setNcT] = useState(""); const [ncQ, setNcQ] = useState(""); const [ncF, setNcF] = useState(""); const [ncTo, setNcTo] = useState("");
  // Approved change orders are part of the scope. Shown here read-only for
  // everyone (no dollar amounts) so techs on a desktop see added work too.
  const approvedCOs = (project.changeOrders || []).filter(c => c.status === "approved");
  return (<div>
    <div style={{ marginBottom: 24 }}><label style={lS}>Scope Notes</label><textarea rows={Math.min(28, Math.max(4, String(project.scopeNotes || "").split("\n").length + 1))} style={{ ...iS, minHeight: 80, resize: "vertical", lineHeight: 1.5, whiteSpace: "pre-wrap" }} value={project.scopeNotes || ""} onChange={e => onUpdate({ scopeNotes: e.target.value })} placeholder="Describe scope..." /></div>
    <div style={{ marginBottom: 24 }}><div style={{ ...lS, marginBottom: 10 }}>Device Schedule</div>
      {(project.devices || []).map((d, i) => (<div key={i} style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6, fontSize: 13 }}><span style={{ color: "#94a3b8", minWidth: 30, textAlign: "right" }}>{d.qty}x</span><span style={{ color: "#e2e8f0", flex: 1 }}>{d.name}</span><span style={{ color: "#64748b", fontSize: 11 }}>{d.location}</span><button onClick={() => onUpdate({ devices: project.devices.filter((_, idx) => idx !== i) })} style={{ background: "none", border: "none", color: "#64748b", cursor: "pointer" }}><X size={13} /></button></div>))}
      <div style={{ display: "flex", gap: 6, marginTop: 8 }}><input style={{ ...iS, flex: 0.5 }} placeholder="Qty" value={ndQ} onChange={e => setNdQ(e.target.value)} /><input style={{ ...iS, flex: 2 }} placeholder="Device" value={ndN} onChange={e => setNdN(e.target.value)} /><input style={{ ...iS, flex: 1.5 }} placeholder="Location" value={ndL} onChange={e => setNdL(e.target.value)} /><button onClick={() => { if (!ndN.trim()) return; onUpdate({ devices: [...(project.devices || []), { name: ndN.trim(), qty: ndQ || "1", location: ndL.trim() }] }); setNdN(""); setNdQ(""); setNdL(""); }} style={{ padding: "8px 12px", borderRadius: 8, border: "none", background: "#69BE28", color: "#fff", cursor: "pointer" }}><Plus size={14} /></button></div>
    </div>
    {approvedCOs.length > 0 && (
      <div style={{ marginBottom: 24 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10 }}>
          <div style={{ ...lS, marginBottom: 0 }}>Added by change order ({approvedCOs.length})</div>
          {canSeeMoney && onOpenTab && <button onClick={() => onOpenTab("changeorders")} style={{ marginLeft: "auto", background: "none", border: "none", color: "#82CC4A", fontSize: 11.5, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" }}>Manage change orders →</button>}
        </div>
        {approvedCOs.map(co => {
          const hrs = changeOrderTotalHours(co);
          return (
            <div key={co.id} style={{ padding: "10px 12px", background: "#0A192F", borderRadius: 8, borderLeft: "3px solid #a78bfa", marginBottom: 6 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span style={{ fontSize: 13, fontWeight: 700, color: "#e2e8f0" }}>{co.description}</span>
                {hrs > 0 && <span style={{ fontSize: 11, fontWeight: 700, color: "#a78bfa" }}>+{hrs}h</span>}
                {co.date && <span style={{ fontSize: 11, color: "#475569", marginLeft: "auto" }}>{co.date}</span>}
              </div>
              {co.scope && <div style={{ fontSize: 12.5, color: "#94a3b8", whiteSpace: "pre-wrap", marginTop: 4, lineHeight: 1.45 }}>{co.scope}</div>}
            </div>
          );
        })}
      </div>
    )}
    <div><div style={{ ...lS, marginBottom: 10 }}>Cable Runs</div>
      {(project.cableRuns || []).map((c, i) => (<div key={i} style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6, fontSize: 13 }}><span style={{ color: "#94a3b8", minWidth: 30, textAlign: "right" }}>{c.qty}x</span><span style={{ color: "#0ea5e9" }}>{c.type}</span><span style={{ color: "#64748b" }}>{c.from} → {c.to}</span><button onClick={() => onUpdate({ cableRuns: project.cableRuns.filter((_, idx) => idx !== i) })} style={{ background: "none", border: "none", color: "#64748b", cursor: "pointer", marginLeft: "auto" }}><X size={13} /></button></div>))}
      <div style={{ display: "flex", gap: 6, marginTop: 8 }}><input style={{ ...iS, flex: 0.5 }} placeholder="Qty" value={ncQ} onChange={e => setNcQ(e.target.value)} /><input style={{ ...iS, flex: 1 }} placeholder="Type" value={ncT} onChange={e => setNcT(e.target.value)} /><input style={{ ...iS, flex: 1 }} placeholder="From" value={ncF} onChange={e => setNcF(e.target.value)} /><input style={{ ...iS, flex: 1 }} placeholder="To" value={ncTo} onChange={e => setNcTo(e.target.value)} /><button onClick={() => { if (!ncT.trim()) return; onUpdate({ cableRuns: [...(project.cableRuns || []), { type: ncT.trim(), qty: ncQ || "1", from: ncF.trim(), to: ncTo.trim() }] }); setNcT(""); setNcQ(""); setNcF(""); setNcTo(""); }} style={{ padding: "8px 12px", borderRadius: 8, border: "none", background: "#69BE28", color: "#fff", cursor: "pointer" }}><Plus size={14} /></button></div>
    </div>
  </div>);
}

/* ── TASKS ── */
function TasksTab({ project, onUpdate, teamRoster, myName }) {
  /* Assigned tasks show up live in the assignee's 🔥 Hot List (Daily Task
     Board) and Field Mode Today screen — see myTasks.js. Nothing is copied,
     so checking off or reassigning here updates their board immediately.
     Completed tasks stay here as the job's history; people clear them off
     their own boards without touching this list. */
  const [nt, setNt] = useState(""); const [na, setNa] = useState("");
  const [showDone, setShowDone] = useState(true);
  const tasks = project.tasks || [];
  const rows = tasks.map((t, i) => ({ t, i }));
  const open = rows.filter(r => !r.t.done);
  const done = rows.filter(r => r.t.done).sort((a, b) => (b.t.doneAt || "").localeCompare(a.t.doneAt || ""));
  function emailAssignee(task, name) {
    const member = teamRoster.find(t => t.name === name);
    if (member?.email && name !== myName) callFunction("emailTaskAssignment", { projectName: project.name, task, assigneeEmail: member.email });
  }
  function add() {
    if (!nt.trim()) return;
    const task = { text: nt.trim(), assignee: na, category: "hotlist", done: false, id: genId(), createdAt: new Date().toISOString(), createdBy: myName || "", ...(na ? assignmentStamp(na, myName) : {}) };
    onUpdate({ tasks: [...tasks, task] });
    if (na) emailAssignee(task, na);
    setNt(""); setNa("");
  }
  function reassign(t, i, name) {
    onUpdate({ tasks: setTaskAssignee(project, taskRef(t, i), name, myName) });
    if (name) emailAssignee(t, name);
  }
  function remove(t, i) {
    if (t.done && !confirm(`Delete "${t.text}" from this project's task history?\n\n(To just get it off someone's Hot List, they can clear it there — it stays here.)`)) return;
    onUpdate({ tasks: tasks.filter((_, idx) => idx !== i) });
  }
  const fmt = iso => iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "";
  const assigneeSelect = (t, i) => (
    <select value={t.assignee || ""} onChange={e => reassign(t, i, e.target.value)} title="Assign — goes to their Hot List"
      style={{ fontSize: 11, color: t.assignee ? "#cbd5e1" : "#475569", background: "#0A192F", border: "1px solid #1A3050", padding: "3px 6px", borderRadius: 10, fontFamily: "inherit", outline: "none", cursor: "pointer", maxWidth: 150 }}>
      <option value="">Unassigned</option>
      {teamRoster.map(m => <option key={m.id} value={m.name}>{m.name}</option>)}
      {t.assignee && !teamRoster.some(m => m.name === t.assignee) && <option value={t.assignee}>{t.assignee}</option>}
    </select>
  );
  return (<div>
    <div style={{ fontSize: 11.5, color: "#64748b", marginBottom: 10 }}>Assigned tasks go to that person's 🔥 Hot List with a red badge until they look. Completed tasks stay below as this job's history.</div>

    {open.map(({ t, i }) => (
      <div key={t.id || i} style={{ display: "flex", alignItems: "center", gap: 8, padding: "9px 0", borderBottom: "1px solid #1A3050", flexWrap: "wrap" }}>
        <button onClick={() => onUpdate({ tasks: setTaskDone(project, taskRef(t, i), true, myName) })} style={{ background: "none", border: "none", cursor: "pointer", color: "#334155" }}><Circle size={18} /></button>
        <span style={{ flex: 1, minWidth: 160, fontSize: 13, color: "#e2e8f0" }}>{t.text}</span>
        {assigneeSelect(t, i)}
        <button onClick={() => remove(t, i)} style={{ background: "none", border: "none", color: "#475569", cursor: "pointer" }}><X size={12} /></button>
      </div>
    ))}
    {open.length === 0 && <div style={{ fontSize: 12.5, color: "#475569", padding: "10px 0" }}>No open tasks.</div>}

    <div style={{ display: "flex", gap: 6, marginTop: 12, flexWrap: "wrap" }}>
      <input style={{ ...iS, flex: 2, minWidth: 200 }} placeholder="New task..." value={nt} onChange={e => setNt(e.target.value)} onKeyDown={e => { if (e.key === "Enter") add(); }} />
      <select style={{ ...iS, flex: 0.9, minWidth: 150 }} value={na} onChange={e => setNa(e.target.value)}><option value="">Unassigned</option>{teamRoster.map(t => <option key={t.id} value={t.name}>{t.name}</option>)}</select>
      <button onClick={add} style={{ padding: "8px 12px", borderRadius: 8, border: "none", background: "#69BE28", color: "#fff", cursor: "pointer", flexShrink: 0 }}><Plus size={14} /></button>
    </div>

    {done.length > 0 && (
      <div style={{ marginTop: 22 }}>
        <button onClick={() => setShowDone(!showDone)} style={{ background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: "inherit", fontSize: 12, fontWeight: 700, color: "#94a3b8", display: "flex", alignItems: "center", gap: 6 }}>
          {showDone ? <ChevronDown size={13} /> : <ChevronDown size={13} style={{ transform: "rotate(-90deg)" }} />} Completed ({done.length})
        </button>
        {showDone && done.map(({ t, i }) => (
          <div key={t.id || i} style={{ display: "flex", alignItems: "center", gap: 8, padding: "7px 0", borderBottom: "1px solid #13294d", flexWrap: "wrap" }}>
            <button onClick={() => onUpdate({ tasks: setTaskDone(project, taskRef(t, i), false, myName) })} title="Reopen" style={{ background: "none", border: "none", cursor: "pointer", color: "#10b981" }}><CheckCircle2 size={17} /></button>
            <span style={{ flex: 1, minWidth: 160, fontSize: 12.5, color: "#64748b", textDecoration: "line-through" }}>{t.text}</span>
            <span style={{ fontSize: 11, color: "#475569" }}>
              {t.doneBy ? `${t.doneBy.split(" ")[0]}` : ""}{t.doneAt ? `${t.doneBy ? " · " : ""}${fmt(t.doneAt)}` : ""}{t.assignee && t.assignee !== t.doneBy ? ` · for ${t.assignee.split(" ")[0]}` : ""}
            </span>
            <button onClick={() => remove(t, i)} title="Delete from history" style={{ background: "none", border: "none", color: "#334155", cursor: "pointer" }}><X size={11} /></button>
          </div>
        ))}
      </div>
    )}
  </div>);
}

/* ── DAILY LOG ── */
function DailyLogTab({ project, onUpdate, log, onWriteLog }) {
  const logs = project.dailyLogs || [];
  const [showRecap, setShowRecap] = useState(false);
  return (<div>
    <div style={{ display: "flex", gap: 10, alignItems: "center", marginBottom: 16, flexWrap: "wrap" }}>
      <div style={{ flex: 1, minWidth: 240, padding: "12px 14px", background: "#0A192F66", borderRadius: 10, border: "1px solid #1A3050" }}>
        <div style={{ fontSize: 13, color: "#94a3b8" }}>Daily logs are submitted from <strong style={{ color: "#82CC4A" }}>Field Mode</strong> or <strong style={{ color: "#82CC4A" }}>My Space → Daily Log</strong>.</div>
        {log && log.state === "missed" && <div style={{ fontSize: 12, color: "#fca5a5", marginTop: 6 }}>No log for scheduled day{log.missed.length === 1 ? "" : "s"}: {log.missed.map(d => new Date(d + "T12:00:00").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })).join(", ")}</div>}
        {log && log.state === "due" && <div style={{ fontSize: 12, color: "#fcd34d", marginTop: 6 }}>Crew is on the schedule today — no log yet.</div>}
      </div>
      {onWriteLog && <button onClick={onWriteLog} style={{ display: "flex", alignItems: "center", gap: 7, padding: "12px 18px", borderRadius: 10, border: "1px solid #69BE28", background: "transparent", color: "#82CC4A", fontSize: 13.5, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" }}><PencilLine size={15} /> Write a log</button>}
      <button onClick={() => setShowRecap(true)} disabled={logs.length === 0} style={{ display: "flex", alignItems: "center", gap: 7, padding: "12px 18px", borderRadius: 10, border: "none", background: logs.length ? "#69BE28" : "#1A3050", color: logs.length ? "#fff" : "#475569", fontSize: 13.5, fontWeight: 700, cursor: logs.length ? "pointer" : "default", fontFamily: "inherit" }}>📄 Customer Recap</button>
    </div>
    {showRecap && <RecapModal project={project} onClose={() => setShowRecap(false)} />}
    {logs.map((l, i) => (<div key={l.id || i} style={{ padding: "12px 14px", background: "#0A192F", borderRadius: 10, border: "1px solid #1A3050", marginBottom: 6 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}><span style={{ fontSize: 12, fontWeight: 600, color: "#fff" }}>{l.date}</span>{l.member && <span style={{ fontSize: 11, color: "#64748b" }}>· {l.member}</span>}{l.guestLog && <span title="Sent through a guest link" style={{ fontSize: 9.5, fontWeight: 800, padding: "2px 7px", borderRadius: 10, background: "#f59e0b22", color: "#f59e0b", letterSpacing: "0.04em" }}>GUEST{l.guestTeam ? ` · ${l.guestTeam}` : ""}</span>}{l.hours > 0 && <span style={{ fontSize: 11, color: "#f59e0b", fontWeight: 600 }}>{l.hours}h</span>}<button onClick={() => onUpdate({ dailyLogs: logs.filter((_, idx) => idx !== i) })} style={{ background: "none", border: "none", color: "#334155", cursor: "pointer", marginLeft: "auto" }}><X size={12} /></button></div>
      <div style={{ fontSize: 13, color: "#e2e8f0", whiteSpace: "pre-wrap" }}>{l.activities}</div>
      <LogPhotos log={l} project={project} onUpdate={onUpdate} />
    </div>))}
    {logs.length === 0 && <div style={{ textAlign: "center", padding: 20, color: "#334155", fontSize: 13 }}>No daily logs yet. Submit a log from My Space → Daily Log.</div>}
  </div>);
}

/* ── PHOTO LOG ── */
function PhotoLogTab({ project, onUpdate }) {
  const [caption, setCaption] = useState(""); const [phase, setPhase] = useState("Pre-Existing Conditions"); const [location, setLocation] = useState("");
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef(null);
  const photos = project.photoLog || [];
  const phases = ["Pre-Existing Conditions", "Rough-In", "Trim Out", "Final Install", "Punch List", "Closeout", "Other"];

  async function handleFileUpload(e) {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    setUploading(true);
    const newPhotos = [];
    for (const file of files) {
      try {
        const path = `projects/${project.id}/photos/${Date.now()}_${file.name}`;
        const sRef = storageRef(storage, path);
        await uploadBytes(sRef, file);
        const url = await getDownloadURL(sRef);
        newPhotos.push({
          id: genId(),
          caption: caption.trim() || file.name,
          phase,
          location: location.trim(),
          date: new Date().toISOString().split("T")[0],
          addedAt: new Date().toISOString(),
          fileUrl: url,
          fileName: file.name,
        });
      } catch (err) { console.error("Photo upload failed:", err); alert("Upload failed for " + file.name + ". Check Firebase Storage rules."); }
    }
    if (newPhotos.length > 0) onUpdate({ photoLog: [...photos, ...newPhotos] });
    setUploading(false); setCaption(""); setLocation("");
    if (fileRef.current) fileRef.current.value = "";
  }

  function addManual() {
    if (!caption.trim()) return;
    onUpdate({ photoLog: [...photos, { id: genId(), caption: caption.trim(), phase, location: location.trim(), date: new Date().toISOString().split("T")[0], addedAt: new Date().toISOString() }] });
    setCaption(""); setLocation("");
  }

  const grouped = {};
  photos.forEach(p => { const k = p.phase || "Other"; if (!grouped[k]) grouped[k] = []; grouped[k].push(p); });

  return (<div>
    <p style={{ fontSize: 12, color: "#64748b", marginBottom: 16 }}>Upload photos or log references by phase for documentation and closeout packages.</p>
    {Object.entries(grouped).map(([ph, items]) => (
      <div key={ph} style={{ marginBottom: 16 }}>
        <div style={{ fontSize: 12, fontWeight: 700, color: "#f59e0b", textTransform: "uppercase", marginBottom: 8 }}>{ph} ({items.length})</div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: 8 }}>
          {items.map(p => (
            <div key={p.id} style={{ background: "#0A192F", borderRadius: 10, border: "1px solid #1A3050", overflow: "hidden" }}>
              {p.fileUrl ? (
                <a href={p.fileUrl} target="_blank" rel="noopener noreferrer" style={{ display: "block" }}>
                  <img src={p.fileUrl} alt={p.caption} style={{ width: "100%", height: 140, objectFit: "cover", display: "block" }} onError={e => { e.target.style.display = "none"; }} />
                </a>
              ) : (
                <div style={{ width: "100%", height: 60, display: "flex", alignItems: "center", justifyContent: "center", background: "#1A3050" }}><Camera size={20} style={{ color: "#f59e0b" }} /></div>
              )}
              <div style={{ padding: "8px 10px" }}>
                <div style={{ fontSize: 12, color: "#e2e8f0", fontWeight: 600, marginBottom: 2 }}>{p.caption}</div>
                <div style={{ fontSize: 10, color: "#64748b" }}>{p.location && `📍 ${p.location} · `}{p.date}</div>
                <div style={{ display: "flex", gap: 4, marginTop: 6 }}>
                  {p.fileUrl && <a href={p.fileUrl} target="_blank" rel="noopener noreferrer" style={{ fontSize: 10, color: "#82CC4A", textDecoration: "none", display: "flex", alignItems: "center", gap: 2 }}><ExternalLink size={10} /> View</a>}
                  <button onClick={() => onUpdate({ photoLog: photos.filter(x => x.id !== p.id) })} style={{ background: "none", border: "none", color: "#334155", cursor: "pointer", marginLeft: "auto", fontSize: 10 }}><X size={12} /></button>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    ))}
    {photos.length === 0 && <div style={{ textAlign: "center", padding: 20, color: "#334155", fontSize: 13, marginBottom: 16 }}>No photos yet.</div>}
    <div style={{ background: "#0A192F", borderRadius: 10, border: "1px solid #1A3050", padding: 14, marginTop: 12 }}>
      <div style={{ fontSize: 12, fontWeight: 700, color: "#fff", marginBottom: 10 }}>Add Photos</div>
      <div style={{ display: "flex", gap: 6, marginBottom: 8, flexWrap: "wrap" }}>
        <input style={{ ...iS, flex: 2, minWidth: 160 }} placeholder="Caption / description" value={caption} onChange={e => setCaption(e.target.value)} />
        <select style={{ ...iS, flex: 1 }} value={phase} onChange={e => setPhase(e.target.value)}>{phases.map(p => <option key={p} value={p}>{p}</option>)}</select>
        <input style={{ ...iS, flex: 1 }} placeholder="Location" value={location} onChange={e => setLocation(e.target.value)} />
      </div>
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <label style={{ display: "flex", alignItems: "center", gap: 6, padding: "8px 16px", borderRadius: 8, border: "1px solid #69BE28", background: "#69BE2822", color: "#82CC4A", fontSize: 12, fontWeight: 600, cursor: uploading ? "wait" : "pointer", fontFamily: "inherit", opacity: uploading ? 0.5 : 1 }}>
          <Upload size={14} /> {uploading ? "Uploading..." : "Upload Photo(s)"}
          <input ref={fileRef} type="file" accept="image/*" multiple onChange={handleFileUpload} style={{ display: "none" }} disabled={uploading} />
        </label>
        <button onClick={addManual} style={{ padding: "8px 14px", borderRadius: 8, border: "1px solid #1A3050", background: "#0F2444", color: "#94a3b8", fontSize: 12, fontWeight: 600, cursor: "pointer", fontFamily: "inherit", opacity: caption.trim() ? 1 : 0.4 }}>Add Text Only</button>
      </div>
    </div>
  </div>);
}

/* ── RFI / SUBMITTALS ── */
function RFITab({ project, onUpdate }) {
  const [type, setType] = useState("rfi"); const [subj, setSubj] = useState(""); const [to, setTo] = useState(""); const [st, setSt] = useState("open");
  const items = project.rfis || [];
  const stC = { open: "#f59e0b", submitted: "#3b82f6", approved: "#10b981", rejected: "#ef4444", closed: "#6b7280" };
  function add() { if (!subj.trim()) return; onUpdate({ rfis: [...items, { id: genId(), type, subject: subj.trim(), to: to.trim(), status: st, sentDate: new Date().toISOString().split("T")[0], responseDate: "", notes: "", createdAt: new Date().toISOString() }] }); setSubj(""); setTo(""); }
  function upd(idx, f, v) { onUpdate({ rfis: items.map((x, i) => i === idx ? { ...x, [f]: v } : x) }); }
  return (<div>
    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1fr", gap: 12, marginBottom: 16 }}>
      <SC label="Open RFIs" value={items.filter(i => i.type === "rfi" && i.status === "open").length} color="#f59e0b" />
      <SC label="Open Submittals" value={items.filter(i => i.type === "submittal" && (i.status === "open" || i.status === "submitted")).length} color="#3b82f6" />
      <SC label="Approved" value={items.filter(i => i.status === "approved").length} color="#10b981" />
      <SC label="Total" value={items.length} color="#69BE28" />
    </div>
    {items.map((item, idx) => (
      <div key={item.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "10px 14px", background: "#0A192F", borderRadius: 10, border: "1px solid #1A3050", marginBottom: 6 }}>
        <span style={{ fontSize: 10, padding: "2px 8px", borderRadius: 4, background: item.type === "rfi" ? "#f59e0b22" : "#3b82f622", color: item.type === "rfi" ? "#f59e0b" : "#3b82f6", fontWeight: 700, textTransform: "uppercase" }}>{item.type}</span>
        <div style={{ flex: 1 }}><div style={{ fontSize: 13, fontWeight: 600, color: "#fff" }}>{item.subject}</div><div style={{ fontSize: 11, color: "#64748b" }}>To: {item.to || "—"} · Sent: {item.sentDate}{item.responseDate ? ` · Response: ${item.responseDate}` : ""}</div></div>
        <select value={item.status} onChange={e => upd(idx, "status", e.target.value)} style={{ padding: "4px 8px", borderRadius: 8, border: "1px solid #1A3050", background: (stC[item.status]) + "22", color: stC[item.status], fontSize: 11, fontWeight: 600, fontFamily: "inherit", outline: "none", cursor: "pointer" }}><option value="open">Open</option><option value="submitted">Submitted</option><option value="approved">Approved</option><option value="rejected">Rejected</option><option value="closed">Closed</option></select>
        <button onClick={() => onUpdate({ rfis: items.filter((_, i) => i !== idx) })} style={{ background: "none", border: "none", color: "#334155", cursor: "pointer" }}><X size={12} /></button>
      </div>
    ))}
    {items.length === 0 && <div style={{ textAlign: "center", padding: 20, color: "#334155", fontSize: 13 }}>No RFIs or submittals yet.</div>}
    <div style={{ display: "flex", gap: 6, marginTop: 14 }}>
      <select style={{ ...iS, flex: 0.5 }} value={type} onChange={e => setType(e.target.value)}><option value="rfi">RFI</option><option value="submittal">Submittal</option></select>
      <input style={{ ...iS, flex: 2 }} placeholder="Subject *" value={subj} onChange={e => setSubj(e.target.value)} />
      <input style={{ ...iS, flex: 1 }} placeholder="To (GC, Architect...)" value={to} onChange={e => setTo(e.target.value)} />
      <button onClick={add} style={{ padding: "8px 14px", borderRadius: 8, border: "none", background: "#69BE28", color: "#fff", cursor: "pointer", flexShrink: 0, opacity: subj.trim() ? 1 : 0.4 }}><Plus size={14} /></button>
    </div>
  </div>);
}

/* ── PROFIT ── */
function ProfitTab({ project }) {
  const contract = parseFloat(project.contractAmount) || 0;
  const cos = (project.changeOrders || []).filter(c => c.status === "approved");
  const coTotal = cos.reduce((s, c) => s + (parseFloat(c.amount) || 0), 0);
  const adjustedContract = contract + coTotal;
  const t = laborTotals(project, LABOR_PHASES);
  const totalBid = t.bid;
  const totalUsed = t.used;
  const laborRate = 75; // TODO: move to adminSettings in a later chunk
  const laborCost = totalUsed * laborRate;
  const materialCost = (project.materials || []).reduce((s, m) => s + (parseFloat(m.cost) || 0) * (parseInt(m.qtyNeeded) || 1), 0);
  const totalCost = laborCost + materialCost;
  const profit = adjustedContract - totalCost;
  const margin = adjustedContract > 0 ? Math.round((profit / adjustedContract) * 100) : 0;
  const invoiced = (project.invoices || []).reduce((s, i) => s + (parseFloat(i.amount) || 0), 0);
  const collected = (project.invoices || []).filter(i => i.status === "paid").reduce((s, i) => s + (parseFloat(i.amount) || 0), 0);

  const rows = [
    { label: "Original Contract", value: contract, color: "#69BE28" },
    { label: "Approved Change Orders", value: coTotal, color: "#10b981" },
    { label: "Adjusted Contract", value: adjustedContract, color: "#fff", bold: true },
    { label: `Labor Cost (${totalUsed.toFixed(1)}h × $${laborRate}/hr)`, value: -laborCost, color: "#ef4444" },
    { label: "Material Cost", value: -materialCost, color: "#ef4444" },
    { label: "Estimated Profit", value: profit, color: profit >= 0 ? "#10b981" : "#ef4444", bold: true },
  ];

  return (<div>
    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1fr", gap: 12, marginBottom: 24 }}>
      <SC label="Contract" value={`$${adjustedContract.toLocaleString()}`} color="#69BE28" />
      <SC label="Est. Profit" value={`$${profit.toLocaleString()}`} color={profit >= 0 ? "#10b981" : "#ef4444"} />
      <SC label="Margin" value={`${margin}%`} color={margin >= 20 ? "#10b981" : margin >= 10 ? "#f59e0b" : "#ef4444"} />
      <SC label="Collected" value={`$${collected.toLocaleString()}`} color="#3b82f6" />
    </div>
    <div style={{ background: "#0A192F", borderRadius: 10, padding: 16 }}>
      {rows.map((r, i) => (
        <div key={i} style={{ display: "flex", justifyContent: "space-between", padding: "10px 0", borderBottom: i < rows.length - 1 ? "1px solid #1A3050" : "none" }}>
          <span style={{ fontSize: 13, color: r.bold ? "#fff" : "#94a3b8", fontWeight: r.bold ? 700 : 400 }}>{r.label}</span>
          <span style={{ fontSize: 14, fontWeight: 600, color: r.color, fontFamily: "'Outfit',sans-serif" }}>{r.value < 0 ? "-" : ""}${Math.abs(r.value).toLocaleString()}</span>
        </div>
      ))}
    </div>
    <div style={{ marginTop: 16, background: "#0A192F", borderRadius: 10, padding: 16 }}>
      <div style={{ fontSize: 12, fontWeight: 700, color: "#fff", marginBottom: 10 }}>Billing Status</div>
      <div style={{ display: "flex", justifyContent: "space-between", padding: "8px 0", borderBottom: "1px solid #1A3050" }}><span style={{ fontSize: 13, color: "#94a3b8" }}>Total Invoiced</span><span style={{ fontSize: 13, fontWeight: 600, color: "#f59e0b" }}>${invoiced.toLocaleString()}</span></div>
      <div style={{ display: "flex", justifyContent: "space-between", padding: "8px 0", borderBottom: "1px solid #1A3050" }}><span style={{ fontSize: 13, color: "#94a3b8" }}>Collected</span><span style={{ fontSize: 13, fontWeight: 600, color: "#10b981" }}>${collected.toLocaleString()}</span></div>
      <div style={{ display: "flex", justifyContent: "space-between", padding: "8px 0" }}><span style={{ fontSize: 13, color: "#94a3b8" }}>Outstanding</span><span style={{ fontSize: 13, fontWeight: 600, color: "#ef4444" }}>${(invoiced - collected).toLocaleString()}</span></div>
    </div>
    <div style={{ marginTop: 12, fontSize: 11, color: "#475569", fontStyle: "italic" }}>* Labor cost uses estimated burdened rate of ${laborRate}/hr. Adjust in future settings.</div>
  </div>);
}

/* ── PUNCH LIST ── */
function PunchListTab({ project, onUpdate }) {
  const [desc, setDesc] = useState(""); const [loc, setLoc] = useState(""); const [assignee, setAssignee] = useState("");
  const items = project.punchList || [];
  const done = items.filter(i => i.done).length;
  function add() { if (!desc.trim()) return; onUpdate({ punchList: [...items, { id: genId(), description: desc.trim(), location: loc.trim(), assignee, done: false, photo: "", createdAt: new Date().toISOString() }] }); setDesc(""); setLoc(""); }
  return (<div>
    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12, marginBottom: 16 }}>
      <SC label="Total Items" value={items.length} color="#69BE28" />
      <SC label="Completed" value={done} color="#10b981" />
      <SC label="Remaining" value={items.length - done} color={items.length - done > 0 ? "#ef4444" : "#10b981"} />
    </div>
    {items.length > 0 && <div style={{ height: 8, background: "#1A3050", borderRadius: 4, overflow: "hidden", marginBottom: 16 }}><div style={{ width: `${items.length > 0 ? (done / items.length) * 100 : 0}%`, height: "100%", background: "#10b981", borderRadius: 4 }} /></div>}
    {items.map((item, idx) => (
      <div key={item.id} style={{ display: "flex", alignItems: "flex-start", gap: 10, padding: "12px 14px", background: item.done ? "#10b98108" : "#0A192F", borderRadius: 10, border: `1px solid ${item.done ? "#10b98133" : "#1A3050"}`, marginBottom: 6 }}>
        <button onClick={() => onUpdate({ punchList: items.map((x, i) => i === idx ? { ...x, done: !x.done } : x) })} style={{ background: "none", border: "none", cursor: "pointer", color: item.done ? "#10b981" : "#334155", flexShrink: 0, marginTop: 2 }}>{item.done ? <CheckCircle2 size={20} /> : <Circle size={20} />}</button>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: item.done ? "#64748b" : "#fff", textDecoration: item.done ? "line-through" : "none" }}>{item.description}</div>
          <div style={{ fontSize: 11, color: "#64748b", marginTop: 2 }}>{item.location && `📍 ${item.location}`}{item.assignee && ` · ${item.assignee}`}</div>
        </div>
        <button onClick={() => onUpdate({ punchList: items.filter((_, i) => i !== idx) })} style={{ background: "none", border: "none", color: "#334155", cursor: "pointer" }}><X size={12} /></button>
      </div>
    ))}
    {items.length === 0 && <div style={{ textAlign: "center", padding: 20, color: "#334155", fontSize: 13 }}>No punch list items.</div>}
    <div style={{ display: "flex", gap: 6, marginTop: 14 }}>
      <input style={{ ...iS, flex: 2 }} placeholder="Punch list item *" value={desc} onChange={e => setDesc(e.target.value)} />
      <input style={{ ...iS, flex: 1 }} placeholder="Location" value={loc} onChange={e => setLoc(e.target.value)} />
      <input style={{ ...iS, flex: 0.8 }} placeholder="Assignee" value={assignee} onChange={e => setAssignee(e.target.value)} />
      <button onClick={add} style={{ padding: "8px 14px", borderRadius: 8, border: "none", background: "#69BE28", color: "#fff", cursor: "pointer", flexShrink: 0, opacity: desc.trim() ? 1 : 0.4 }}><Plus size={14} /></button>
    </div>
  </div>);
}

/* ── DOCS ── */
function DocsTab({ project, onUpdate }) {
  const [name, setName] = useState(""); const [type, setType] = useState("document");
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef(null);

  async function handleFileUpload(e) {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    setUploading(true);
    const newDocs = [];
    for (const file of files) {
      try {
        const path = `projects/${project.id}/docs/${Date.now()}_${file.name}`;
        const sRef = storageRef(storage, path);
        await uploadBytes(sRef, file);
        const url = await getDownloadURL(sRef);
        newDocs.push({
          name: name.trim() || file.name,
          type,
          addedAt: new Date().toISOString(),
          fileUrl: url,
          fileName: file.name,
          fileSize: file.size,
        });
      } catch (err) { console.error("Doc upload failed:", err); alert("Upload failed for " + file.name + ". Check Firebase Storage rules."); }
    }
    if (newDocs.length > 0) onUpdate({ documents: [...(project.documents || []), ...newDocs] });
    setUploading(false); setName("");
    if (fileRef.current) fileRef.current.value = "";
  }

  function addManual() {
    if (!name.trim()) return;
    onUpdate({ documents: [...(project.documents || []), { name: name.trim(), type, addedAt: new Date().toISOString() }] });
    setName("");
  }

  function formatSize(bytes) {
    if (!bytes) return "";
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1048576) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / 1048576).toFixed(1) + " MB";
  }

  return (<div>
    {(project.documents || []).map((doc, i) => (
      <div key={i} style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 0", borderBottom: "1px solid #1A3050" }}>
        {doc.type === "photo" ? <Camera size={14} style={{ color: "#f59e0b" }} /> : <FileText size={14} style={{ color: "#3b82f6" }} />}
        <div style={{ flex: 1 }}>
          <span style={{ fontSize: 13, color: "#e2e8f0" }}>{doc.name}</span>
          {doc.fileName && doc.fileName !== doc.name && <span style={{ fontSize: 11, color: "#475569", marginLeft: 6 }}>({doc.fileName})</span>}
        </div>
        <span style={{ fontSize: 11, color: "#64748b" }}>{doc.type}</span>
        {doc.fileSize && <span style={{ fontSize: 10, color: "#475569" }}>{formatSize(doc.fileSize)}</span>}
        <span style={{ fontSize: 11, color: "#475569" }}>{new Date(doc.addedAt).toLocaleDateString()}</span>
        <button
          onClick={() => onUpdate({ documents: project.documents.map((x, idx) => idx === i ? { ...x, restricted: !x.restricted } : x) })}
          title={doc.restricted ? "Office only — tap to share with the field crew" : "Visible to the field crew — tap to make office only"}
          style={{ background: "none", border: "none", cursor: "pointer", fontSize: 12, padding: "2px 4px", color: doc.restricted ? "#f59e0b" : "#69BE28" }}>
          {doc.restricted ? "🔒" : "👷"}
        </button>
        {doc.fileUrl && <a href={doc.fileUrl} target="_blank" rel="noopener noreferrer" style={{ color: "#82CC4A", display: "flex", alignItems: "center" }} title="Download"><Download size={13} /></a>}
        <button onClick={() => onUpdate({ documents: project.documents.filter((_, idx) => idx !== i) })} style={{ background: "none", border: "none", color: "#475569", cursor: "pointer" }}><X size={12} /></button>
      </div>
    ))}
    {(project.documents || []).length === 0 && <div style={{ textAlign: "center", padding: 20, color: "#334155", fontSize: 13, marginBottom: 12 }}>No documents yet.</div>}
    <div style={{ background: "#0A192F", borderRadius: 10, border: "1px solid #1A3050", padding: 14, marginTop: 12 }}>
      <div style={{ fontSize: 12, fontWeight: 700, color: "#fff", marginBottom: 10 }}>Add Document</div>
      <div style={{ display: "flex", gap: 6, marginBottom: 8 }}>
        <input style={{ ...iS, flex: 2 }} placeholder="Document name..." value={name} onChange={e => setName(e.target.value)} />
        <select style={{ ...iS, flex: 0.8 }} value={type} onChange={e => setType(e.target.value)}>
          <option value="document">Document</option><option value="photo">Photo</option><option value="drawing">Drawing</option>
          <option value="proposal">Proposal</option><option value="contract">Contract</option><option value="submittal">Submittal</option><option value="closeout">Closeout Pkg</option>
          <option value="takeoff">Takeoff</option><option value="invoice">Invoice</option><option value="pif">PIF</option>
        </select>
      </div>
      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <label style={{ display: "flex", alignItems: "center", gap: 6, padding: "8px 16px", borderRadius: 8, border: "1px solid #69BE28", background: "#69BE2822", color: "#82CC4A", fontSize: 12, fontWeight: 600, cursor: uploading ? "wait" : "pointer", fontFamily: "inherit", opacity: uploading ? 0.5 : 1 }}>
          <Upload size={14} /> {uploading ? "Uploading..." : "Upload File(s)"}
          <input ref={fileRef} type="file" multiple onChange={handleFileUpload} style={{ display: "none" }} disabled={uploading} />
        </label>
        <button onClick={addManual} style={{ padding: "8px 14px", borderRadius: 8, border: "1px solid #1A3050", background: "#0F2444", color: "#94a3b8", fontSize: 12, fontWeight: 600, cursor: "pointer", fontFamily: "inherit", opacity: name.trim() ? 1 : 0.4 }}>Add Text Only</button>
      </div>
    </div>
  </div>);
}

/* ── NOTES ── */
function NotesTab({ project, onUpdate }) {
  const [note, setNote] = useState("");
  return (<div>
    <div style={{ display: "flex", gap: 6, marginBottom: 16 }}><input style={{ ...iS, flex: 1 }} placeholder="Add a note..." value={note} onChange={e => setNote(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && note.trim()) { onUpdate({ notes: [{ text: note.trim(), date: new Date().toISOString() }, ...(project.notes || [])] }); setNote(""); } }} /><button onClick={() => { if (!note.trim()) return; onUpdate({ notes: [{ text: note.trim(), date: new Date().toISOString() }, ...(project.notes || [])] }); setNote(""); }} style={{ padding: "8px 12px", borderRadius: 8, border: "none", background: "#69BE28", color: "#fff", cursor: "pointer" }}><Plus size={14} /></button></div>
    {(project.notes || []).map((n, i) => (<div key={i} style={{ padding: "12px 0", borderBottom: "1px solid #1A3050", display: "flex", gap: 10 }}><Clock size={14} style={{ color: "#475569", marginTop: 2, flexShrink: 0 }} /><div style={{ flex: 1 }}><div style={{ fontSize: 13, color: "#e2e8f0" }}>{n.text}</div><div style={{ fontSize: 11, color: "#475569", marginTop: 4 }}>{new Date(n.date).toLocaleString()}</div></div><button onClick={() => onUpdate({ notes: project.notes.filter((_, idx) => idx !== i) })} style={{ background: "none", border: "none", color: "#334155", cursor: "pointer" }}><X size={12} /></button></div>))}
  </div>);
}



/** Photos on an already-submitted log: view, and add more later. Covers the
    tech who submitted from a dead zone and the office adding shots after the
    fact. Uploads compress client-side like everywhere else. */
function LogPhotos({ log, project, onUpdate }) {
  const fileRef = useRef(null);
  const camRef = useRef(null);
  const [busy, setBusy] = useState(false);
  const photos = log.photos || [];

  async function addPhotos(files) {
    const list = Array.from(files || []);
    if (!list.length) return;
    setBusy(true);
    try {
      const urls = await uploadLogPhotos(list, project.id, log.id);
      const logs = (project.dailyLogs || []).map(x => x.id === log.id ? { ...x, photos: [...(x.photos || []), ...urls] } : x);
      onUpdate({ dailyLogs: logs });
    } catch (e) {
      alert("Photo upload failed: " + (e?.message || "unknown error") + "\n\nCheck the connection and try again.");
    }
    setBusy(false);
  }
  function removePhoto(url) {
    if (!confirm("Remove this photo from the log?")) return;
    const logs = (project.dailyLogs || []).map(x => x.id === log.id ? { ...x, photos: (x.photos || []).filter(u => u !== url) } : x);
    onUpdate({ dailyLogs: logs });
  }

  return (
    <div style={{ marginTop: 8 }}>
      {photos.length > 0 && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
          {photos.map((url, pi) => (
            <div key={pi} style={{ position: "relative" }}>
              <a href={url} target="_blank" rel="noreferrer">
                <img src={url} alt={`Log photo ${pi + 1}`} style={{ width: 72, height: 72, objectFit: "cover", borderRadius: 8, border: "1px solid #1A3050" }} />
              </a>
              <button onClick={() => removePhoto(url)} title="Remove photo"
                style={{ position: "absolute", top: -5, right: -5, width: 20, height: 20, borderRadius: "50%", border: "none", background: "#0A192F", color: "#f87171", fontSize: 12, fontWeight: 700, cursor: "pointer", lineHeight: 1 }}>×</button>
            </div>
          ))}
        </div>
      )}
      {/* No `capture` — this must offer the photo library, since photos are
          usually being attached after the fact. */}
      <input ref={fileRef} type="file" accept="image/*" multiple style={{ display: "none" }}
        onChange={e => { addPhotos(e.target.files); e.target.value = ""; }} />
      <input ref={camRef} type="file" accept="image/*" capture="environment" style={{ display: "none" }}
        onChange={e => { addPhotos(e.target.files); e.target.value = ""; }} />
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        <button onClick={() => fileRef.current?.click()} disabled={busy}
          style={{ display: "flex", alignItems: "center", gap: 6, padding: "6px 12px", borderRadius: 7, border: "1px dashed #1A3050", background: "transparent", color: busy ? "#475569" : "#64748b", fontSize: 11.5, fontWeight: 600, cursor: busy ? "default" : "pointer", fontFamily: "inherit" }}>
          <Camera size={12} /> {busy ? "Uploading…" : photos.length ? "Add more photos" : "Add photos"}
        </button>
        <button onClick={() => camRef.current?.click()} disabled={busy} title="Take a photo now"
          style={{ padding: "6px 10px", borderRadius: 7, border: "1px dashed #1A3050", background: "transparent", color: busy ? "#475569" : "#64748b", fontSize: 11.5, cursor: busy ? "default" : "pointer", fontFamily: "inherit" }}>
          📷
        </button>
      </div>
    </div>
  );
}

/* ════════ CUSTOMER RECAP GENERATOR ════════ */
function RecapModal({ project, onClose }) {
  const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const weekAgo = new Date(); weekAgo.setDate(weekAgo.getDate() - 6);
  const [from, setFrom] = useState(iso(weekAgo));
  const [to, setTo] = useState(iso(new Date()));
  const [intro, setIntro] = useState(`Work continues to progress on schedule at ${project.name}. Below is a summary of activities completed this week, along with photos from the field.`);
  const [withPhotos, setWithPhotos] = useState(true);
  const [withCrew, setWithCrew] = useState(true);

  const inRange = (project.dailyLogs || [])
    .filter(l => l.date >= from && l.date <= to)
    .sort((a, b) => a.date.localeCompare(b.date));
  // merge multiple logs on the same date into one day section
  const days = [];
  inRange.forEach(l => {
    let d = days.find(x => x.date === l.date);
    if (!d) { d = { date: l.date, activities: [], crew: new Set(), photos: [] }; days.push(d); }
    // Strip the internal "Crew: Dennis: 8h [Trim Out]..." suffix — hours are not customer-facing
    const clean = (l.activities || "").split("\n").filter(line => !/^\s*crew:/i.test(line)).join("\n").trim();
    if (clean) d.activities.push(clean);
    (l.crewBreakdown || []).forEach(c => d.crew.add(c.name.split(" ")[0]));
    if (l.photos) d.photos.push(...l.photos);
  });
  const totalPhotos = days.reduce((s, d) => s + d.photos.length, 0);

  function fmtDate(ds) { return new Date(ds + "T12:00:00").toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" }); }
  function esc(t) { return String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }

  function buildHtml() {
    const G = "#4BA53C", N = "#0F1E3C";
    const range = `${new Date(from + "T12:00:00").toLocaleDateString(undefined, { month: "long", day: "numeric" })} – ${new Date(to + "T12:00:00").toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" })}`;
    const daysHtml = days.map(d => `
      <div style="margin-bottom:28px;">
        <div style="display:flex;align-items:baseline;gap:10px;border-bottom:2px solid ${G};padding-bottom:6px;margin-bottom:10px;">
          <span style="font-size:16px;font-weight:700;color:${N};">${fmtDate(d.date)}</span>
          ${withCrew && d.crew.size ? `<span style="font-size:12px;color:#6b7a90;">Crew on site: ${[...d.crew].join(", ")}</span>` : ""}
        </div>
        <div style="font-size:14px;line-height:1.7;color:#2a3442;white-space:pre-wrap;">${esc(d.activities.join("\n\n"))}</div>
        ${withPhotos && d.photos.length ? `<div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:12px;">${d.photos.map(u => `<a href="${u}" target="_blank"><img src="${u}" style="width:170px;height:128px;object-fit:cover;border-radius:8px;border:1px solid #d8dee8;" /></a>`).join("")}</div>` : ""}
      </div>`).join("");

    return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(project.name)} — Progress Update</title></head>
<body style="margin:0;background:#eef1f5;font-family:'Segoe UI',Arial,sans-serif;">
<div style="max-width:760px;margin:0 auto;background:#ffffff;">
  <div style="background:${N};padding:26px 34px;">
    <table style="width:100%;border-collapse:collapse;"><tr>
      <td><div style="display:inline-block;background:${G};color:#fff;font-weight:800;font-size:15px;padding:9px 13px;border-radius:8px;letter-spacing:0.5px;">FWT</div>
          <span style="color:#fff;font-size:15px;font-weight:700;margin-left:12px;">Far West Technologies</span></td>
      <td style="text-align:right;color:#9fb1cc;font-size:12px;">Weekly Progress Update<br>${range}</td>
    </tr></table>
  </div>
  <div style="padding:30px 34px 12px;">
    <div style="font-size:22px;font-weight:800;color:${N};">${project.jobNumber ? `<span style="color:${G};">#${esc(project.jobNumber)}</span> ` : ""}${esc(project.name)}</div>
    <div style="font-size:13px;color:#6b7a90;margin-top:3px;">Prepared for ${esc(project.customer || "our customer")}${project.siteAddress ? ` · ${esc(project.siteAddress)}` : ""}</div>
    <div style="display:flex;gap:24px;margin:18px 0 6px;padding:14px 18px;background:#f3f7f0;border-left:4px solid ${G};border-radius:0 8px 8px 0;">
      <div><div style="font-size:20px;font-weight:800;color:${N};">${days.length}</div><div style="font-size:11px;color:#6b7a90;text-transform:uppercase;">Days on site</div></div>
      ${withPhotos ? `<div><div style="font-size:20px;font-weight:800;color:${N};">${totalPhotos}</div><div style="font-size:11px;color:#6b7a90;text-transform:uppercase;">Field photos</div></div>` : ""}
    </div>
    <div style="font-size:14px;line-height:1.7;color:#2a3442;margin:14px 0 26px;">${esc(intro)}</div>
    ${daysHtml}
  </div>
  <div style="background:${N};padding:18px 34px;margin-top:10px;">
    <div style="color:#9fb1cc;font-size:12px;">Questions about this update? Contact your FWT project manager any time.<br>
    <span style="color:#fff;font-weight:600;">Far West Technologies</span> · Low Voltage Security &amp; Structured Cabling</div>
  </div>
</div></body></html>`;
  }

  function preview() { const w = window.open("", "_blank"); if (w) { w.document.write(buildHtml()); w.document.close(); } }
  function download() {
    const blob = new Blob([buildHtml()], { type: "text/html" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${project.jobNumber ? project.jobNumber + "_" : ""}${(project.name || "project").replace(/[^a-z0-9]+/gi, "-")}_recap_${to}.html`;
    a.click(); URL.revokeObjectURL(a.href);
  }

  const iS2 = { width: "100%", padding: "8px 12px", borderRadius: 8, border: "1px solid #1A3050", background: "#0A192F", color: "#e2e8f0", fontSize: 13, fontFamily: "inherit", outline: "none", boxSizing: "border-box" };
  const lS2 = { fontSize: 11, fontWeight: 600, color: "#64748b", marginBottom: 4, display: "block", textTransform: "uppercase" };
  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 100, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }} onClick={onClose}>
      <div onClick={e => e.stopPropagation()} style={{ background: "#0F2444", borderRadius: 14, border: "1px solid #1A3050", padding: 22, width: "100%", maxWidth: 560, maxHeight: "88vh", overflowY: "auto" }}>
        <div style={{ fontSize: 16, fontWeight: 800, color: "#fff", fontFamily: "'Outfit',sans-serif", marginBottom: 4 }}>📄 Customer Progress Recap</div>
        <div style={{ fontSize: 12.5, color: "#94a3b8", marginBottom: 16 }}>Builds an FWT-branded update from the field logs — no internal hours or costs included.</div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginBottom: 12 }}>
          <div><label style={lS2}>From</label><input type="date" style={iS2} value={from} onChange={e => setFrom(e.target.value)} /></div>
          <div><label style={lS2}>Through</label><input type="date" style={iS2} value={to} onChange={e => setTo(e.target.value)} /></div>
        </div>
        <div style={{ marginBottom: 12 }}>
          <label style={lS2}>Intro paragraph — edit to fit the week</label>
          <textarea style={{ ...iS2, minHeight: 76, resize: "vertical" }} value={intro} onChange={e => setIntro(e.target.value)} />
        </div>
        <div style={{ display: "flex", gap: 18, marginBottom: 14 }}>
          <label style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 13, color: "#e2e8f0", cursor: "pointer" }}><input type="checkbox" checked={withPhotos} onChange={e => setWithPhotos(e.target.checked)} /> Include photos</label>
          <label style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 13, color: "#e2e8f0", cursor: "pointer" }}><input type="checkbox" checked={withCrew} onChange={e => setWithCrew(e.target.checked)} /> Show crew first names</label>
        </div>
        <div style={{ padding: "10px 14px", borderRadius: 10, background: days.length ? "#69BE2812" : "#7f1d1d22", border: `1px solid ${days.length ? "#69BE2840" : "#7f1d1d"}`, fontSize: 12.5, color: days.length ? "#82CC4A" : "#fca5a5", marginBottom: 16 }}>
          {days.length ? `${days.length} day${days.length > 1 ? "s" : ""} of logs in range · ${totalPhotos} photo${totalPhotos !== 1 ? "s" : ""}` : "No logs in this date range."}
        </div>
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
          <button onClick={onClose} style={{ padding: "9px 16px", borderRadius: 8, border: "1px solid #1A3050", background: "transparent", color: "#94a3b8", fontSize: 13, cursor: "pointer", fontFamily: "inherit" }}>Close</button>
          <button onClick={preview} disabled={!days.length} style={{ padding: "9px 16px", borderRadius: 8, border: "1px solid #69BE28", background: "transparent", color: days.length ? "#82CC4A" : "#475569", fontSize: 13, fontWeight: 700, cursor: days.length ? "pointer" : "default", fontFamily: "inherit" }}>Preview</button>
          <button onClick={download} disabled={!days.length} style={{ padding: "9px 18px", borderRadius: 8, border: "none", background: days.length ? "#69BE28" : "#1A3050", color: days.length ? "#fff" : "#475569", fontSize: 13, fontWeight: 700, cursor: days.length ? "pointer" : "default", fontFamily: "inherit" }}>Download HTML</button>
        </div>
        <div style={{ fontSize: 11, color: "#64748b", marginTop: 10 }}>Tip: Preview → print → "Save as PDF" if the customer prefers a PDF attachment. Photos load from secure FWT links.</div>
      </div>
    </div>
  );
}


/* Contacts besides the primary one (the PIF often lists several). */
export function otherContacts(p) {
  const primary = String(p.contactName || "").trim().toLowerCase();
  return (p.contacts || []).filter(c => c && c.name && c.name.trim().toLowerCase() !== primary);
}

function OtherContactsEditor({ form, setForm, isMobile }) {
  const primary = String(form.contactName || "").trim().toLowerCase();
  const all = form.contacts || [];
  const isPrimary = c => c && c.name && c.name.trim().toLowerCase() === primary;
  const others = all.filter(c => !isPrimary(c));
  const setOthers = list => setForm({ ...form, contacts: [...all.filter(isPrimary), ...list] });
  const upd = (i, k, v) => setOthers(others.map((c, j) => j === i ? { ...c, [k]: v } : c));
  return (
    <div style={{ gridColumn: "1/-1" }}>
      <label style={lS}>Other Contacts</label>
      {others.map((c, i) => (
        <div key={c.id || i} style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr 1fr" : "1.2fr 1fr 1fr 1.4fr auto", gap: 6, marginBottom: 6 }}>
          <input style={iS} value={c.name || ""} onChange={e => upd(i, "name", e.target.value)} placeholder="Name" />
          <input style={iS} value={c.role || ""} onChange={e => upd(i, "role", e.target.value)} placeholder="Role (site mgr, IT, GC…)" />
          <input style={iS} value={c.phone || ""} onChange={e => upd(i, "phone", e.target.value)} placeholder="Phone" />
          <input style={iS} value={c.email || ""} onChange={e => upd(i, "email", e.target.value)} placeholder="Email" />
          <button onClick={() => setOthers(others.filter((_, j) => j !== i))} title="Remove contact" style={{ background: "none", border: "1px solid #1A3050", borderRadius: 8, color: "#94a3b8", cursor: "pointer", padding: "0 10px" }}><X size={14} /></button>
        </div>
      ))}
      <button onClick={() => setOthers([...others, { id: genId(), name: "", role: "", phone: "", email: "" }])} style={{ fontSize: 12.5, padding: "6px 12px", borderRadius: 8, border: "1px dashed #69BE28", background: "transparent", color: "#82CC4A", cursor: "pointer", fontFamily: "inherit" }}>+ Add contact</button>
    </div>
  );
}
