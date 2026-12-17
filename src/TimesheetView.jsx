import { useState, useEffect } from "react";
import { Plus, X, Clock, Users, Send, ChevronDown, ChevronUp, Download } from "lucide-react";
import JSZip from "jszip";
import { LABOR_PHASES } from "./App.jsx";
import { openOutlookCompose } from "./emailHelper.js";
import { planWeekFill, logLinesForWeek, dayCompare, weekStart as monOf, weekEnding, OT_THRESHOLD } from "./timesheetFill.js";


const DEPARTMENTS = ["Brandon", "Justin", "Service", "Steve", "Tim", "Todd", "Overhead", "Tech Staffing"];

const FB_URL = "https://fwt-lv-tracker-default-rtdb.firebaseio.com";

async function getAdminEmails() {
  try {
    const { getAuth } = await import("firebase/auth");
    const token = await getAuth().currentUser?.getIdToken();
    const r = await fetch(`${FB_URL}/users.json${token ? `?auth=${token}` : ""}`);
    const users = await r.json();
    if (!users) return [];
    return Object.values(users).filter(u => u.role === "admin" && u.status === "approved" && u.email).map(u => u.email);
  } catch (e) { console.error("Failed to fetch admin emails:", e); return []; }
}

// ── Timesheet template fill ─────────────────────────────────────────────
// Loads the embedded GENERAL_TimeSheet_7.1.26 (R1) template, fills in the
// employee's hours for the chosen pay week, and triggers a download.
//
// Template layout (rows are 1-indexed):
//   B3: employee name, G4: week-ending date (Saturday)
//   Day cols: E=Sun, F=Mon, G=Tue, H=Wed, I=Thu, J=Fri, K=Sat
//   Sub-table cols: A=Job Name, B=Job #, C=Department, D=Notes
//   Hour-type sections (rows are job entries within each section):
//     REGULAR    rows 9–15  (Q = row sum)
//     NIGHT      rows 17–20 (P = row sum) — not currently tracked, left empty
//     OT         rows 22–25 (O = row sum)
//     PW         rows 27–31 (N = row sum)
//     PW_OT      rows 33–36 (M = row sum)
//     MISC       rows 38–40 (L = row sum)
//   Section header rows 16, 21, 26, 32, 37 (labels) — never written.
//   Totals row 41 (formulas) — never written.

const SECTION_RANGES = {
  REG:   { start: 9,  end: 15 },
  OT:    { start: 22, end: 25 },
  PW:    { start: 27, end: 31 },
  PW_OT: { start: 33, end: 36 },
  MISC:  { start: 38, end: 40 },
};
const HEADER_ROWS = new Set([16, 21, 26, 32, 37]);
const FIRST_DATA_ROW = 9, LAST_DATA_ROW = 40;

// Categorize an entry into a template section
function categorizeEntry(e) {
  const dept = (e.department || "").toUpperCase();
  const name = (e.jobName || "").toUpperCase();
  if (dept === "OVERHEAD" || /\b(PTO|HOLIDAY|OFFICE|VACATION|SICK)\b/.test(name) || /\b(PTO|HOLIDAY|VACATION|SICK)\b/.test(dept)) {
    return "MISC";
  }
  if (e.prevailingWage) return e.hoursType === "overtime" ? "PW_OT" : "PW";
  return e.hoursType === "overtime" ? "OT" : "REG";
}

// Excel serial date: days since 1900-01-01 (with the historical 1900 leap year bug,
// which Excel keeps for compatibility — so 1900-03-01 = serial 61, etc.)
// JS Date can compute this directly: (date - 1899-12-30) / 86400000
function excelSerialDate(yyyymmdd) {
  const d = new Date(yyyymmdd + "T00:00:00");
  const epoch = new Date(Date.UTC(1899, 11, 30));
  const local = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  return Math.round((local - epoch) / 86400000);
}

// XML cell builders
function escXml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}
function buildCellXml(coord, value, styleIdx, kind) {
  // kind: "number" | "string" | "date"
  const sAttr = styleIdx ? ` s="${styleIdx}"` : "";
  if (value === null || value === undefined || value === "") return `<c r="${coord}"${sAttr}/>`;
  if (kind === "number" && typeof value === "number") {
    const rounded = Math.round(value * 10000) / 10000;
    return `<c r="${coord}"${sAttr}><v>${rounded}</v></c>`;
  }
  if (kind === "date" && typeof value === "number") {
    return `<c r="${coord}"${sAttr}><v>${value}</v></c>`;
  }
  return `<c r="${coord}"${sAttr} t="inlineStr"><is><t xml:space="preserve">${escXml(value)}</t></is></c>`;
}
function replaceCellInXml(xml, coord, value, kind) {
  const re = new RegExp(`<c r="${coord}"[^>]*?(?:/>|>[\\s\\S]*?</c>)`);
  const m = re.exec(xml);
  if (m) {
    const styleMatch = /\s+s="(\d+)"/.exec(m[0]);
    const styleIdx = styleMatch ? styleMatch[1] : null;
    return xml.replace(re, buildCellXml(coord, value, styleIdx, kind));
  }
  // Insert into the relevant <row> if cell didn't exist
  const rowNum = coord.match(/\d+$/)[0];
  const rowRe = new RegExp(`(<row r="${rowNum}"[^>]*>)([\\s\\S]*?)(</row>)`);
  const rm = rowRe.exec(xml);
  if (rm) return xml.replace(rowRe, rm[1] + rm[2] + buildCellXml(coord, value, null, kind) + rm[3]);
  return xml;
}

function b64ToArrayBuffer(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

// Build a YYYY-MM-DD → column letter map (Sun=E .. Sat=K) for the pay week
// ending on `saturdayIso`. Dates are built in local time so the map can't
// drift a day in any time zone.
function buildDayColumnMap(saturdayIso) {
  const cols = ["E", "F", "G", "H", "I", "J", "K"];
  const map = {};
  for (let i = 0; i < 7; i++) {
    const d = new Date(saturdayIso + "T12:00:00");
    d.setDate(d.getDate() - (6 - i));
    map[localDay(d)] = cols[i];
  }
  return map;
}

async function fillTimesheetTemplate({ employeeName, weekStartIso, entries }) {
  const saturday = weekEnding(weekStartIso);
  const dayCol = buildDayColumnMap(saturday);

  // Group entries by (section, jobName, jobNumber, department) and accumulate hours per day
  const groups = new Map(); // key → { section, jobName, jobNumber, department, notes:Set, days:{col:hours} }
  const overflow = []; // entries that fell outside the week
  for (const e of entries) {
    const col = dayCol[e.date];
    if (!col) { overflow.push(e); continue; }
    const sect = categorizeEntry(e);
    const key = `${sect}|${e.jobName || ""}|${e.jobNumber || ""}|${e.department || ""}`;
    let g = groups.get(key);
    if (!g) {
      g = { section: sect, jobName: e.jobName || "", jobNumber: e.jobNumber || "", department: e.department || "", notes: new Set(), days: {} };
      groups.set(key, g);
    }
    if (e.notes) g.notes.add(e.notes);
    g.days[col] = (g.days[col] || 0) + (parseFloat(e.hours) || 0);
  }

  // Bucket groups by section
  const buckets = { REG: [], OT: [], PW: [], PW_OT: [], MISC: [] };
  for (const g of groups.values()) buckets[g.section].push(g);

  // Check for overflow vs. row capacity
  const overruns = [];
  for (const [sect, range] of Object.entries(SECTION_RANGES)) {
    const cap = range.end - range.start + 1;
    if (buckets[sect].length > cap) overruns.push(`${sect}: ${buckets[sect].length} jobs but template has ${cap} rows`);
  }
  if (overruns.length > 0) {
    const proceed = confirm("⚠ Timesheet overflow:\n\n" + overruns.join("\n") + "\n\nExtra rows will be omitted from the template. Proceed?");
    if (!proceed) return null;
  }

  // Load template
  const { TIMESHEET_TEMPLATE_B64 } = await import("./timesheetTemplate.js");
  const zip = await JSZip.loadAsync(b64ToArrayBuffer(TIMESHEET_TEMPLATE_B64));
  const sheetPath = "xl/worksheets/sheet1.xml";
  let xml = await zip.file(sheetPath).async("string");

  // Header
  xml = replaceCellInXml(xml, "B3", employeeName || "", "string");
  xml = replaceCellInXml(xml, "G4", excelSerialDate(saturday), "date");

  // Clear all data rows first — empty A-D and E-K. Header rows and the
  // totals row are left alone.
  for (let r = FIRST_DATA_ROW; r <= LAST_DATA_ROW; r++) {
    if (HEADER_ROWS.has(r)) continue;
    ["A", "B", "C", "D"].forEach(c => { xml = replaceCellInXml(xml, `${c}${r}`, "", "string"); });
    ["E", "F", "G", "H", "I", "J", "K"].forEach(c => { xml = replaceCellInXml(xml, `${c}${r}`, "", "string"); });
  }

  // Fill each section
  for (const [sect, range] of Object.entries(SECTION_RANGES)) {
    const rows = buckets[sect].slice(0, range.end - range.start + 1);
    rows.forEach((g, i) => {
      const r = range.start + i;
      xml = replaceCellInXml(xml, `A${r}`, g.jobName, "string");
      xml = replaceCellInXml(xml, `B${r}`, g.jobNumber, "string");
      xml = replaceCellInXml(xml, `C${r}`, g.department, "string");
      const notesStr = [...g.notes].join("; ");
      xml = replaceCellInXml(xml, `D${r}`, notesStr, "string");
      for (const [col, hrs] of Object.entries(g.days)) {
        if (hrs > 0) xml = replaceCellInXml(xml, `${col}${r}`, hrs, "number");
      }
    });
  }

  // Ensure Excel recalculates on open
  let wbXml = await zip.file("xl/workbook.xml").async("string");
  if (!/fullCalcOnLoad/.test(wbXml)) {
    if (/<calcPr\b[^/>]*\/>/.test(wbXml)) {
      wbXml = wbXml.replace(/<calcPr\b([^/>]*)\/>/, '<calcPr$1 fullCalcOnLoad="1"/>');
    } else if (/<calcPr\b[^>]*>/.test(wbXml)) {
      wbXml = wbXml.replace(/<calcPr\b([^>]*)>/, '<calcPr$1 fullCalcOnLoad="1">');
    } else {
      wbXml = wbXml.replace(/<\/workbook>/, '<calcPr fullCalcOnLoad="1"/></workbook>');
    }
    zip.file("xl/workbook.xml", wbXml);
  }

  zip.file(sheetPath, xml);

  const blob = await zip.generateAsync({
    type: "blob",
    compression: "DEFLATE",
    mimeType: "application/vnd.ms-excel.sheet.macroEnabled.12",
  });
  return blob;
}

// Trigger a browser download of the filled timesheet
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function useIsMobile() {
  const [isMobile, setIsMobile] = useState(() => window.innerWidth < 768);
  useEffect(() => {
    const handler = () => setIsMobile(window.innerWidth < 768);
    window.addEventListener("resize", handler);
    return () => window.removeEventListener("resize", handler);
  }, []);
  return isMobile;
}

export default function TimesheetView({ timesheets, projects, myName, myEmail, predefinedEmail, isAdmin, allMemberPrivate, teamRoster, onAdd, onRemove, writeIns, onReplaceAll, genId }) {
  const isMobile = useIsMobile();

  const [jobName, setJobName] = useState("");
  const [jobNumber, setJobNumber] = useState("");
  const [department, setDepartment] = useState("Low Voltage");
  const [date, setDate] = useState(localDay(new Date()));
  const [hours, setHours] = useState("");
  const [category, setCategory] = useState(LABOR_PHASES[0]?.id || "");
  const [hoursType, setHoursType] = useState("regular");
  const [prevailingWage, setPrevailingWage] = useState(false);
  const [notes, setNotes] = useState("");
  const [filterWeek, setFilterWeek] = useState("all");
  const [viewMode, setViewMode] = useState("mine");
  const [showAdminMember, setShowAdminMember] = useState(null);
  const [showForm, setShowForm] = useState(!isMobile);

  async function downloadFilledTimesheet() {
    if (filterWeek === "all" || filtered.length === 0) return null;
    try {
      const blob = await fillTimesheetTemplate({
        employeeName: myName,
        weekStartIso: filterWeek,
        entries: filtered,
      });
      if (!blob) return null;
      const safeName = (myName || "Employee").replace(/[^a-zA-Z0-9]+/g, "_");
      const sat = weekEnding(filterWeek);
      const filename = `FWT_Timesheet_${safeName}_WE_${sat}.xlsm`;
      downloadBlob(blob, filename);
      return filename;
    } catch (err) {
      console.error("Timesheet template fill failed:", err);
      alert("Could not generate timesheet file: " + err.message);
      return null;
    }
  }

  async function emailTimesheet() {
    if (filterWeek === "all" || filtered.length === 0) return;

    // 1. Generate and download the filled timesheet file
    const filename = await downloadFilledTimesheet();
    if (!filename) return; // user cancelled or fill failed

    // 2. Build the email body
    const adminEmails = await getAdminEmails();
    const recipients = [...new Set([...adminEmails, ...(predefinedEmail ? [predefinedEmail] : [])])].filter(Boolean);
    const getCatName = id => (LABOR_PHASES.find(l => l.id === id)?.name) || id || "—";
    const body = [
      `Timesheet submitted by ${myName}`,
      `Week ending ${weekEnding(filterWeek)}`,
      `Total: ${(totalReg + totalOT).toFixed(1)}h (Regular ${totalReg.toFixed(1)}h / OT ${totalOT.toFixed(1)}h)`,
      "",
      `📎 Filled timesheet file (${filename}) was downloaded — please attach it to this email before sending.`,
      "",
      "Entries:",
      ...filtered.map(e =>
        `${e.date}  |  ${e.jobName || "—"}  |  ${e.hours}h${e.hoursType === "overtime" ? " (OT)" : ""}  |  ${getCatName(e.category)}${e.prevailingWage ? "  |  PW" : ""}${e.notes ? "  |  " + e.notes : ""}`
      ),
      "",
      "— Sent from FWT Workspaces",
    ].join("\n");

    // 3. Open Outlook web compose. The user will need to drag-drop the
    // downloaded .xlsm file into the draft, since browsers can't pre-attach
    // files via URL parameters.
    openOutlookCompose({
      to: recipients.join(","),
      cc: myEmail || "",
      subject: `FWT Timesheet — ${myName} — Week ending ${weekEnding(filterWeek)}`,
      body,
    });
  }

  const iS = {
    width: "100%",
    padding: isMobile ? "12px 14px" : "8px 12px",
    borderRadius: 8,
    border: "1px solid #1A3050",
    background: "#0F2444",
    color: "#e2e8f0",
    fontSize: isMobile ? 15 : 13,
    fontFamily: "'DM Sans',sans-serif",
    outline: "none",
    minHeight: isMobile ? 48 : "auto",
  };
  const lS = { fontSize: 11, fontWeight: 600, color: "#64748b", marginBottom: 4, display: "block", textTransform: "uppercase", letterSpacing: "0.05em" };

  // Pay week (Sunday–Saturday), keyed by its Sunday
  const gWK = monOf;

  function handleAdd() {
    if (!hours || !date) return;
    const pj = projects.find(p => p.name === jobName || p.id === jobName);
    onAdd({ jobName: jobName || (pj?.name || ""), jobNumber, department, date, hours: parseFloat(hours), category, hoursType, prevailingWage, notes: notes.trim(), projectId: pj?.id || "" });
    setHours(""); setNotes(""); setJobNumber(""); setPrevailingWage(false);
    if (isMobile) setShowForm(false);
  }

  const filtered = timesheets.filter(e => filterWeek === "all" || gWK(e.date) === filterWeek).sort((a, b) => b.date.localeCompare(a.date));
  const weeks = [...new Set(timesheets.map(e => gWK(e.date)))].sort().reverse();
  const totalReg = filtered.filter(e => e.hoursType !== "overtime").reduce((s, e) => s + (parseFloat(e.hours) || 0), 0);
  const totalOT = filtered.filter(e => e.hoursType === "overtime").reduce((s, e) => s + (parseFloat(e.hours) || 0), 0);

  const allTimesheets = [];
  if (isAdmin && allMemberPrivate && viewMode === "team") {
    Object.entries(allMemberPrivate).forEach(([key, mp]) => {
      // Keys are uids after migration; each entry carries its own member name.
      (mp.timesheets || []).forEach(t => allTimesheets.push({ ...t, member: t.member || key }));
    });
    allTimesheets.sort((a, b) => b.date.localeCompare(a.date));
  }
  const teamFiltered = allTimesheets.filter(e => {
    if (showAdminMember && e.member !== showAdminMember) return false;
    if (filterWeek !== "all" && gWK(e.date) !== filterWeek) return false;
    return true;
  });
  const teamWeeks = [...new Set(allTimesheets.map(e => gWK(e.date)))].sort().reverse();

  const getCategoryName = id => (LABOR_PHASES.find(l => l.id === id)?.name) || id || "—";

  // Mobile entry form
  const MobileEntryForm = (
    <div style={{ background: "#0F2444", borderRadius: 12, border: "1px solid #1A3050", marginBottom: 16, overflow: "hidden" }}>
      <button
        onClick={() => setShowForm(!showForm)}
        style={{ width: "100%", display: "flex", alignItems: "center", justifyContent: "space-between", padding: "16px", background: "none", border: "none", cursor: "pointer", fontFamily: "inherit" }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <div style={{ width: 32, height: 32, borderRadius: 8, background: "#69BE2822", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <Plus size={18} style={{ color: "#69BE28" }} />
          </div>
          <span style={{ fontSize: 15, fontWeight: 600, color: "#fff" }}>Log Time Entry</span>
        </div>
        {showForm ? <ChevronUp size={18} style={{ color: "#64748b" }} /> : <ChevronDown size={18} style={{ color: "#64748b" }} />}
      </button>

      {showForm && (
        <div style={{ padding: "0 16px 16px" }}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 12 }}>
            <div><label style={lS}>Date *</label><input type="date" style={iS} value={date} onChange={e => setDate(e.target.value)} /></div>
            <div><label style={lS}>Hours *</label><input type="number" step="0.25" min="0" max="24" style={iS} value={hours} onChange={e => setHours(e.target.value)} placeholder="0.0" /></div>
          </div>
          <div style={{ marginBottom: 12 }}>
            <label style={lS}>Hours Type</label>
            <div style={{ display: "flex", gap: 8 }}>
              {["regular", "overtime"].map(t => (
                <button key={t} onClick={() => setHoursType(t)} style={{ flex: 1, padding: "12px 8px", borderRadius: 10, border: hoursType === t ? `2px solid ${t === "overtime" ? "#f59e0b" : "#10b981"}` : "1px solid #1A3050", background: hoursType === t ? (t === "overtime" ? "#f59e0b22" : "#10b98122") : "transparent", color: hoursType === t ? (t === "overtime" ? "#f59e0b" : "#10b981") : "#64748b", fontSize: 14, fontWeight: 600, cursor: "pointer", fontFamily: "inherit", textTransform: "capitalize" }}>{t}</button>
              ))}
            </div>
          </div>
          <div style={{ marginBottom: 12 }}>
            <label style={lS}>Prevailing Wage</label>
            <button onClick={() => setPrevailingWage(!prevailingWage)} style={{ width: "100%", padding: "12px 14px", borderRadius: 10, border: prevailingWage ? "2px solid #8b5cf6" : "1px solid #1A3050", background: prevailingWage ? "#8b5cf622" : "transparent", color: prevailingWage ? "#8b5cf6" : "#64748b", fontSize: 14, fontWeight: 600, cursor: "pointer", fontFamily: "inherit" }}>{prevailingWage ? "✓ Prevailing Wage" : "Not Prevailing Wage"}</button>
          </div>
          <div style={{ marginBottom: 12 }}>
            <label style={lS}>Job Name</label>
            <select style={iS} value={jobName} onChange={e => setJobName(e.target.value)}>
              <option value="">Select project...</option>
              {projects.map(p => <option key={p.id} value={p.name}>{p.name}</option>)}
            </select>
          </div>
          <div style={{ marginBottom: 12 }}>
            <label style={lS}>Labor Category</label>
            <select style={iS} value={category} onChange={e => setCategory(e.target.value)}>
              {LABOR_PHASES.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div style={{ marginBottom: 16 }}>
            <label style={lS}>Notes</label>
            <input style={iS} value={notes} onChange={e => setNotes(e.target.value)} placeholder="What was done?" />
          </div>
          <button
            onClick={handleAdd}
            disabled={!hours || !date}
            style={{ width: "100%", padding: "14px", borderRadius: 10, border: "none", background: "#69BE28", color: "#fff", fontSize: 15, fontWeight: 700, cursor: hours && date ? "pointer" : "default", fontFamily: "inherit", opacity: hours && date ? 1 : 0.4 }}
          >
            Log Hours
          </button>
        </div>
      )}
    </div>
  );

  // Desktop entry form
  const DesktopEntryForm = (
    <div style={{ background: "#0F2444", borderRadius: 12, border: "1px solid #1A3050", padding: 20, marginBottom: 24 }}>
      <div style={{ fontSize: 13, fontWeight: 700, color: "#fff", marginBottom: 14, display: "flex", alignItems: "center", gap: 6 }}><Clock size={15} style={{ color: "#69BE28" }} /> Log Time Entry</div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12 }}>
        <div><label style={lS}>Job Name</label><select style={iS} value={jobName} onChange={e => setJobName(e.target.value)}><option value="">Select or type...</option>{projects.map(p => <option key={p.id} value={p.name}>{p.name}</option>)}</select></div>
        <div><label style={lS}>Job Number</label><input style={iS} value={jobNumber} onChange={e => setJobNumber(e.target.value)} placeholder="e.g., FWT-2024-042" /></div>
        <div><label style={lS}>Department</label><select style={iS} value={department} onChange={e => setDepartment(e.target.value)}>{DEPARTMENTS.map(d => <option key={d}>{d}</option>)}</select></div>
        <div><label style={lS}>Date *</label><input type="date" style={iS} value={date} onChange={e => setDate(e.target.value)} /></div>
        <div><label style={lS}>Hours *</label><input type="number" step="0.25" min="0" max="24" style={iS} value={hours} onChange={e => setHours(e.target.value)} /></div>
        <div><label style={lS}>Labor Category</label><select style={iS} value={category} onChange={e => setCategory(e.target.value)}>{LABOR_PHASES.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
        <div><label style={lS}>Hours Type</label>
          <div style={{ display: "flex", gap: 4 }}>
            {["regular", "overtime"].map(t => (
              <button key={t} onClick={() => setHoursType(t)} style={{ flex: 1, padding: "8px", borderRadius: 8, border: hoursType === t ? "2px solid " + (t === "overtime" ? "#f59e0b" : "#10b981") : "1px solid #1A3050", background: hoursType === t ? (t === "overtime" ? "#f59e0b22" : "#10b98122") : "transparent", color: hoursType === t ? (t === "overtime" ? "#f59e0b" : "#10b981") : "#64748b", fontSize: 12, fontWeight: 600, cursor: "pointer", fontFamily: "inherit", textTransform: "capitalize" }}>{t}</button>
            ))}
          </div>
        </div>
        <div><label style={lS}>Prevailing Wage</label>
          <button onClick={() => setPrevailingWage(!prevailingWage)} style={{ width: "100%", padding: "8px", borderRadius: 8, border: prevailingWage ? "2px solid #8b5cf6" : "1px solid #1A3050", background: prevailingWage ? "#8b5cf622" : "transparent", color: prevailingWage ? "#8b5cf6" : "#64748b", fontSize: 12, fontWeight: 600, cursor: "pointer", fontFamily: "inherit" }}>{prevailingWage ? "✓ PW" : "Not PW"}</button>
        </div>
        <div style={{ gridColumn: "span 3" }}><label style={lS}>Notes</label><input style={iS} value={notes} onChange={e => setNotes(e.target.value)} placeholder="What was done?" /></div>
      </div>
      <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 14 }}>
        <button onClick={handleAdd} style={{ display: "flex", alignItems: "center", gap: 6, padding: "9px 20px", borderRadius: 8, border: "none", background: "#69BE28", color: "#fff", fontSize: 13, fontWeight: 600, cursor: "pointer", fontFamily: "inherit", opacity: hours && date ? 1 : 0.4 }}><Plus size={14} /> Log Hours</button>
      </div>
    </div>
  );

  return (
    <div style={{ maxWidth: 900, margin: "0 auto", padding: isMobile ? "16px 12px 100px" : "24px" }}>

      {viewMode === "mine" && onReplaceAll && (
        <FillFromLogs timesheets={timesheets} projects={projects} writeIns={writeIns || []} myName={myName} isMobile={isMobile}
          genId={genId} onSave={list => { onReplaceAll(list); }} onShowWeek={w => setFilterWeek(w)} />
      )}

      {isAdmin && (
        <div style={{ display: "flex", gap: 4, marginBottom: 16 }}>
          {[{ id: "mine", label: "My Timesheets" }, { id: "team", label: "Team" }].map(v => (
            <button key={v.id} onClick={() => setViewMode(v.id)} style={{ padding: isMobile ? "10px 16px" : "8px 18px", borderRadius: 8, border: "1px solid #1A3050", fontSize: 13, fontWeight: 600, cursor: "pointer", fontFamily: "inherit", background: viewMode === v.id ? "#69BE28" : "transparent", color: viewMode === v.id ? "#fff" : "#94a3b8" }}>{v.label}</button>
          ))}
        </div>
      )}

      {viewMode === "mine" && (
        <>
          {isMobile ? MobileEntryForm : DesktopEntryForm}

          <div style={{ background: "#0F2444", borderRadius: 10, border: "1px solid #1A3050", padding: isMobile ? "14px 16px" : "12px 16px", marginBottom: 14, display: "flex", alignItems: "center", gap: isMobile ? 12 : 16, flexWrap: "wrap" }}>
            <select
              style={{ ...iS, width: "auto", flex: isMobile ? "1 1 auto" : "none", minWidth: 0, padding: isMobile ? "10px 12px" : "6px 10px" }}
              value={filterWeek}
              onChange={e => setFilterWeek(e.target.value)}
            >
              <option value="all">All Weeks</option>
              {weeks.map(w => <option key={w} value={w}>Week ending {weekEnding(w)}</option>)}
            </select>
            <div style={{ display: "flex", gap: isMobile ? 12 : 16, marginLeft: "auto", alignItems: "center" }}>
              <div style={{ textAlign: "center" }}>
                <div style={{ fontSize: 10, color: "#64748b", textTransform: "uppercase", fontWeight: 600 }}>Regular</div>
                <div style={{ fontSize: isMobile ? 16 : 14, fontWeight: 700, color: "#10b981" }}>{totalReg.toFixed(1)}h</div>
              </div>
              <div style={{ textAlign: "center" }}>
                <div style={{ fontSize: 10, color: "#64748b", textTransform: "uppercase", fontWeight: 600 }}>Overtime</div>
                <div style={{ fontSize: isMobile ? 16 : 14, fontWeight: 700, color: "#f59e0b" }}>{totalOT.toFixed(1)}h</div>
              </div>
              <div style={{ textAlign: "center" }}>
                <div style={{ fontSize: 10, color: "#64748b", textTransform: "uppercase", fontWeight: 600 }}>Total</div>
                <div style={{ fontSize: isMobile ? 18 : 16, fontWeight: 800, color: "#fff", fontFamily: "'Outfit',sans-serif" }}>{(totalReg + totalOT).toFixed(1)}h</div>
              </div>
            </div>
          </div>

          {filterWeek !== "all" && filtered.length > 0 && (
            <div style={{ display: "flex", flexDirection: isMobile ? "column" : "row", alignItems: isMobile ? "stretch" : "center", gap: 8, marginBottom: 14 }}>
              <button onClick={downloadFilledTimesheet} style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 6, padding: isMobile ? "12px 20px" : "8px 16px", borderRadius: 8, border: "1px solid #69BE28", background: "#69BE2822", color: "#82CC4A", fontSize: 14, fontWeight: 600, cursor: "pointer", fontFamily: "inherit", minHeight: isMobile ? 44 : "auto" }}>
                <Download size={15} /> Download Timesheet
              </button>
              <button onClick={emailTimesheet} style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 6, padding: isMobile ? "12px 20px" : "8px 16px", borderRadius: 8, border: "none", background: "#10b981", color: "#fff", fontSize: 14, fontWeight: 600, cursor: "pointer", fontFamily: "inherit", minHeight: isMobile ? 44 : "auto" }}>
                <Send size={15} /> Email Timesheet
              </button>
              <span style={{ fontSize: 11, color: "#94a3b8", fontStyle: "italic" }}>
                {isMobile ? "Email opens Outlook web — attach the downloaded file" : "Download fills the FWT template; Email also opens Outlook with body pre-filled"}
              </span>
            </div>
          )}

          {filtered.length === 0 && (
            <div style={{ textAlign: "center", padding: 48, color: "#334155", fontSize: 14 }}>
              <div style={{ fontSize: 32, marginBottom: 12 }}>⏱️</div>
              No time entries yet.
            </div>
          )}

          {filtered.map(entry => (
            <div key={entry.id} style={{ display: "flex", alignItems: "center", gap: 12, padding: isMobile ? "14px 16px" : "12px 16px", background: "#0F2444", borderRadius: 12, border: "1px solid #1A3050", marginBottom: 8 }}>
              <div style={{ width: isMobile ? 52 : 44, height: isMobile ? 52 : 44, borderRadius: 10, background: entry.hoursType === "overtime" ? "#f59e0b22" : "#69BE2822", display: "flex", alignItems: "center", justifyContent: "center", flexDirection: "column", flexShrink: 0 }}>
                <span style={{ fontSize: isMobile ? 16 : 14, fontWeight: 700, color: entry.hoursType === "overtime" ? "#f59e0b" : "#82CC4A", fontFamily: "'Outfit',sans-serif" }}>{entry.hours}h</span>
                {entry.hoursType === "overtime" && <span style={{ fontSize: 8, color: "#f59e0b", fontWeight: 700, lineHeight: 1 }}>OT</span>}
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: isMobile ? 14 : 13, fontWeight: 600, color: "#fff", marginBottom: 4, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {entry.jobName || "—"}{entry.jobNumber ? ` · #${entry.jobNumber}` : ""}
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "#64748b", flexWrap: "wrap" }}>
                  <span style={{ fontWeight: 600, color: "#94a3b8" }}>{entry.date}</span>
                  <span style={{ padding: "1px 6px", borderRadius: 4, background: "#0A192F", color: "#94a3b8", fontSize: 11 }}>{getCategoryName(entry.category)}</span>
                  {!isMobile && entry.department && <span style={{ padding: "1px 6px", borderRadius: 4, background: "#0A192F", color: "#64748b", fontSize: 11 }}>{entry.department}</span>}
                  {entry.prevailingWage && <span style={{ padding: "1px 6px", borderRadius: 4, background: "#8b5cf622", color: "#8b5cf6", fontSize: 11, fontWeight: 600 }}>PW</span>}
                  {entry.notes && <span style={{ color: "#475569", fontSize: 12 }}>— {entry.notes}</span>}
                </div>
              </div>
              <button
                onClick={() => onRemove(entry.id)}
                style={{ background: "none", border: "none", color: "#334155", cursor: "pointer", flexShrink: 0, padding: 8, minWidth: isMobile ? 44 : "auto", minHeight: isMobile ? 44 : "auto", display: "flex", alignItems: "center", justifyContent: "center" }}
              >
                <X size={16} />
              </button>
            </div>
          ))}
        </>
      )}

      {viewMode === "team" && isAdmin && (
        <>
          <div style={{ display: "flex", gap: 8, marginBottom: 16, flexWrap: "wrap" }}>
            <select style={{ ...iS, flex: 1, minWidth: 140 }} value={showAdminMember || ""} onChange={e => setShowAdminMember(e.target.value || null)}>
              <option value="">All Members</option>
              {teamRoster.map(t => <option key={t.id} value={t.name}>{t.name}</option>)}
            </select>
            <select style={{ ...iS, flex: 1, minWidth: 140 }} value={filterWeek} onChange={e => setFilterWeek(e.target.value)}>
              <option value="all">All Weeks</option>
              {teamWeeks.map(w => <option key={w} value={w}>Week ending {weekEnding(w)}</option>)}
            </select>
            <div style={{ padding: "10px 16px", background: "#0F2444", borderRadius: 8, border: "1px solid #1A3050", display: "flex", alignItems: "center" }}>
              <span style={{ fontSize: 15, fontWeight: 700, color: "#fff", fontFamily: "'Outfit',sans-serif" }}>
                {teamFiltered.reduce((s, e) => s + (parseFloat(e.hours) || 0), 0).toFixed(1)}h
              </span>
            </div>
          </div>

          {teamFiltered.length === 0 && (
            <div style={{ textAlign: "center", padding: 48, color: "#334155", fontSize: 14 }}>No team entries found.</div>
          )}

          {teamFiltered.map(entry => (
            <div key={entry.id + entry.member} style={{ display: "flex", alignItems: "center", gap: 12, padding: isMobile ? "14px 16px" : "12px 16px", background: "#0F2444", borderRadius: 12, border: "1px solid #1A3050", marginBottom: 8 }}>
              <div style={{ width: isMobile ? 52 : 44, height: isMobile ? 52 : 44, borderRadius: 10, background: entry.hoursType === "overtime" ? "#f59e0b22" : "#69BE2822", display: "flex", alignItems: "center", justifyContent: "center", flexDirection: "column", flexShrink: 0 }}>
                <span style={{ fontSize: isMobile ? 16 : 14, fontWeight: 700, color: entry.hoursType === "overtime" ? "#f59e0b" : "#82CC4A", fontFamily: "'Outfit',sans-serif" }}>{entry.hours}h</span>
                {entry.hoursType === "overtime" && <span style={{ fontSize: 8, color: "#f59e0b", fontWeight: 700, lineHeight: 1 }}>OT</span>}
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: isMobile ? 14 : 13, fontWeight: 600, color: "#fff", marginBottom: 4 }}>
                  <span style={{ color: "#82CC4A" }}>{entry.member}</span> · {entry.jobName || "—"}
                  {entry.jobNumber ? ` · #${entry.jobNumber}` : ""}
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12, color: "#64748b", flexWrap: "wrap" }}>
                  <span style={{ fontWeight: 600, color: "#94a3b8" }}>{entry.date}</span>
                  <span style={{ padding: "1px 6px", borderRadius: 4, background: "#0A192F", color: "#94a3b8", fontSize: 11 }}>{getCategoryName(entry.category)}</span>
                  {entry.notes && <span style={{ color: "#475569" }}>— {entry.notes}</span>}
                </div>
              </div>
            </div>
          ))}
        </>
      )}
    </div>
  );
}


/* ── Fill a week from my daily logs ─────────────────────────────
   The hours foremen already logged for me, by day, job and phase, become
   timesheet lines. Overtime after 40 WORKED hours in the pay week
   (Sunday–Saturday; holiday/PTO don't count toward 40). Prevailing wage
   comes from the job (PIF).
   "Fill & download timesheet" does it all in one tap: adds the logged hours,
   then downloads the filled FWT 7.1.26 template for that week. */
function FillFromLogs({ timesheets, projects, writeIns, myName, isMobile, genId, onSave, onShowWeek }) {
  const todayIso = localDay(new Date());
  const thisMon = monOf(todayIso);
  const weeks = [0, 1, 2, 3].map(n => { const d = new Date(thisMon + "T12:00:00"); d.setDate(d.getDate() - 7 * n); return localDay(d); });
  // Timesheets are due Monday before 6am, so on Sunday/Monday default to
  // the week that just ended Saturday.
  const dow = new Date(todayIso + "T12:00:00").getDay();
  const [week, setWeek] = useState(dow <= 1 ? weeks[1] : thisMon);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState("");
  const lines = logLinesForWeek(myName, projects, writeIns, week);
  const plan = planWeekFill({ timesheets, name: myName, projects, writeIns, startIso: week, genId: genId || (() => Math.random().toString(36).slice(2)), nowIso: new Date().toISOString() });
  const currentWeek = (timesheets || []).filter(e => monOf(e.date) === week);
  const compare = dayCompare(currentWeek, lines, week);
  const mismatch = compare.filter(d => Math.abs(d.diff) > 0.01 && (d.logged || d.onSheet));
  const wd = ds => new Date(ds + "T12:00:00").toLocaleDateString("en-US", { weekday: "short" });
  const endLabel = w => new Date(weekEnding(w) + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const label = w => w === thisMon ? `This week (ending ${endLabel(w)})` : w === weeks[1] ? `Last week (ending ${endLabel(w)})` : `Week ending ${endLabel(w)}`;
  const nothingAtAll = !plan.week.length;

  async function fillAndDownload() {
    if (nothingAtAll || busy) return;
    setBusy(true);
    try {
      if (plan.added.length) { onSave([...plan.others, ...plan.week]); }
      const blob = await fillTimesheetTemplate({ employeeName: myName, weekStartIso: week, entries: plan.week });
      if (!blob) return;
      const safeName = (myName || "Employee").replace(/[^a-zA-Z0-9]+/g, "_");
      const filename = `FWT_Timesheet_${safeName}_WE_${weekEnding(week)}.xlsm`;
      downloadBlob(blob, filename);
      setSaved(`${plan.added.length ? `Added ${plan.added.length} line${plan.added.length > 1 ? "s" : ""} and downloaded` : "Downloaded"} ${filename}.`);
      onShowWeek && onShowWeek(week);
    } catch (err) {
      console.error("Fill & download failed:", err);
      alert("Could not build the timesheet: " + err.message);
    } finally { setBusy(false); }
  }
  const nothing = !plan.added.length;
  const card = { background: "#0F2444", border: "1px solid #1A3050", borderRadius: 12, padding: isMobile ? 14 : 16, marginBottom: 16 };
  return (
    <div style={card}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <span style={{ fontSize: 14.5, fontWeight: 800, color: "#fff", flex: 1 }}>Fill from my daily logs</span>
        <select aria-label="Week to fill" value={week} onChange={e => { setWeek(e.target.value); setSaved(""); }} style={{ padding: "7px 9px", borderRadius: 8, border: "1px solid #1A3050", background: "#0A192F", color: "#e2e8f0", fontSize: 12.5, fontFamily: "inherit" }}>
          {weeks.map(w => <option key={w} value={w}>{label(w)}</option>)}
        </select>
        <button onClick={() => setOpen(!open)} style={{ padding: "7px 12px", borderRadius: 8, border: "1px solid #1A3050", background: "transparent", color: "#94a3b8", fontSize: 12, cursor: "pointer", fontFamily: "inherit" }}>{open ? "Hide" : "Preview"}</button>
      </div>

      {/* Logs vs timesheet, by day */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 4, marginTop: 10 }}>
        {compare.map(d => {
          const off = Math.abs(d.diff) > 0.01 && (d.logged || d.onSheet);
          return (
            <div key={d.date} title={`Logs ${d.logged}h · timesheet ${d.onSheet}h`} style={{ textAlign: "center", padding: "6px 2px", borderRadius: 7, background: off ? "#f59e0b14" : "#0A192F", border: `1px solid ${off ? "#f59e0b55" : "#1A3050"}` }}>
              <div style={{ fontSize: 10.5, color: "#64748b", fontWeight: 700 }}>{wd(d.date)}</div>
              <div style={{ fontSize: 13, color: d.logged ? "#e2e8f0" : "#334155", fontWeight: 700 }}>{d.logged || "–"}</div>
              <div style={{ fontSize: 10, color: off ? "#f59e0b" : "#64748b" }}>{d.onSheet ? `sheet ${d.onSheet}` : ""}</div>
            </div>
          );
        })}
      </div>
      <div style={{ fontSize: 11.5, color: "#64748b", marginTop: 6 }}>
        Top number: hours in daily logs. {mismatch.length ? <span style={{ color: "#f59e0b" }}>{mismatch.length} day{mismatch.length > 1 ? "s" : ""} where the timesheet doesn't match the logs.</span> : lines.length ? "Timesheet matches the logs." : "No logged hours for you this week yet."}
      </div>

      {open && (
        <div style={{ marginTop: 12, fontSize: 12.5, color: "#e2e8f0", lineHeight: 1.6 }}>
          {plan.added.length > 0 && (
            <div style={{ marginBottom: 8 }}>
              {plan.added.map(e => (
                <div key={e.id} style={{ color: "#cbd5e1" }}>{wd(e.date)} · {e.jobName}{e.jobNumber ? ` #${e.jobNumber}` : ""} · {e.hours}h{e.category ? ` · ${(LABOR_PHASES.find(l => l.id === e.category)?.name) || e.category}` : ""}{e.prevailingWage ? <strong style={{ color: "#fbbf24" }}> · PW</strong> : ""}</div>
              ))}
            </div>
          )}
          {plan.skipped.length > 0 && <div style={{ color: "#94a3b8" }}>Skipped {plan.skipped.length} line{plan.skipped.length > 1 ? "s" : ""} — you already have an entry for that day and job.</div>}
          {plan.changedManual > 0 && <div style={{ color: "#f59e0b" }}>{plan.changedManual} entr{plan.changedManual > 1 ? "ies" : "y"} you typed will be re-marked regular/OT to follow the {OT_THRESHOLD}-hour rule.</div>}
        </div>
      )}

      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginTop: 12 }}>
        <div style={{ fontSize: 12.5, color: "#94a3b8", flex: 1 }}>
          After filling: <strong style={{ color: "#e2e8f0" }}>{plan.totals.worked}h worked</strong> = {plan.totals.regular} regular + <span style={{ color: plan.totals.overtime ? "#f59e0b" : "inherit" }}>{plan.totals.overtime} OT</span>
          {plan.totals.timeOff ? ` · ${plan.totals.timeOff}h holiday/PTO (straight time, not counted toward ${OT_THRESHOLD})` : ""}
        </div>
        <button disabled={nothing} onClick={() => { onSave([...plan.others, ...plan.week]); setSaved(`Added ${plan.added.length} line${plan.added.length > 1 ? "s" : ""}.`); onShowWeek && onShowWeek(week); }}
          style={{ padding: "10px 16px", borderRadius: 9, border: "none", background: nothing ? "#1A3050" : "#69BE28", color: nothing ? "#475569" : "#fff", fontSize: 13, fontWeight: 700, cursor: nothing ? "default" : "pointer", fontFamily: "inherit" }}>
          {nothing ? "Nothing new to add" : `Add ${plan.totals.fromLogs}h from logs`}
        </button>
      </div>
      <button disabled={nothingAtAll || busy} onClick={fillAndDownload}
        style={{ width: "100%", marginTop: 10, display: "flex", alignItems: "center", justifyContent: "center", gap: 8, padding: isMobile ? "14px 16px" : "11px 16px", minHeight: isMobile ? 48 : "auto", borderRadius: 10, border: "none", background: nothingAtAll ? "#1A3050" : "#4BA53C", color: nothingAtAll ? "#475569" : "#fff", fontSize: 14.5, fontWeight: 800, cursor: nothingAtAll || busy ? "default" : "pointer", fontFamily: "inherit" }}>
        <Download size={16} /> {busy ? "Building timesheet…" : nothingAtAll ? "No hours this week yet" : `Fill & download timesheet (week ending ${endLabel(week)})`}
      </button>
      {saved && <div style={{ fontSize: 12, color: "#82CC4A", marginTop: 6 }}>✓ {saved} Check it below, or email it from there.</div>}
    </div>
  );
}
function localDay(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }
