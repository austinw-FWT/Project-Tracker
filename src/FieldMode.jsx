import { useState, useEffect, useRef } from "react";
import { LABOR_PHASES, genId } from "./App.jsx";
import { remainingHours, bidHours, usedHours, laborTotals, changeOrderTotalHours } from "./laborMath.js";
import { uploadLogPhotos, describeUploadError } from "./photoUtils.js";
import { scheduleEntries } from "./db.js";
import { projectWarranty, WARRANTY_STATUS, daysLeftLabel, fmtDay } from "./warranty.js";
import { isNewTask, newTaskCount } from "./myTasks.js";
import { WRITE_IN_ID, WRITE_IN_KINDS, buildWriteInLog } from "./writeIns.js";
import { crewLabel, guestFields, pastHelpers, resolveTypedMember } from "./guestCrew.js";
import ChecklistTab from "./ChecklistTab.jsx";
import { FieldDrawingsCard } from "./Drawings.jsx";
import { milestoneStates } from "./workflow.js";
import { checklistState, checklistProgress, isMine } from "./checklist.js";

/**
 * FieldMode — the technician's home screen.
 *
 * Built from the approved mockup: bottom tab navigation, Today screen with
 * the Site Brain card and My Week, and a one-thumb daily log (hour chips,
 * no keyboard for hours; category pills; camera in the log flow; copy last
 * log; duplicate-date warning; localStorage draft so a dead zone never eats
 * a half-finished entry).
 *
 * Data contracts match the rest of the app exactly:
 *   - submits through the same onSubmit(updatedLogs, projectLogs) path as
 *     MyDailyLog, so hours ledger math, project records, and the office's
 *     view are identical regardless of which screen a log came from
 *   - reads schedule[dateISO][memberName] = projectId for Today / My Week
 *   - reads project.siteInfo for the Site Brain card
 */

const THEMES = {
  daylight: {
    name: "Daylight", bg: "#EFF1EC", card: "#FFFFFF", cardAlt: "#F7F8F5",
    ink: "#13202F", inkSoft: "#44546A", inkFaint: "#7A8699",
    line: "#D8DCD3", lineStrong: "#B9BFB2",
    green: "#3A8230", greenBright: "#4BA53C", greenWash: "#E5F1E0",
    navy: "#0F1E3C", amber: "#9A5B00", amberWash: "#FBEFD9",
    red: "#B42318", chip: "#EDEFE9", chipOn: "#0F1E3C", chipOnInk: "#FFFFFF",
  },
  office: {
    name: "Office", bg: "#0A192F", card: "#0F2444", cardAlt: "#132B4F",
    ink: "#F1F5F9", inkSoft: "#A8B6C9", inkFaint: "#64748B",
    line: "#1A3050", lineStrong: "#2A4470",
    green: "#69BE28", greenBright: "#69BE28", greenWash: "#69BE2820",
    navy: "#0F1E3C", amber: "#F0A93B", amberWash: "#F59E0B22",
    red: "#F87171", chip: "#1A3050", chipOn: "#69BE28", chipOnInk: "#0A192F",
  },
};

const HOUR_CHIPS = [8, 9, 10];
const DRAFT_KEY = "fwt-fieldmode-draft";
const THEME_KEY = "fwt-fieldmode-theme";

const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const isoFor = (offset) => { const d = new Date(); d.setDate(d.getDate() + offset); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

export default function FieldMode({ projects, teamRoster, schedule, myName, myLogs, onSubmit, onOpenFullApp, onUpdateProject, isAdmin, perms, linkedTasks = [], tasksSeenAt = "", onToggleTask, onTasksSeen, onClearTask, onChecklistSet, onFieldMilestone }) {
  // Foremen run the job and need to see where the hours stand; techs don't.
  // Rides on the same foreman/tech switch as financials — change this one
  // line if apprentices should see the burn too.
  const canSeeHours = perms ? perms.seeFinancials : true;
  const [showChecklist, setShowChecklist] = useState(false);
  const [themeKey, setThemeKey] = useState(() => { try { return localStorage.getItem(THEME_KEY) || "daylight"; } catch { return "daylight"; } });
  const T = THEMES[themeKey] || THEMES.daylight;
  const [tab, setTab] = useState("today");
  const [toast, setToast] = useState(null);
  const [copied, setCopied] = useState(null);

  /* ── log state (draft-persisted) ── */
  const [date, setDate] = useState(todayIso());
  const [projectId, setProjectId] = useState("");
  const [crew, setCrew] = useState([]);
  const [activities, setActivities] = useState("");
  const [photos, setPhotos] = useState([]); // File objects, compressed at submit
  const [submitting, setSubmitting] = useState(false);
  const [crewSheet, setCrewSheet] = useState(false);
  const [helperName, setHelperName] = useState("");
  const [helperFrom, setHelperFrom] = useState("");
  const [saveError, setSaveError] = useState("");
  const [online, setOnline] = useState(typeof navigator === "undefined" ? true : navigator.onLine);
  const [detailId, setDetailId] = useState(null);
  const [showWarranty, setShowWarranty] = useState(false);
  // write-in job (not in the app)
  const [wiName, setWiName] = useState("");
  const [wiNumber, setWiNumber] = useState("");
  const [wiKind, setWiKind] = useState("help");
  // tasksSeenAt as it was when Field Mode opened — NEW tags stay put while you look
  const [taskBaseline] = useState(tasksSeenAt);
  const fileRef = useRef(null);
  const camRef = useRef(null);
  const restored = useRef(false);

  const activeProjectsAll = (projects || []).filter(p => !p.movedToWarranty);
  // Jobs handed off to warranty: off the active list, but still openable for
  // callbacks — site info, docs, and history are exactly what a service visit needs.
  const warrantyProjects = (projects || []).filter(p => p.movedToWarranty)
    .map(p => ({ p, w: projectWarranty(p) }))
    .sort((a, b) => (a.w.status === "expired") - (b.w.status === "expired") || (a.w.daysLeft ?? 1e9) - (b.w.daysLeft ?? 1e9));
  /* Techs shouldn't scroll 20 jobs to find today's. Rank: scheduled today,
     then scheduled anywhere this week, then jobs they're on the team for,
     then everything else. */
  const weekIds = new Set();
  let todayIdForSort = null;
  {
    const s0 = schedule || {};
    for (let o = -1; o < 6; o++) {
      const d = new Date(); d.setDate(d.getDate() + o);
      const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const raw = s0[iso]?.[myName];
      const list = !raw ? [] : (typeof raw === "string" ? [{ type: "project", id: raw }] : Array.isArray(raw) ? raw : []);
      list.forEach(e => { if (e.type === "project" && e.id) { weekIds.add(e.id); if (o === 0) todayIdForSort = todayIdForSort || e.id; } });
    }
  }
  const rank = p => (p.id === todayIdForSort ? 0 : weekIds.has(p.id) ? 1 : (p.teamMembers || []).includes(myName) ? 2 : 3);
  const activeProjects = [...activeProjectsAll].sort((a, b) => rank(a) - rank(b) || (a.name || "").localeCompare(b.name || ""));
  const proj = activeProjects.find(p => p.id === projectId);
  const isWriteIn = projectId === WRITE_IN_ID;
  const logTarget = !!proj || isWriteIn;
  const newTasks = newTaskCount(linkedTasks, tasksSeenAt);
  // leaving the Today tab = you've seen the new assignments
  function goTab(id) {
    if (tab === "today" && id !== "today" && newTasks > 0 && onTasksSeen) onTasksSeen();
    setTab(id);
  }
  const today = todayIso();
  const todayEntries = scheduleEntries((schedule || {})[today]?.[myName]);
  const todayProjEntries = todayEntries.filter(e => e.type === "project" && activeProjects.some(p => p.id === e.id));
  const todayNotes = todayEntries.filter(e => e.type === "note");
  const loggedFor = (pid, iso) => (myLogs || []).some(l => l.date === (iso || today) && (l.entries || []).some(en => en.projectId === pid));
  const unloggedToday = todayProjEntries.filter(e => !loggedFor(e.id));
  // primary project: first unlogged assignment, else first assignment — drives the banner & site brain
  const todaysProject = activeProjects.find(p => p.id === (unloggedToday[0]?.id || todayProjEntries[0]?.id));

  /* draft restore / persist — a dead zone or killed tab never eats an entry */
  useEffect(() => {
    if (restored.current) return; restored.current = true;
    try {
      const raw = localStorage.getItem(DRAFT_KEY);
      if (raw) {
        const d = JSON.parse(raw);
        if (d.date === todayIso()) { // only restore same-day drafts
          setDate(d.date); setProjectId(d.projectId || ""); setCrew(d.crew || []); setActivities(d.activities || "");
          if ((d.crew || []).length || d.activities) setToast("Restored your unsent draft");
        } else localStorage.removeItem(DRAFT_KEY);
      }
    } catch {}
  }, []);
  useEffect(() => {
    if (!restored.current) return;
    try {
      if (crew.length === 0 && !activities) localStorage.removeItem(DRAFT_KEY);
      else localStorage.setItem(DRAFT_KEY, JSON.stringify({ date, projectId, crew, activities }));
    } catch {}
  }, [date, projectId, crew, activities]);

  useEffect(() => { try { localStorage.setItem(THEME_KEY, themeKey); } catch {} }, [themeKey]);
  useEffect(() => {
    const up = () => setOnline(true), down = () => setOnline(false);
    window.addEventListener("online", up); window.addEventListener("offline", down);
    return () => { window.removeEventListener("online", up); window.removeEventListener("offline", down); };
  }, []);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 2600); return () => clearTimeout(t); }, [toast]);
  useEffect(() => { if (!copied) return; const t = setTimeout(() => setCopied(null), 1500); return () => clearTimeout(t); }, [copied]);

  /* ── crew helpers ── */
  function memberTotal(c) { return c.allocations.reduce((s, a) => s + (parseFloat(a.hours) || 0), 0); }
  const totalHrs = crew.reduce((s, c) => s + memberTotal(c), 0);

  function startLog(pid) {
    setProjectId(pid);
    if (crew.length === 0) setCrew([{ id: genId(), name: myName, allocations: [{ id: genId(), hours: 0, category: LABOR_PHASES[0]?.id || "" }] }]);
    goTab("log");
  }
  function setAlloc(cid, aid, field, val) {
    setCrew(crew.map(c => c.id !== cid ? c : { ...c, allocations: c.allocations.map(a => a.id === aid ? { ...a, [field]: val } : a) }));
  }
  function bump(cid, aid, delta) {
    setCrew(crew.map(c => c.id !== cid ? c : { ...c, allocations: c.allocations.map(a => a.id === aid ? { ...a, hours: Math.max(0, Math.round(((parseFloat(a.hours) || 0) + delta) * 2) / 2) } : a) }));
  }
  function copyLastLog() {
    const last = (myLogs || [])[0];
    if (!last || !last.entries?.length) { setToast("No previous log to copy"); return; }
    const e = last.entries[0];
    setProjectId(e.writeIn ? WRITE_IN_ID : (e.projectId || ""));
    if (e.writeIn) { setWiName(e.writeIn.name || ""); setWiNumber(e.writeIn.number || ""); setWiKind(e.writeIn.kind || "other"); }
    setCrew((e.crewMembers || []).map(c => ({
      id: genId(), name: c.name, ...guestFields(c),
      allocations: (c.allocations?.length ? c.allocations : [{ hours: 0, category: LABOR_PHASES[0]?.id || "" }]).map(a => ({ id: genId(), hours: parseFloat(a.hours) || 0, category: a.category || LABOR_PHASES[0]?.id || "" })),
    })));
    setToast(`Copied crew & phases from ${last.date}`);
  }

  const dupPersonal = (myLogs || []).some(l => l.date === date && (l.entries || []).some(e => e.projectId === projectId));
  const dupOnProject = proj && (proj.dailyLogs || []).some(l => l.date === date && l.member === myName);

  /* ── submit ── */
  async function submit() {
    if (!logTarget || (isWriteIn && !wiName.trim()) || totalHrs === 0 || submitting) return;
    setSubmitting(true);
    try {
      const logId = genId();
      // photos: compress + upload first so URLs ride inside the log record
      let photoUrls = [];
      if (photos.length) {
        setToast(`Uploading ${photos.length} photo${photos.length > 1 ? "s" : ""}…`);
        try {
          photoUrls = await uploadLogPhotos(photos, proj ? proj.id : "writein", logId, (done, total) => setToast(`Uploading photos… ${done}/${total}`));
        } catch (e) {
          const why = e?.message || describeUploadError(e);
          if (!confirm(`${why}\n\nSubmit the log WITHOUT photos?\n\nOK = submit now (photos can be added later from the project's Daily Log tab)\nCancel = keep everything and try again`)) {
            setSaveError(why);
            setSubmitting(false);
            return;
          }
          photoUrls = [];
          setSaveError(`Log submitted without photos — ${why}`);
        }
      }

      const crewMembers = crew.map(c => ({
        name: c.name,
        ...guestFields(c),
        allocations: c.allocations.filter(a => (parseFloat(a.hours) || 0) > 0).map(a => ({ hours: parseFloat(a.hours), category: a.category })),
      })).filter(c => c.allocations.length > 0);

      const entry = proj
        ? { projectId: proj.id, activities, crewMembers }
        : { projectId: null, projectName: `✏ ${wiName.trim()}`, writeIn: { name: wiName.trim(), number: wiNumber.trim(), kind: wiKind }, activities, crewMembers };
      const personalLog = { id: genId(), date, submittedBy: myName, entries: [entry], createdAt: new Date().toISOString() };

      const crewLines = crewMembers.map(c => `${crewLabel(c)}: ${c.allocations.map(a => `${a.hours}h [${LABOR_PHASES.find(l => l.id === a.category)?.name || a.category}]`).join(" + ")}`);
      const projectLog = {
        id: logId, date, member: myName, hours: totalHrs,
        activities: activities + (crewLines.length ? `\nCrew: ${crewLines.join("; ")}` : ""),
        crewBreakdown: crewMembers,
        ...(photoUrls.length ? { photos: photoUrls } : {}),
        createdAt: new Date().toISOString(),
      };

      // Wait for the ACTUAL write. Never clear the draft or claim success
      // until Firebase confirms — a dead zone must not silently eat hours.
      try {
        const writeIn = isWriteIn ? buildWriteInLog({ id: logId, date, member: myName, jobName: wiName, jobNumber: wiNumber, kind: wiKind, crewMembers, activities, photos: photoUrls, phaseName: id => LABOR_PHASES.find(l => l.id === id)?.name || id }) : null;
        await onSubmit([personalLog, ...(myLogs || [])], proj ? [{ pid: proj.id, log: projectLog }] : [], writeIn ? [writeIn] : []);
      } catch {
        setSaveError("Couldn't reach the server — your log is still here. Move to better signal and hit Submit again.");
        setSubmitting(false);
        return;   // draft and form stay exactly as they were
      }

      try { localStorage.removeItem(DRAFT_KEY); } catch {}
      setSaveError("");
      setCrew([]); setActivities(""); setPhotos([]); setProjectId(""); setDate(todayIso());
      setTab("today");
      setWiName(""); setWiNumber("");
      setToast(`Log saved ✓ ${totalHrs}h on ${proj ? (proj.jobNumber ? "#" + proj.jobNumber : proj.name) : wiName.trim()}${photoUrls.length ? ` · ${photoUrls.length} photos` : ""}`);
    } finally { setSubmitting(false); }
  }

  /* ── styles ── */
  const card = { background: T.card, borderRadius: 14, border: `1px solid ${T.line}`, boxShadow: themeKey === "daylight" ? "0 1px 3px rgba(19,32,47,0.10)" : "0 1px 3px rgba(0,0,0,0.35)" };
  const eyebrow = { fontSize: 11, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: T.inkFaint };

  function copySite(label, val) {
    if (!val || val === "—") return;
    try { navigator.clipboard?.writeText(val); } catch {}
    setCopied(label); setToast(`${label} copied — ${val}`);
  }

  /* ════════ TODAY ════════ */
  const week = [0, 1, 2, 3, 4].map(o => {
    const iso = isoFor(o);
    const entries = scheduleEntries((schedule || {})[iso]?.[myName]);
    const projEntries = entries.filter(e => e.type === "project");
    const labels = entries.map(e => {
      if (e.type === "note") return "✏ " + e.text;
      const p = activeProjects.find(x => x.id === e.id);
      return p ? `${p.jobNumber ? "#" + p.jobNumber + " " : ""}${p.name}` : null;
    }).filter(Boolean);
    const loggedCount = projEntries.filter(e => loggedFor(e.id, iso)).length;
    const d = new Date(iso + "T12:00:00");
    return { iso, day: d.toLocaleDateString(undefined, { weekday: "short" }), date: d.toLocaleDateString(undefined, { month: "short", day: "numeric" }), labels, projCount: projEntries.length, loggedCount, today: iso === today };
  });

  const si = todaysProject?.siteInfo || {};
  const siteTiles = [["Gate code", si.gateCode], ["Lockbox", si.lockbox], ["Site contact", si.siteContact], ["IDF / Head end", si.idf]].filter(([, v]) => v);

  const ScreenToday = (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div>
        <div style={{ fontFamily: "'Outfit',sans-serif", fontSize: 25, fontWeight: 800, color: T.ink, lineHeight: 1.1 }}>
          {new Date().getHours() < 12 ? "Morning" : new Date().getHours() < 17 ? "Afternoon" : "Evening"}, {myName.split(" ")[0]}
        </div>
        <div style={{ fontSize: 13, color: T.inkSoft, marginTop: 3 }}>{new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}</div>
      </div>

      {linkedTasks.length > 0 && (
        <div style={{ ...card, padding: "13px 16px", borderLeft: `4px solid ${newTasks > 0 ? T.red : T.amber}` }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
            <div style={eyebrow}>🔥 Assigned to you</div>
            {newTasks > 0 && <span style={{ fontSize: 10.5, fontWeight: 800, padding: "2px 8px", borderRadius: 10, background: T.red, color: "#fff" }}>{newTasks} NEW</span>}
            <span style={{ marginLeft: "auto", fontSize: 11.5, color: T.inkFaint, fontWeight: 700 }}>{linkedTasks.filter(l => !l.task.done).length} open</span>
          </div>
          {linkedTasks.map(({ project, task, ref }) => (
            <div key={`${project.id}-${ref.id || ref.index}`} style={{ display: "flex", alignItems: "flex-start", gap: 10, padding: "9px 0", borderBottom: `1px solid ${T.line}` }}>
              <button onClick={() => onToggleTask && onToggleTask(project.id, ref, !task.done)} aria-label={task.done ? "Mark not done" : "Mark done"}
                style={{ width: 30, height: 30, borderRadius: 9, border: task.done ? "none" : `2px solid ${T.lineStrong}`, background: task.done ? T.green : "transparent", color: "#fff", fontSize: 15, fontWeight: 900, cursor: "pointer", flexShrink: 0 }}>{task.done ? "✓" : ""}</button>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 14, fontWeight: 700, color: task.done ? T.inkFaint : T.ink, textDecoration: task.done ? "line-through" : "none" }}>
                  {isNewTask(task, taskBaseline) && <span style={{ fontSize: 9.5, fontWeight: 800, padding: "1px 6px", borderRadius: 7, background: T.red, color: "#fff", marginRight: 6, verticalAlign: 2 }}>NEW</span>}
                  {task.text}
                </div>
                <button onClick={() => { goTab("projects"); setDetailId(project.id); }} style={{ background: "none", border: "none", padding: 0, marginTop: 2, cursor: "pointer", fontFamily: "inherit", fontSize: 11.5, fontWeight: 700, color: T.inkFaint, textAlign: "left" }}>
                  {project.jobNumber ? `#${project.jobNumber} ` : ""}{project.name}{task.assignedBy && !task.done ? ` · from ${task.assignedBy.split(" ")[0]}` : ""} ›
                </button>
              </div>
              {task.done && onClearTask && (
                <button onClick={() => onClearTask(project.id, ref)} aria-label="Remove from my list" title="Remove from my list — stays in the project's history"
                  style={{ width: 34, height: 34, borderRadius: 9, border: "none", background: "transparent", color: T.inkFaint, fontSize: 16, cursor: "pointer", flexShrink: 0 }}>✕</button>
              )}
            </div>
          ))}
        </div>
      )}

      {todaysProject && unloggedToday.length > 0 ? (
        <button onClick={() => startLog(unloggedToday[0].id)} style={{ ...card, border: `1.5px solid ${T.green}`, padding: "14px 16px", textAlign: "left", cursor: "pointer", display: "flex", alignItems: "center", gap: 12, fontFamily: "inherit" }}>
          <div style={{ width: 40, height: 40, borderRadius: 12, background: T.greenWash, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 19, flexShrink: 0 }}>📋</div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 14.5, fontWeight: 700, color: T.ink }}>You're scheduled at {activeProjects.find(p => p.id === unloggedToday[0].id)?.name}</div>
            <div style={{ fontSize: 12.5, color: T.inkSoft, marginTop: 1 }}>
              {todayProjEntries.length > 1 ? `${todayProjEntries.length - unloggedToday.length}/${todayProjEntries.length} jobs logged today` : "No log yet for today"}
            </div>
          </div>
          <div style={{ padding: "10px 14px", borderRadius: 10, background: T.green, color: "#fff", fontSize: 13, fontWeight: 800, whiteSpace: "nowrap" }}>Start log</div>
        </button>
      ) : todayProjEntries.length > 0 ? (
        <div style={{ ...card, padding: "14px 16px", display: "flex", alignItems: "center", gap: 12, borderLeft: `4px solid ${T.green}` }}>
          <div style={{ fontSize: 19 }}>✅</div>
          <div style={{ fontSize: 14, fontWeight: 700, color: T.ink }}>{todayProjEntries.length > 1 ? `All ${todayProjEntries.length} of today's logs are in` : `Today's log is in for ${todaysProject?.name}`}</div>
        </div>
      ) : todayNotes.length > 0 ? (
        <div style={{ ...card, padding: "14px 16px", borderLeft: `4px solid ${T.amber}` }}>
          <div style={{ fontSize: 14, fontWeight: 700, color: T.ink }}>✏️ Today: {todayNotes.map(n2 => n2.text).join(" · ")}</div>
          <div style={{ fontSize: 12.5, color: T.inkSoft, marginTop: 2 }}>Off the project board today — log hours from the Log tab if needed.</div>
        </div>
      ) : (
        <div style={{ ...card, padding: "14px 16px" }}>
          <div style={{ fontSize: 14, fontWeight: 700, color: T.ink }}>Nothing on the schedule for you today</div>
          <div style={{ fontSize: 12.5, color: T.inkSoft, marginTop: 2 }}>You can still log hours from the Log tab.</div>
        </div>
      )}
      {(todayProjEntries.length > 1 || (todayProjEntries.length > 0 && todayNotes.length > 0)) && (
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: -4 }}>
          {todayProjEntries.map((e, i) => { const p = activeProjects.find(x => x.id === e.id); const done = loggedFor(e.id); return (
            <button key={i} onClick={() => startLog(e.id)} style={{ padding: "7px 12px", borderRadius: 16, border: `1px solid ${done ? T.green : T.line}`, background: done ? T.greenWash : T.card, color: done ? T.green : T.ink, fontSize: 12, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" }}>{done ? "✓ " : ""}{p?.jobNumber ? "#" + p.jobNumber + " " : ""}{p?.name}</button>
          ); })}
          {todayNotes.map((n2, i) => <span key={"n" + i} style={{ padding: "7px 12px", borderRadius: 16, border: `1px solid ${T.amber}40`, background: T.amberWash, color: T.amber, fontSize: 12, fontWeight: 700, fontStyle: "italic" }}>✏ {n2.text}</span>)}
        </div>
      )}

      {todaysProject && (
        <div style={{ ...card, overflow: "hidden" }}>
          <div style={{ background: T.navy, padding: "14px 16px" }}>
            <div style={{ ...eyebrow, color: "#9FB1CC" }}>Today's assignment</div>
            <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginTop: 4, flexWrap: "wrap" }}>
              {todaysProject.jobNumber && <span style={{ fontSize: 13, fontWeight: 800, color: "#69BE28" }}>#{todaysProject.jobNumber}</span>}
              <span style={{ fontFamily: "'Outfit',sans-serif", fontSize: 19, fontWeight: 800, color: "#fff" }}>{todaysProject.name}</span>
            </div>
            <div style={{ fontSize: 12.5, color: "#9FB1CC", marginTop: 2 }}>{todaysProject.customer}{todaysProject.siteAddress ? ` · ${todaysProject.siteAddress}` : ""}</div>
            {(() => {
              const n = (todaysProject.changeOrders || []).filter(c => c && c.status === "approved").length;
              if (!n) return null;
              return (
                <button onClick={() => { goTab("projects"); setDetailId(todaysProject.id); }} style={{ display: "inline-flex", alignItems: "center", gap: 6, marginTop: 8, marginRight: 6, padding: "5px 10px", borderRadius: 16, background: "#F0A93B26", border: "1px solid #F0A93B66", color: "#F5C26B", fontSize: 11.5, fontWeight: 800, cursor: "pointer", fontFamily: "inherit" }}>
                  {n} CHANGE ORDER{n > 1 ? "S" : ""} · read scope ›
                </button>
              );
            })()}
            {canSeeHours && (() => {
              const t = laborTotals(todaysProject, LABOR_PHASES);
              if (!t.bid) return null;
              const over = t.remaining < 0;
              return (
                <div style={{ display: "inline-flex", alignItems: "center", gap: 6, marginTop: 8, padding: "5px 10px", borderRadius: 16, background: over ? "#B4231833" : "#ffffff14", border: `1px solid ${over ? "#F8717155" : "#ffffff22"}` }}>
                  <span style={{ fontSize: 11, fontWeight: 800, color: over ? "#F87171" : "#9FB1CC" }}>HOURS</span>
                  <span style={{ fontSize: 11.5, fontWeight: 700, color: "#fff" }}>{over ? `${Math.abs(t.remaining).toFixed(1)}h over` : `${t.remaining.toFixed(1)}h left`}</span>
                  <span style={{ fontSize: 11, color: "#9FB1CC" }}>· {t.pctUsed}% used</span>
                </div>
              );
            })()}
          </div>
          <div style={{ padding: "12px 16px 14px" }}>
            <div style={{ ...eyebrow, marginBottom: 8 }}>Site brain — tap to copy</div>
            {siteTiles.length === 0 && <div style={{ fontSize: 12.5, color: T.inkFaint }}>No site info added yet — the office can fill this in on the project's Overview.</div>}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              {siteTiles.map(([label, val]) => (
                <button key={label} onClick={() => copySite(label, val)} style={{ background: copied === label ? T.greenWash : T.cardAlt, border: `1px solid ${copied === label ? T.green : T.line}`, borderRadius: 10, padding: "10px 12px", textAlign: "left", cursor: "pointer", fontFamily: "inherit", minHeight: 58 }}>
                  <div style={{ fontSize: 10.5, fontWeight: 700, color: T.inkFaint, textTransform: "uppercase", letterSpacing: "0.05em" }}>{label}</div>
                  <div style={{ fontSize: 14, fontWeight: 800, color: copied === label ? T.green : T.ink, marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{copied === label ? "Copied ✓" : val}</div>
                </button>
              ))}
            </div>
            {si.parking && (
              <div style={{ marginTop: 8, display: "flex", alignItems: "center", gap: 7, padding: "9px 12px", borderRadius: 10, background: T.amberWash, border: `1px solid ${T.amber}30` }}>
                <span style={{ fontSize: 13 }}>🚧</span>
                <span style={{ fontSize: 12.5, fontWeight: 600, color: T.amber }}>{si.parking}</span>
              </div>
            )}
          </div>
        </div>
      )}

      <div style={{ ...card, padding: "14px 16px" }}>
        <div style={{ ...eyebrow, marginBottom: 10 }}>My week</div>
        {week.map(d => (
          <div key={d.iso} style={{ display: "flex", alignItems: "center", gap: 12, padding: "9px 0", borderBottom: `1px solid ${T.line}`, opacity: d.labels.length ? 1 : 0.55 }}>
            <div style={{ width: 44, textAlign: "center", flexShrink: 0 }}>
              <div style={{ fontSize: 12, fontWeight: 800, color: d.today ? T.green : T.inkSoft }}>{d.day}</div>
              <div style={{ fontSize: 10.5, color: T.inkFaint }}>{d.date}</div>
            </div>
            <div style={{ width: 3, alignSelf: "stretch", borderRadius: 2, background: d.today ? T.green : T.line }} />
            <div style={{ flex: 1, fontSize: 13.5, fontWeight: d.today ? 800 : 600, color: d.labels.length ? T.ink : T.inkFaint, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {d.labels.length ? d.labels.join("  ·  ") : "Off"}
            </div>
            {d.projCount > 0 && d.loggedCount === d.projCount && <span style={{ fontSize: 11, fontWeight: 800, color: T.green, flexShrink: 0 }}>LOGGED ✓</span>}
            {d.projCount > 1 && d.loggedCount > 0 && d.loggedCount < d.projCount && <span style={{ fontSize: 11, fontWeight: 800, color: T.amber, flexShrink: 0 }}>{d.loggedCount}/{d.projCount} LOGGED</span>}
            {d.today && d.projCount > 0 && d.loggedCount === 0 && <span style={{ fontSize: 11, fontWeight: 800, color: T.amber, flexShrink: 0 }}>TODAY</span>}
          </div>
        ))}
      </div>
    </div>
  );

  /* ════════ LOG ════════ */
  const rosterNames = (teamRoster || []).map(t => t.name);
  const helperHistory = pastHelpers(projects, rosterNames).filter(h => !crew.some(c => c.name.toLowerCase() === h.name.toLowerCase()));
  const HELP = T.name === "Office" ? { ink: "#C4B5FD", wash: "#8B5CF622", line: "#8B5CF655" } : { ink: "#5B21B6", wash: "#EDE9FE", line: "#C4B5FD" };
  function addHelper(name, from) {
    const m = resolveTypedMember(name, from, rosterNames, crew);
    if (!m) return;
    setCrew([...crew, { id: genId(), ...m, allocations: [{ id: genId(), hours: 0, category: LABOR_PHASES[0]?.id || "" }] }]);
    setHelperName(""); setHelperFrom(""); setCrewSheet(false);
  }
  const ScreenLog = (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
        <div style={{ fontFamily: "'Outfit',sans-serif", fontSize: 22, fontWeight: 800, color: T.ink }}>Daily log</div>
        <button onClick={copyLastLog} style={{ padding: "9px 14px", borderRadius: 10, border: `1.5px dashed ${T.green}`, background: T.greenWash, color: T.green, fontSize: 13, fontWeight: 800, cursor: "pointer", fontFamily: "inherit", minHeight: 42 }}>↻ Copy last log</button>
      </div>

      <div style={{ ...card, padding: "13px 16px" }}>
        <div style={{ display: "flex", gap: 10, alignItems: "flex-end", marginBottom: 10 }}>
          <div style={{ flex: 1 }}>
            <div style={{ ...eyebrow, marginBottom: 6 }}>Date</div>
            <input type="date" value={date} onChange={e => setDate(e.target.value)} style={{ width: "100%", padding: "11px 12px", borderRadius: 10, border: `1px solid ${(dupPersonal || dupOnProject) ? T.amber : T.line}`, background: T.cardAlt, color: T.ink, fontSize: 16, fontFamily: "inherit", boxSizing: "border-box" }} />
          </div>
        </div>
        {(dupPersonal || dupOnProject) && projectId && (
          <div style={{ padding: "9px 12px", borderRadius: 10, background: T.amberWash, border: `1px solid ${T.amber}40`, fontSize: 12.5, fontWeight: 700, color: T.amber, marginBottom: 10 }}>
            ⚠ You already submitted a log for this job on {date} — this would add a second one.
          </div>
        )}
        <div style={{ ...eyebrow, marginBottom: 8 }}>Project</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 250, overflowY: "auto" }}>
          {activeProjects.map(p => (
            <button key={p.id} onClick={() => startLog(p.id)} style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 13px", borderRadius: 11, border: projectId === p.id ? `2px solid ${T.green}` : `1px solid ${T.line}`, background: projectId === p.id ? T.greenWash : T.cardAlt, cursor: "pointer", fontFamily: "inherit", minHeight: 52, textAlign: "left" }}>
              {p.jobNumber && <span style={{ fontSize: 12.5, fontWeight: 800, color: T.green, flexShrink: 0 }}>#{p.jobNumber}</span>}
              <span style={{ flex: 1, fontSize: 14.5, fontWeight: 700, color: T.ink, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.name}</span>
              {projectId === p.id && <span style={{ color: T.green, fontWeight: 900 }}>✓</span>}
            </button>
          ))}
        </div>
        <button onClick={() => startLog(WRITE_IN_ID)} style={{ display: "flex", alignItems: "center", gap: 10, width: "100%", marginTop: 6, padding: "12px 13px", borderRadius: 11, border: isWriteIn ? `2px solid ${T.amber}` : `1.5px dashed ${T.lineStrong}`, background: isWriteIn ? T.amberWash : "transparent", cursor: "pointer", fontFamily: "inherit", minHeight: 52, textAlign: "left" }}>
          <span style={{ fontSize: 16 }}>✏</span>
          <span style={{ flex: 1 }}>
            <span style={{ display: "block", fontSize: 14.5, fontWeight: 700, color: T.ink }}>Write-in job</span>
            <span style={{ display: "block", fontSize: 11.5, color: T.inkFaint }}>Helped another crew, or a job that's not in the app</span>
          </span>
          {isWriteIn && <span style={{ color: T.amber, fontWeight: 900 }}>✓</span>}
        </button>
        {isWriteIn && (
          <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {WRITE_IN_KINDS.map(k => (
                <button key={k.id} onClick={() => setWiKind(k.id)} style={{ padding: "8px 12px", minHeight: 38, borderRadius: 20, border: wiKind === k.id ? `2px solid ${T.amber}` : `1px solid ${T.line}`, background: wiKind === k.id ? T.amberWash : "transparent", color: wiKind === k.id ? T.amber : T.inkSoft, fontSize: 12.5, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" }}>{k.label}</button>
              ))}
            </div>
            <input value={wiName} onChange={e => setWiName(e.target.value)} autoCapitalize="words" placeholder={WRITE_IN_KINDS.find(k => k.id === wiKind)?.placeholder}
              style={{ width: "100%", boxSizing: "border-box", minHeight: 48, padding: "0 14px", borderRadius: 11, border: `1px solid ${wiName.trim() ? T.line : T.amber}`, background: T.cardAlt, color: T.ink, fontSize: 16, fontFamily: "inherit", outline: "none" }} />
            <input value={wiNumber} onChange={e => setWiNumber(e.target.value)} inputMode="numeric" placeholder="Job # (if you know it)"
              style={{ width: "100%", boxSizing: "border-box", minHeight: 48, padding: "0 14px", borderRadius: 11, border: `1px solid ${T.line}`, background: T.cardAlt, color: T.ink, fontSize: 16, fontFamily: "inherit", outline: "none" }} />
            <div style={{ fontSize: 11.5, color: T.inkFaint }}>Hours go to the office and count as your log for the day. They don't count against any project in the app.</div>
          </div>
        )}
      </div>

      {logTarget && (
        <div style={{ ...card, padding: "13px 16px" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
            <div style={eyebrow}>Crew & hours</div>
            <div style={{ fontFamily: "'Outfit',sans-serif", fontSize: 15, fontWeight: 800, color: totalHrs > 0 ? T.green : T.inkFaint }}>{totalHrs}h total</div>
          </div>

          {crew.map(c => (
            <div key={c.id} style={{ background: T.cardAlt, border: `1px solid ${T.line}`, borderRadius: 12, padding: "12px 12px 10px", marginBottom: 8 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 9 }}>
                <span style={{ fontSize: 15, fontWeight: 800, color: T.ink, flex: 1, display: "flex", alignItems: "center", gap: 7, flexWrap: "wrap" }}>
                  {c.name}
                  {c.guest && <span style={{ fontSize: 10, fontWeight: 800, padding: "3px 7px", borderRadius: 9, background: HELP.wash, color: HELP.ink, letterSpacing: "0.04em" }}>HELPER{c.guestFrom ? ` · ${c.guestFrom.toUpperCase()}` : ""}</span>}
                </span>
                <span style={{ fontSize: 14, fontWeight: 800, color: memberTotal(c) > 0 ? T.green : T.inkFaint }}>{memberTotal(c)}h</span>
                <button onClick={() => setCrew(crew.filter(x => x.id !== c.id))} style={{ width: 32, height: 32, borderRadius: 8, border: "none", background: "transparent", color: T.inkFaint, fontSize: 16, cursor: "pointer" }}>✕</button>
              </div>

              {c.allocations.map(a => {
                const rem = proj ? remainingHours(proj, a.category) : 0;
                const after = rem - (parseFloat(a.hours) || 0);
                const over = (parseFloat(a.hours) || 0) > 0 && after < 0;
                return (
                  <div key={a.id} style={{ marginBottom: 10, paddingBottom: 8, borderBottom: c.allocations.length > 1 ? `1px dashed ${T.line}` : "none" }}>
                    <div style={{ display: "flex", gap: 6, marginBottom: 8 }}>
                      {HOUR_CHIPS.map(h => (
                        <button key={h} onClick={() => setAlloc(c.id, a.id, "hours", h)} style={{ flex: 1, minHeight: 46, borderRadius: 10, border: "none", background: a.hours === h ? T.chipOn : T.chip, color: a.hours === h ? T.chipOnInk : T.ink, fontSize: 17, fontWeight: 800, cursor: "pointer", fontFamily: "'Outfit',sans-serif" }}>{h}</button>
                      ))}
                      <button onClick={() => bump(c.id, a.id, 0.5)} style={{ flex: 0.8, minHeight: 46, borderRadius: 10, border: `1px solid ${T.lineStrong}`, background: "transparent", color: T.ink, fontSize: 15, fontWeight: 800, cursor: "pointer" }}>+½</button>
                      <button onClick={() => bump(c.id, a.id, -0.5)} style={{ flex: 0.8, minHeight: 46, borderRadius: 10, border: `1px solid ${T.lineStrong}`, background: "transparent", color: T.ink, fontSize: 15, fontWeight: 800, cursor: "pointer" }}>−½</button>
                    </div>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      {LABOR_PHASES.map(lp => (
                        <button key={lp.id} onClick={() => setAlloc(c.id, a.id, "category", lp.id)} style={{ padding: "8px 12px", minHeight: 38, borderRadius: 20, border: a.category === lp.id ? `2px solid ${T.green}` : `1px solid ${T.line}`, background: a.category === lp.id ? T.greenWash : "transparent", color: a.category === lp.id ? T.green : T.inkSoft, fontSize: 12, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" }}>{lp.name}</button>
                      ))}
                    </div>
                    {proj && (parseFloat(a.hours) || 0) > 0 && (
                      <div style={{ marginTop: 7, fontSize: 12, fontWeight: 700, color: over ? T.red : after < rem * 0.2 ? T.amber : T.inkFaint }}>
                        {over ? `⚠ Overruns ${LABOR_PHASES.find(l => l.id === a.category)?.name || ""} by ${Math.abs(after).toFixed(1)}h — only ${rem.toFixed(1)}h remained` : `${rem.toFixed(1)}h left on ${LABOR_PHASES.find(l => l.id === a.category)?.name || ""} → ${after.toFixed(1)}h after this`}
                      </div>
                    )}
                  </div>
                );
              })}
              <button onClick={() => setCrew(crew.map(x => x.id === c.id ? { ...x, allocations: [...x.allocations, { id: genId(), hours: 0, category: LABOR_PHASES[0]?.id || "" }] } : x))} style={{ fontSize: 12, fontWeight: 700, color: T.inkSoft, background: "none", border: "none", cursor: "pointer", padding: "4px 0", fontFamily: "inherit" }}>+ Split another phase</button>
            </div>
          ))}

          <button onClick={() => setCrewSheet(true)} style={{ width: "100%", minHeight: 46, borderRadius: 11, border: `1.5px dashed ${T.lineStrong}`, background: "transparent", color: T.inkSoft, fontSize: 14, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" }}>+ Add crew member</button>
        </div>
      )}

      {logTarget && (
        <div style={{ ...card, padding: "13px 16px" }}>
          <div style={{ ...eyebrow, marginBottom: 8 }}>Work performed</div>
          <textarea value={activities} onChange={e => setActivities(e.target.value)} placeholder="Finished Bldg C camera trim, terminated IDF-2, gate operator parts arrived…"
            style={{ width: "100%", minHeight: 84, padding: "11px 13px", borderRadius: 11, border: `1px solid ${T.line}`, background: T.cardAlt, color: T.ink, fontSize: 16, fontFamily: "inherit", outline: "none", resize: "vertical", boxSizing: "border-box" }} />
          {/* Two inputs on purpose. `capture` forces the camera and HIDES the
              library, which broke the actual field workflow: crews shoot
              photos all day and write the log at 4:30. Library is primary;
              the camera stays one tap away. */}
          <input ref={fileRef} type="file" accept="image/*" multiple style={{ display: "none" }}
            onChange={e => { const fs = Array.from(e.target.files || []); if (fs.length) setPhotos([...photos, ...fs]); e.target.value = ""; }} />
          <input ref={camRef} type="file" accept="image/*" capture="environment" style={{ display: "none" }}
            onChange={e => { const fs = Array.from(e.target.files || []); if (fs.length) setPhotos([...photos, ...fs]); e.target.value = ""; }} />
          <div style={{ display: "flex", gap: 8, marginTop: 9 }}>
            <button onClick={() => fileRef.current?.click()} style={{ flex: 1, minHeight: 50, borderRadius: 11, border: `1.5px solid ${T.green}`, background: T.greenWash, color: T.green, fontSize: 14.5, fontWeight: 800, cursor: "pointer", fontFamily: "inherit" }}>
              🖼 From today's photos{photos.length > 0 ? ` (${photos.length})` : ""}
            </button>
            <button onClick={() => camRef.current?.click()} title="Take a photo now" style={{ minHeight: 50, padding: "0 18px", borderRadius: 11, border: `1px solid ${T.lineStrong}`, background: "transparent", color: T.ink, fontSize: 18, cursor: "pointer", fontFamily: "inherit" }}>
              📷
            </button>
            {photos.length > 0 && <button onClick={() => setPhotos([])} style={{ minHeight: 50, padding: "0 16px", borderRadius: 11, border: `1px solid ${T.line}`, background: "transparent", color: T.inkSoft, fontSize: 13.5, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" }}>Clear</button>}
          </div>
          {photos.length > 0 && <div style={{ fontSize: 11.5, color: T.inkFaint, marginTop: 8 }}>{photos.length} photo{photos.length > 1 ? "s" : ""} ready — they compress on your phone before upload, so this works on one bar.</div>}
        </div>
      )}

      {saveError && (
        <div style={{ padding: "12px 14px", borderRadius: 12, background: "#B4231818", border: `1.5px solid ${T.red}`, color: T.red, fontSize: 13, fontWeight: 700, lineHeight: 1.5 }}>
          ⚠ {saveError}
        </div>
      )}
      {logTarget && (
        <button onClick={submit} disabled={totalHrs === 0 || submitting || (isWriteIn && !wiName.trim())} style={{ width: "100%", minHeight: 56, borderRadius: 14, border: "none", background: totalHrs > 0 && !submitting ? T.green : T.chip, color: totalHrs > 0 && !submitting ? "#fff" : T.inkFaint, fontSize: 17, fontWeight: 800, fontFamily: "'Outfit',sans-serif", cursor: totalHrs > 0 && !submitting ? "pointer" : "default" }}>
          {submitting ? "Saving…" : `Submit log — ${totalHrs}h${photos.length ? ` · ${photos.length} photo${photos.length > 1 ? "s" : ""}` : ""}`}
        </button>
      )}
      <div style={{ height: 4 }} />
    </div>
  );

  /* ════════ PROJECTS ════════ */
  const detail = (projects || []).find(p => p.id === detailId);

  const ProjectDetailScreen = detail && (() => {
    const psi = detail.siteInfo || {};
    const siteRows = [["Gate code", psi.gateCode], ["Lockbox", psi.lockbox], ["Site contact", psi.siteContact], ["IDF / Head end", psi.idf]].filter(([, v]) => v);
    const myTasks = (detail.tasks || []).filter(t => !t.done && (!t.assignee || t.assignee === myName));
    // Office-only documents (PIF, takeoffs, invoices) carry pricing and
    // margin — foremen see them, technicians don't.
    const docs = (detail.documents || []).filter(d => !d.restricted || canSeeHours);
    const hiddenDocs = (detail.documents || []).length - docs.length;
    const recentLogs = (detail.dailyLogs || []).slice(0, 3);
    const mapsUrl = detail.siteAddress ? `https://maps.google.com/?q=${encodeURIComponent(detail.siteAddress)}` : null;
    const telUrl = detail.contactPhone ? `tel:${detail.contactPhone.replace(/[^\d+]/g, "")}` : null;

    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <button onClick={() => setDetailId(null)} style={{ alignSelf: "flex-start", display: "flex", alignItems: "center", gap: 6, padding: "9px 14px 9px 10px", borderRadius: 10, border: `1px solid ${T.line}`, background: T.card, color: T.inkSoft, fontSize: 13.5, fontWeight: 700, cursor: "pointer", fontFamily: "inherit", minHeight: 42 }}>‹ {detail.movedToWarranty ? "Projects & warranty" : "All projects"}</button>

        {/* Header */}
        <div style={{ ...card, overflow: "hidden" }}>
          <div style={{ background: T.navy, padding: "14px 16px" }}>
            <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
              {detail.jobNumber && <span style={{ fontSize: 13, fontWeight: 800, color: "#69BE28" }}>#{detail.jobNumber}</span>}
              <span style={{ fontFamily: "'Outfit',sans-serif", fontSize: 19, fontWeight: 800, color: "#fff" }}>{detail.name}</span>
            </div>
            <div style={{ fontSize: 12.5, color: "#9FB1CC", marginTop: 2 }}>{detail.customer}{detail.type ? ` · ${detail.type === "retrofit" ? "Retrofit" : "New Construction"}` : ""}</div>
          </div>
          {(mapsUrl || telUrl) && (
            <div style={{ display: "flex", gap: 8, padding: "10px 12px" }}>
              {mapsUrl && <a href={mapsUrl} target="_blank" rel="noreferrer" style={{ flex: 1, minHeight: 46, borderRadius: 10, background: T.greenWash, border: `1px solid ${T.green}50`, color: T.green, fontSize: 13.5, fontWeight: 800, display: "flex", alignItems: "center", justifyContent: "center", gap: 7, textDecoration: "none" }}>🧭 Directions</a>}
              {telUrl && <a href={telUrl} style={{ flex: 1, minHeight: 46, borderRadius: 10, background: T.cardAlt, border: `1px solid ${T.line}`, color: T.ink, fontSize: 13.5, fontWeight: 800, display: "flex", alignItems: "center", justifyContent: "center", gap: 7, textDecoration: "none" }}>📞 {detail.contactName ? detail.contactName.split(" ")[0] : "Call"}</a>}
            </div>
          )}
          {detail.siteAddress && <div style={{ padding: "0 16px 12px", fontSize: 12.5, color: T.inkSoft }}>📍 {detail.siteAddress}</div>}
          {(() => {
            const primary = String(detail.contactName || "").trim().toLowerCase();
            const others = (detail.contacts || []).filter(c => c && c.name && c.name.trim().toLowerCase() !== primary && (c.phone || c.email));
            if (!others.length) return null;
            return (
              <div style={{ padding: "0 16px 12px", display: "flex", flexDirection: "column", gap: 6 }}>
                {others.map((c, i) => (
                  <div key={c.id || i} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, color: T.ink }}>
                    <span style={{ flex: 1 }}><strong>{c.name}</strong>{c.role ? <span style={{ color: T.inkFaint }}> · {c.role}</span> : null}</span>
                    {c.phone && <a href={`tel:${String(c.phone).replace(/[^\d+]/g, "")}`} style={{ padding: "6px 10px", borderRadius: 8, border: `1px solid ${T.line}`, color: T.green, fontWeight: 800, fontSize: 12.5, textDecoration: "none" }}>Call</a>}
                  </div>
                ))}
              </div>
            );
          })()}
        </div>

        {/* Warranty status — warranty jobs only */}
        {detail.movedToWarranty && (() => {
          const w = projectWarranty(detail);
          const st = WARRANTY_STATUS[w.status];
          return (
            <div style={{ ...card, padding: "13px 16px", borderLeft: `4px solid ${st.color}` }}>
              <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
                <div style={{ fontSize: 14.5, fontWeight: 800, color: T.ink }}>🛡 {w.status === "expired" ? "Warranty ended" : "In warranty"}</div>
                <div style={{ fontSize: 13, fontWeight: 800, color: st.color }}>{daysLeftLabel(w)}</div>
              </div>
              <div style={{ fontSize: 12.5, color: T.inkSoft, marginTop: 3 }}>{fmtDay(w.start)} → <strong style={{ color: T.ink }}>{fmtDay(w.end)}</strong></div>
              <div style={{ fontSize: 11.5, color: T.inkFaint, marginTop: 6 }}>
                {w.status === "expired" ? "Out of warranty — service work here is billable. Check with the office before starting." : "Covered under FWT warranty. Check with the office before doing service work."}
              </div>
            </div>
          );
        })()}

        {/* Site brain */}
        {(siteRows.length > 0 || psi.parking) && (
          <div style={{ ...card, padding: "13px 16px" }}>
            <div style={{ ...eyebrow, marginBottom: 8 }}>Site brain — tap to copy</div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              {siteRows.map(([label, val]) => (
                <button key={label} onClick={() => copySite(label, val)} style={{ background: copied === label ? T.greenWash : T.cardAlt, border: `1px solid ${copied === label ? T.green : T.line}`, borderRadius: 10, padding: "10px 12px", textAlign: "left", cursor: "pointer", fontFamily: "inherit", minHeight: 58 }}>
                  <div style={{ fontSize: 10.5, fontWeight: 700, color: T.inkFaint, textTransform: "uppercase" }}>{label}</div>
                  <div style={{ fontSize: 14, fontWeight: 800, color: copied === label ? T.green : T.ink, marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{copied === label ? "Copied ✓" : val}</div>
                </button>
              ))}
            </div>
            {psi.parking && <div style={{ marginTop: 8, padding: "9px 12px", borderRadius: 10, background: T.amberWash, border: `1px solid ${T.amber}30`, fontSize: 12.5, fontWeight: 600, color: T.amber }}>🚧 {psi.parking}</div>}
          </div>
        )}

        {/* Hours — foremen only */}
        {canSeeHours && (() => {
          const t = laborTotals(detail, LABOR_PHASES);
          if (!t.bid) return null;
          const phases = LABOR_PHASES.filter(lp => bidHours(detail, lp.id) > 0 || usedHours(detail, lp.id) > 0);
          const over = t.remaining < 0;
          return (
            <div style={{ ...card, padding: "13px 16px" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
                <div style={eyebrow}>Hours on this job</div>
                <div style={{ fontSize: 12, fontWeight: 800, color: over ? T.red : t.pctUsed > 90 ? T.amber : T.green }}>
                  {t.used.toFixed(1)} of {t.bid.toFixed(1)}h · {t.pctUsed}%
                </div>
              </div>

              <div style={{ height: 10, borderRadius: 5, background: T.chip, overflow: "hidden", marginBottom: 4 }}>
                <div style={{ width: `${Math.min(t.pctUsed, 100)}%`, height: "100%", borderRadius: 5, background: over ? T.red : t.pctUsed > 90 ? T.amber : T.green }} />
              </div>
              <div style={{ fontSize: 12.5, fontWeight: 700, color: over ? T.red : T.inkSoft, marginBottom: 12 }}>
                {over ? `⚠ Over by ${Math.abs(t.remaining).toFixed(1)}h` : `${t.remaining.toFixed(1)}h remaining`}
              </div>

              {phases.map(lp => {
                const b = bidHours(detail, lp.id), u = usedHours(detail, lp.id), r = b - u;
                const pct = b > 0 ? Math.round((u / b) * 100) : 100;
                const phaseOver = r < 0;
                return (
                  <div key={lp.id} style={{ marginBottom: 9 }}>
                    <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginBottom: 3 }}>
                      <span style={{ fontSize: 13, fontWeight: 600, color: T.ink, flex: 1 }}>{lp.name}</span>
                      <span style={{ fontSize: 12, color: T.inkFaint, fontVariantNumeric: "tabular-nums" }}>{u.toFixed(1)} / {b.toFixed(1)}h</span>
                      <span style={{ fontSize: 12, fontWeight: 800, color: phaseOver ? T.red : r < b * 0.2 ? T.amber : T.green, width: 58, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                        {phaseOver ? `+${Math.abs(r).toFixed(1)}` : r.toFixed(1)}h
                      </span>
                    </div>
                    <div style={{ height: 5, borderRadius: 3, background: T.chip, overflow: "hidden" }}>
                      <div style={{ width: `${Math.min(pct, 100)}%`, height: "100%", borderRadius: 3, background: phaseOver ? T.red : pct > 90 ? T.amber : T.green }} />
                    </div>
                  </div>
                );
              })}
              <div style={{ fontSize: 11, color: T.inkFaint, marginTop: 4 }}>Used hours come from submitted daily logs and update as your crew logs time.</div>
            </div>
          );
        })()}

        {/* Scope */}
        {detail.scopeNotes && (
          <div style={{ ...card, padding: "13px 16px" }}>
            <div style={{ ...eyebrow, marginBottom: 8 }}>Scope of work</div>
            <div style={{ fontSize: 13.5, color: T.ink, lineHeight: 1.6, whiteSpace: "pre-wrap" }}>{detail.scopeNotes}</div>
          </div>
        )}

        {/* Change orders: approved ones only. Pending and rejected change
            orders are not work the crew should start on. No dollar amounts
            here; added hours show to foremen, like the rest of the hours. */}
        {(() => {
          const all = detail.changeOrders || [];
          const live = all.map((co, i) => ({ co, n: i + 1 })).filter(x => x.co && x.co.status === "approved");
          if (!live.length) return null;
          return (
            <div style={{ ...card, padding: "13px 16px", borderLeft: `4px solid ${T.amber}` }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10 }}>
                <div style={eyebrow}>Change orders</div>
                <span style={{ fontSize: 11, fontWeight: 800, color: T.amber, marginLeft: "auto" }}>{live.length} APPROVED</span>
              </div>
              {live.map(({ co, n }, i) => {
                const h = changeOrderTotalHours(co);
                const phases = LABOR_PHASES.filter(lp => parseFloat((co.hours || {})[lp.id]));
                return (
                  <div key={co.id || n} style={{ paddingBottom: i < live.length - 1 ? 12 : 0, marginBottom: i < live.length - 1 ? 12 : 0, borderBottom: i < live.length - 1 ? `1px solid ${T.line}` : "none" }}>
                    <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginBottom: 4 }}>
                      <span style={{ fontSize: 11.5, fontWeight: 800, color: T.amber, flexShrink: 0 }}>CO-{n}</span>
                      <span style={{ fontSize: 14.5, fontWeight: 800, color: T.ink, flex: 1 }}>{co.description}</span>
                    </div>
                    {(co.scope || "").trim()
                      ? <div style={{ fontSize: 13.5, color: T.ink, lineHeight: 1.6, whiteSpace: "pre-wrap" }}>{co.scope}</div>
                      : <div style={{ fontSize: 12.5, color: T.inkFaint }}>No scope written up yet. Ask the office before starting this work.</div>}
                    <div style={{ fontSize: 11.5, color: T.inkFaint, marginTop: 6 }}>
                      {co.date ? `Added ${co.date}` : ""}
                      {canSeeHours && h !== 0 ? `${co.date ? " · " : ""}${h > 0 ? "+" : ""}${h}h (${phases.map(lp => `${lp.name} ${co.hours[lp.id]}h`).join(", ")})` : ""}
                    </div>
                  </div>
                );
              })}
            </div>
          );
        })()}

        {/* Job milestones the foreman reports (e.g. rough-in complete → progress invoice) */}
        {onFieldMilestone && (perms?.jobRole === "foreman" || perms?.jobRole === "admin") && (() => {
          const open = milestoneStates(detail, { phases: [], schedule }).filter(m => m.field && !m.done && !m.na);
          if (!open.length) return null;
          return (
            <div style={{ ...card, padding: "13px 16px" }}>
              <div style={{ ...eyebrow, marginBottom: 8 }}>Report to the office</div>
              {open.map(m => (
                <button key={m.id} onClick={() => { if (window.confirm(`Mark "${m.label}" on ${detail.name}?\n\nThe office uses this to send the next invoice.`)) onFieldMilestone(detail.id, m.id); }}
                  style={{ width: "100%", padding: "14px 16px", borderRadius: 12, border: `2px solid ${T.green}`, background: "transparent", color: T.green, fontSize: 15, fontWeight: 800, cursor: "pointer", fontFamily: "inherit", marginBottom: 6 }}>
                  ✓ {m.label}
                </button>
              ))}
            </div>
          );
        })()}

        {/* Completion checklist — field items for this job */}
        {onChecklistSet && (() => {
          const jr = perms?.jobRole || "tech";
          const st = checklistState(detail, { schedule }).filter(x => isMine(x, jr === "admin" ? "foreman" : jr));
          const pg = checklistProgress(st);
          const holds = st.filter(x => x.hold && !x.done && !x.na).length;
          const theme = { text: T.ink, sub: T.inkSoft, mute: T.inkFaint, card: T.cardAlt, line: T.line, track: T.chip, input: T.card, green: T.greenBright, boxLine: T.lineStrong, holdText: T.red };
          return (
            <div style={{ ...card, padding: "13px 16px" }}>
              <button onClick={() => setShowChecklist(v => !v)} style={{ display: "flex", alignItems: "center", gap: 10, width: "100%", background: "none", border: "none", padding: 0, cursor: "pointer", fontFamily: "inherit", textAlign: "left" }}>
                <div style={{ flex: 1 }}>
                  <div style={{ ...eyebrow, marginBottom: 4 }}>Job checklist</div>
                  <div style={{ fontSize: 14, fontWeight: 700, color: T.ink }}>{pg.done} of {pg.total} done{holds ? <span style={{ color: T.red }}> · {holds} hold point{holds > 1 ? "s" : ""} open</span> : ""}</div>
                  <div style={{ height: 6, borderRadius: 3, background: T.chip, marginTop: 7, overflow: "hidden" }}><div style={{ width: `${pg.pct}%`, height: "100%", background: T.greenBright }} /></div>
                </div>
                <span style={{ fontSize: 13, fontWeight: 700, color: T.green }}>{showChecklist ? "Close" : "Open ›"}</span>
              </button>
              {showChecklist && (
                <div style={{ marginTop: 12 }}>
                  <ChecklistTab compact project={detail} jobRole={jr === "admin" ? "foreman" : jr} myName={myName} schedule={schedule} theme={theme}
                    onSet={(k, v) => onChecklistSet(detail.id, k, v)} />
                </div>
              )}
            </div>
          );
        })()}

        {/* My tasks */}
        {myTasks.length > 0 && (
          <div style={{ ...card, padding: "13px 16px" }}>
            <div style={{ ...eyebrow, marginBottom: 8 }}>Open tasks{myTasks.some(t => t.assignee === myName) ? " (yours + unassigned)" : ""}</div>
            {myTasks.map(t => (
              <button key={t.id} onClick={() => { if (onUpdateProject && confirm(`Mark done: "${t.text}"?`)) { onUpdateProject(detail.id, { tasks: detail.tasks.map(x => x.id === t.id ? { ...x, done: true } : x) }); setToast("Task checked off ✓"); } }}
                style={{ display: "flex", alignItems: "flex-start", gap: 10, width: "100%", padding: "10px 4px", border: "none", borderBottom: `1px solid ${T.line}`, background: "none", cursor: "pointer", fontFamily: "inherit", textAlign: "left", minHeight: 44 }}>
                <span style={{ width: 22, height: 22, borderRadius: 7, border: `2px solid ${T.lineStrong}`, flexShrink: 0, marginTop: 1 }} />
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 600, color: T.ink }}>{t.text}</div>
                  {t.assignee && <div style={{ fontSize: 11, color: t.assignee === myName ? T.green : T.inkFaint, fontWeight: 700 }}>{t.assignee === myName ? "Assigned to you" : t.assignee}</div>}
                </div>
              </button>
            ))}
            <div style={{ fontSize: 11, color: T.inkFaint, marginTop: 8 }}>Tap a task to check it off.</div>
          </div>
        )}

        {/* Drawings (redline in the field) */}
        <FieldDrawingsCard project={detail} myName={myName} T={T} card={card} eyebrow={eyebrow} />

        {/* Documents */}
        {(docs.length > 0 || hiddenDocs > 0) && (
          <div style={{ ...card, padding: "13px 16px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
              <div style={eyebrow}>Documents & drawings</div>
              <span style={{ fontSize: 11, color: T.inkFaint, marginLeft: "auto" }}>{docs.length}</span>
            </div>
            {docs.length === 0 && (
              <div style={{ fontSize: 12.5, color: T.inkFaint, padding: "6px 0" }}>Nothing shared for this job yet.</div>
            )}
            {docs.map((d, i) => d.fileUrl ? (
              <a key={i} href={d.fileUrl} target="_blank" rel="noreferrer" style={{ display: "flex", alignItems: "center", gap: 10, padding: "11px 4px", borderBottom: `1px solid ${T.line}`, textDecoration: "none", minHeight: 48 }}>
                <span style={{ fontSize: 17 }}>{/pdf/i.test(d.fileName || d.name) ? "📕" : /dwg|plan|drawing/i.test(d.type || "") ? "📐" : "📄"}</span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 700, color: T.ink, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{d.name || d.fileName}</div>
                  <div style={{ fontSize: 11, color: T.inkFaint }}>
                    {[d.type, d.fileSize ? `${Math.max(1, Math.round(d.fileSize / 1024))} KB` : ""].filter(Boolean).join(" · ")}
                  </div>
                </div>
                <span style={{ color: T.green, fontWeight: 800, fontSize: 13 }}>Open ›</span>
              </a>
            ) : (
              <div key={i} style={{ display: "flex", alignItems: "center", gap: 10, padding: "11px 4px", borderBottom: `1px solid ${T.line}`, opacity: 0.6, minHeight: 48 }}>
                <span style={{ fontSize: 17 }}>📄</span>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 700, color: T.ink }}>{d.name}</div>
                  <div style={{ fontSize: 11, color: T.inkFaint }}>No file attached — ask the office</div>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Recent logs */}
        {recentLogs.length > 0 && (
          <div style={{ ...card, padding: "13px 16px" }}>
            <div style={{ ...eyebrow, marginBottom: 8 }}>Recent daily logs</div>
            {recentLogs.map((l, i) => (
              <div key={l.id || i} style={{ padding: "10px 0", borderBottom: `1px solid ${T.line}` }}>
                <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 3 }}>
                  <span style={{ fontSize: 12.5, fontWeight: 800, color: T.ink }}>{l.date}</span>
                  {l.member && <span style={{ fontSize: 11.5, color: T.inkFaint }}>{l.member}</span>}
                  {l.hours > 0 && <span style={{ fontSize: 11.5, fontWeight: 800, color: T.amber }}>{l.hours}h</span>}
                </div>
                <div style={{ fontSize: 12.5, color: T.inkSoft, lineHeight: 1.5, whiteSpace: "pre-wrap", display: "-webkit-box", WebkitLineClamp: 3, WebkitBoxOrient: "vertical", overflow: "hidden" }}>{l.activities}</div>
                {l.photos?.length > 0 && (
                  <div style={{ display: "flex", gap: 5, marginTop: 6 }}>
                    {l.photos.slice(0, 4).map((u, pi) => <a key={pi} href={u} target="_blank" rel="noreferrer"><img src={u} alt="" style={{ width: 52, height: 52, objectFit: "cover", borderRadius: 8, border: `1px solid ${T.line}` }} /></a>)}
                    {l.photos.length > 4 && <span style={{ fontSize: 11, color: T.inkFaint, alignSelf: "center" }}>+{l.photos.length - 4}</span>}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {!detail.movedToWarranty && <button onClick={() => startLog(detail.id)} style={{ width: "100%", minHeight: 52, borderRadius: 13, border: "none", background: T.green, color: "#fff", fontSize: 15.5, fontWeight: 800, fontFamily: "'Outfit',sans-serif", cursor: "pointer" }}>Log hours on this job</button>}
        <div style={{ height: 4 }} />
      </div>
    );
  })();

  const ScreenProjects = detail ? ProjectDetailScreen : (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ fontFamily: "'Outfit',sans-serif", fontSize: 22, fontWeight: 800, color: T.ink, marginBottom: 2 }}>Projects</div>
      {activeProjects.map(p => {
        const psi = p.siteInfo || {};
        const docCount = (p.documents || []).length;
        const taskCount = (p.tasks || []).filter(t => !t.done && (!t.assignee || t.assignee === myName)).length;
        return (
          <button key={p.id} onClick={() => setDetailId(p.id)} style={{ ...card, padding: "14px 16px", cursor: "pointer", fontFamily: "inherit", textAlign: "left", width: "100%" }}>
            <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
              {p.jobNumber && <span style={{ fontSize: 12.5, fontWeight: 800, color: T.green }}>#{p.jobNumber}</span>}
              <span style={{ fontSize: 15.5, fontWeight: 800, color: T.ink, flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.name}</span>
              <span style={{ color: T.inkFaint, fontWeight: 800 }}>›</span>
            </div>
            <div style={{ fontSize: 12.5, color: T.inkSoft, marginTop: 2 }}>{p.customer}</div>
            <div style={{ display: "flex", gap: 12, marginTop: 8, fontSize: 11.5, color: T.inkFaint, fontWeight: 600, flexWrap: "wrap" }}>
              {p.siteAddress && <span>📍 {p.siteAddress.split(",")[0]}</span>}
              {docCount > 0 && <span>📄 {docCount} doc{docCount > 1 ? "s" : ""}</span>}
              {taskCount > 0 && <span style={{ color: T.amber }}>✓ {taskCount} task{taskCount > 1 ? "s" : ""}</span>}
              {psi.gateCode && <span>🔑 Gate {psi.gateCode}</span>}
            </div>
          </button>
        );
      })}

      {warrantyProjects.length > 0 && (
        <>
          <button onClick={() => setShowWarranty(!showWarranty)} style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8, padding: "12px 4px", minHeight: 46, background: "none", border: "none", borderTop: `1px solid ${T.line}`, cursor: "pointer", fontFamily: "inherit", textAlign: "left", width: "100%" }}>
            <span style={{ fontSize: 15, fontWeight: 800, color: T.ink, flex: 1 }}>🛡 In warranty <span style={{ color: T.inkFaint, fontWeight: 700 }}>{warrantyProjects.length}</span></span>
            <span style={{ fontSize: 12.5, fontWeight: 700, color: T.inkSoft }}>{showWarranty ? "Hide ▲" : "Show ▼"}</span>
          </button>
          {showWarranty && warrantyProjects.map(({ p, w }) => {
            const st = WARRANTY_STATUS[w.status];
            return (
              <button key={p.id} onClick={() => setDetailId(p.id)} style={{ ...card, padding: "13px 16px", cursor: "pointer", fontFamily: "inherit", textAlign: "left", width: "100%", borderLeft: `4px solid ${st.color}`, opacity: w.status === "expired" ? 0.75 : 1 }}>
                <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
                  {p.jobNumber && <span style={{ fontSize: 12.5, fontWeight: 800, color: T.green }}>#{p.jobNumber}</span>}
                  <span style={{ fontSize: 15, fontWeight: 800, color: T.ink, flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.name}</span>
                  <span style={{ color: T.inkFaint, fontWeight: 800 }}>›</span>
                </div>
                <div style={{ fontSize: 12.5, color: T.inkSoft, marginTop: 2 }}>{p.customer}</div>
                <div style={{ display: "flex", gap: 10, marginTop: 7, fontSize: 11.5, fontWeight: 700, flexWrap: "wrap" }}>
                  <span style={{ color: st.color }}>{daysLeftLabel(w)}</span>
                  <span style={{ color: T.inkFaint }}>Ends {fmtDay(w.end)}</span>
                  {p.siteAddress && <span style={{ color: T.inkFaint }}>📍 {p.siteAddress.split(",")[0]}</span>}
                </div>
              </button>
            );
          })}
        </>
      )}
    </div>
  );

  /* ════════ MORE ════════ */
  const ScreenMore = (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <div style={{ fontFamily: "'Outfit',sans-serif", fontSize: 22, fontWeight: 800, color: T.ink }}>More</div>
      <div style={{ ...card, padding: "14px 16px" }}>
        <div style={{ ...eyebrow, marginBottom: 10 }}>Display</div>
        <div style={{ display: "flex", gap: 8 }}>
          {Object.entries(THEMES).map(([k, th]) => (
            <button key={k} onClick={() => setThemeKey(k)} style={{ flex: 1, minHeight: 64, borderRadius: 12, border: themeKey === k ? `2.5px solid ${T.green}` : `1px solid ${T.line}`, background: th.bg, cursor: "pointer", fontFamily: "inherit", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 3 }}>
              <span style={{ fontSize: 17 }}>{k === "daylight" ? "☀️" : "🌙"}</span>
              <span style={{ fontSize: 12.5, fontWeight: 800, color: th.ink }}>{th.name}</span>
            </button>
          ))}
        </div>
        <div style={{ fontSize: 11.5, color: T.inkFaint, marginTop: 8 }}>Daylight is built for direct sun. Your choice is remembered on this phone.</div>
      </div>
      <button onClick={onOpenFullApp} style={{ ...card, padding: "16px", display: "flex", alignItems: "center", gap: 12, cursor: "pointer", fontFamily: "inherit", textAlign: "left", width: "100%" }}>
        <span style={{ fontSize: 19 }}>⚙️</span>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 14.5, fontWeight: 700, color: T.ink }}>Open full app</div>
          <div style={{ fontSize: 12, color: T.inkFaint }}>Board, timesheets, materials, everything else</div>
        </div>
        <span style={{ color: T.inkFaint }}>›</span>
      </button>
      <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 8, padding: "10px 0 4px" }}>
        <img src={themeKey === "office" ? "/fwt-logo-on-dark.png" : "/fwt-logo-on-light.png"} alt="FAR West Technologies" style={{ width: 170, height: "auto", display: "block" }} />
        <div style={{ fontSize: 11, color: T.inkFaint }}>FWT Workspaces · Field Mode</div>
      </div>
    </div>
  );

  const TABS = [
    { id: "today", icon: "🏠", label: "Today" },
    { id: "log", icon: "📝", label: "Log" },
    { id: "projects", icon: "🗂", label: "Projects" },
    { id: "more", icon: "•••", label: "More" },
  ];

  return (
    <div style={{ minHeight: "100vh", background: T.bg, fontFamily: "'DM Sans',sans-serif", display: "flex", flexDirection: "column" }}>
      <div style={{ position: "sticky", top: 0, zIndex: 20, background: T.navy, padding: "14px 16px 12px", display: "flex", alignItems: "center", gap: 10 }}>
        <img src="/fwt-mark-on-dark.png" alt="FWT" style={{ height: 32, width: "auto", display: "block", flexShrink: 0 }} />
        <div style={{ flex: 1 }}>
          <div style={{ fontFamily: "'Outfit',sans-serif", fontSize: 15, fontWeight: 800, color: "#fff", lineHeight: 1 }}>Field Mode</div>
          <div style={{ fontSize: 10.5, color: "#8FA3C2", marginTop: 2 }}>FWT Workspaces</div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 5, padding: "5px 9px", borderRadius: 20, background: online ? "#4BA53C22" : "#B4231822", border: `1px solid ${online ? "#4BA53C55" : "#F8717155"}` }} title={online ? "Connected" : "No connection — logs can't be submitted"}>
          <span style={{ width: 7, height: 7, borderRadius: "50%", background: online ? "#4BA53C" : "#F87171" }} />
          <span style={{ fontSize: 10, fontWeight: 800, color: online ? "#82CC4A" : "#F87171", letterSpacing: "0.04em" }}>{online ? "ONLINE" : "OFFLINE"}</span>
        </div>
        <button onClick={() => setThemeKey(themeKey === "daylight" ? "office" : "daylight")} style={{ width: 38, height: 38, borderRadius: 10, border: "1px solid #2A4470", background: "transparent", cursor: "pointer", fontSize: 15 }}>{themeKey === "daylight" ? "🌙" : "☀️"}</button>
      </div>
      {!online && (
        <div style={{ background: "#B42318", color: "#fff", padding: "8px 16px", fontSize: 12.5, fontWeight: 700, textAlign: "center" }}>
          No signal — your work is saved on this phone. Submit once you're back online.
        </div>
      )}

      <div style={{ flex: 1, padding: "16px 14px 100px", maxWidth: 520, width: "100%", margin: "0 auto", boxSizing: "border-box" }}>
        {tab === "today" && ScreenToday}
        {tab === "log" && ScreenLog}
        {tab === "projects" && ScreenProjects}
        {tab === "more" && ScreenMore}
      </div>

      <div style={{ position: "fixed", bottom: 0, left: 0, right: 0, background: T.card, borderTop: `1px solid ${T.line}`, display: "flex", paddingBottom: "max(8px, env(safe-area-inset-bottom))", zIndex: 30 }}>
        {TABS.map(t => (
          <button key={t.id} onClick={() => { if (t.id === "projects" && tab === "projects") setDetailId(null); goTab(t.id); if (t.id === "log" && !projectId && todaysProject) startLog(todaysProject.id); }} style={{ position: "relative", flex: 1, minHeight: 58, border: "none", background: "transparent", cursor: "pointer", fontFamily: "inherit", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 3 }}>
            <span style={{ position: "relative", fontSize: 19, filter: tab === t.id ? "none" : "grayscale(1) opacity(0.55)" }}>{t.icon}</span>
            {t.id === "today" && tab !== "today" && newTasks > 0 && <span style={{ position: "absolute", top: 5, left: "calc(50% + 6px)", minWidth: 18, height: 18, padding: "0 5px", borderRadius: 9, background: "#DC2626", color: "#fff", fontSize: 11, fontWeight: 800, display: "flex", alignItems: "center", justifyContent: "center", boxSizing: "border-box" }}>{newTasks}</span>}
            <span style={{ fontSize: 11, fontWeight: 800, color: tab === t.id ? T.green : T.inkFaint }}>{t.label}</span>
          </button>
        ))}
      </div>

      {toast && (
        <div style={{ position: "fixed", bottom: 84, left: "50%", transform: "translateX(-50%)", width: "calc(100% - 48px)", maxWidth: 440, background: T.navy, color: "#fff", borderRadius: 13, padding: "13px 16px", fontSize: 14, fontWeight: 700, zIndex: 60, boxShadow: "0 6px 24px rgba(0,0,0,0.30)", display: "flex", alignItems: "center", gap: 9, border: "1px solid #4BA53C55" }}>
          <span style={{ color: "#4BA53C", fontSize: 16 }}>●</span> {toast}
        </div>
      )}

      {crewSheet && (
        <>
          <div onClick={() => setCrewSheet(false)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", zIndex: 70 }} />
          <div style={{ position: "fixed", bottom: 0, left: "50%", transform: "translateX(-50%)", width: "100%", maxWidth: 520, background: T.card, borderRadius: "18px 18px 0 0", padding: "16px 16px max(20px, env(safe-area-inset-bottom))", zIndex: 71, maxHeight: "70vh", overflowY: "auto", boxSizing: "border-box" }}>
            <div style={{ width: 36, height: 4, borderRadius: 2, background: T.lineStrong, margin: "0 auto 14px" }} />
            <div style={{ fontSize: 16, fontWeight: 800, color: T.ink, marginBottom: 12, fontFamily: "'Outfit',sans-serif" }}>Add crew member</div>
            {rosterNames.filter(n => !crew.some(c => c.name === n)).map(n => (
              <button key={n} onClick={() => { setCrew([...crew, { id: genId(), name: n, allocations: [{ id: genId(), hours: 0, category: LABOR_PHASES[0]?.id || "" }] }]); setCrewSheet(false); }} style={{ display: "flex", alignItems: "center", gap: 12, width: "100%", minHeight: 54, padding: "0 14px", borderRadius: 12, border: `1px solid ${T.line}`, background: T.cardAlt, cursor: "pointer", fontFamily: "inherit", marginBottom: 7, textAlign: "left" }}>
                <div style={{ width: 36, height: 36, borderRadius: "50%", background: T.greenWash, color: T.green, display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 800, fontSize: 14 }}>{n[0]}</div>
                <span style={{ fontSize: 15.5, fontWeight: 700, color: T.ink }}>{n}</span>
              </button>
            ))}

            <div style={{ borderTop: `1px solid ${T.line}`, marginTop: 10, paddingTop: 14 }}>
              <div style={{ fontSize: 14, fontWeight: 800, color: HELP.ink, marginBottom: 3 }}>Helper from another crew</div>
              <div style={{ fontSize: 12, color: T.inkFaint, marginBottom: 10 }}>Hours count toward this job. They don't need the app.</div>
              {helperHistory.length > 0 && (
                <div style={{ display: "flex", gap: 7, flexWrap: "wrap", marginBottom: 10 }}>
                  {helperHistory.slice(0, 8).map(h => (
                    <button key={h.name} onClick={() => addHelper(h.name, h.guestFrom)} style={{ minHeight: 40, padding: "0 13px", borderRadius: 20, border: `1px solid ${HELP.line}`, background: HELP.wash, color: HELP.ink, fontSize: 13.5, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" }}>
                      {h.name}{h.guestFrom ? <span style={{ fontWeight: 500, opacity: 0.75 }}> · {h.guestFrom}</span> : null}
                    </button>
                  ))}
                </div>
              )}
              <input value={helperName} onChange={e => setHelperName(e.target.value)} placeholder="Helper's name" autoCapitalize="words"
                style={{ width: "100%", boxSizing: "border-box", minHeight: 48, padding: "0 14px", borderRadius: 11, border: `1px solid ${T.lineStrong}`, background: T.cardAlt, color: T.ink, fontSize: 16, fontFamily: "inherit", marginBottom: 8, outline: "none" }} />
              <input value={helperFrom} onChange={e => setHelperFrom(e.target.value)} placeholder="Whose crew? (optional)" list="fm-foremen" autoCapitalize="words"
                style={{ width: "100%", boxSizing: "border-box", minHeight: 48, padding: "0 14px", borderRadius: 11, border: `1px solid ${T.lineStrong}`, background: T.cardAlt, color: T.ink, fontSize: 16, fontFamily: "inherit", marginBottom: 10, outline: "none" }} />
              <datalist id="fm-foremen">{rosterNames.map(n => <option key={n} value={n} />)}</datalist>
              <button disabled={!helperName.trim()} onClick={() => addHelper(helperName, helperFrom)}
                style={{ width: "100%", minHeight: 50, borderRadius: 12, border: "none", background: helperName.trim() ? T.green : T.chip, color: helperName.trim() ? "#fff" : T.inkFaint, fontSize: 15, fontWeight: 800, cursor: helperName.trim() ? "pointer" : "default", fontFamily: "inherit" }}>
                Add helper
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
