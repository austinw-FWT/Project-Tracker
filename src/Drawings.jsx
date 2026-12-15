import { useState, useMemo, useRef } from "react";
import { Upload, FileUp, Download, Trash2, Edit2, Check, X, ChevronDown, ChevronRight, History, CloudOff, Layers } from "lucide-react";
import DrawingViewer from "./DrawingViewer.jsx";
import {
  allSets, currentSets, sheetsOf, marksForSheet, markCounts, useDrawingOutbox, writeDrawing,
  processDrawingPdf, uploadOriginalPdf, carryForward, deleteSetFiles, fetchOriginalPdf, exportRedlinePdf,
  cacheSetForOffline, genId, fmtWhen, STATUS,
} from "./drawings.js";
import { storage, storageRef, uploadBytes, getDownloadURL } from "./firebase.js";

/**
 * Drawings — the project's drawing sets.
 *
 *   DrawingsTab        office side (ProjectDetail tab): upload sets, revise,
 *                      rename sheets, open the review viewer, export redlines.
 *   FieldDrawingsCard  Field Mode: the current sets as tappable sheets.
 *
 * Uploading is admin-only (it renders the PDF in the browser, which wants a
 * computer). Everyone on the job can open sheets and redline.
 */

const iS = { width: "100%", padding: "8px 12px", borderRadius: 8, border: "1px solid #1A3050", background: "#0F2444", color: "#e2e8f0", fontSize: 13, fontFamily: "'DM Sans',sans-serif", outline: "none", boxSizing: "border-box" };
const lS = { fontSize: 11, fontWeight: 600, color: "#64748b", marginBottom: 4, display: "block", textTransform: "uppercase", letterSpacing: "0.05em" };
const bP = { padding: "8px 14px", borderRadius: 8, border: "none", background: "#69BE28", color: "#fff", fontSize: 13, fontWeight: 700, cursor: "pointer", fontFamily: "inherit", display: "inline-flex", alignItems: "center", gap: 6 };
const bS = { padding: "7px 12px", borderRadius: 8, border: "1px solid #1A3050", background: "transparent", color: "#cbd5e1", fontSize: 12.5, fontWeight: 600, cursor: "pointer", fontFamily: "inherit", display: "inline-flex", alignItems: "center", gap: 6 };

const safeName = s => String(s || "").replace(/[^\w\s.-]/g, "").replace(/\s+/g, " ").trim();

/* ════════════════ OFFICE TAB ════════════════ */

export function DrawingsTab({ project, myName, perms, onUpdate, isMobile }) {
  const outbox = useDrawingOutbox();
  const isAdmin = perms ? perms.isAdminRole : true;
  const sets = allSets(project);
  const current = sets.filter(s => s.status !== "superseded");
  const old = sets.filter(s => s.status === "superseded");
  const [viewer, setViewer] = useState(null);        // { sets, sheetId }
  const [showUpload, setShowUpload] = useState(false);
  const [showOld, setShowOld] = useState(false);
  const [exporting, setExporting] = useState(null);  // set

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14, flexWrap: "wrap" }}>
        <div style={{ flex: 1, minWidth: 200 }}>
          <div style={{ fontSize: 15, fontWeight: 700, color: "#fff" }}>Drawings</div>
          <div style={{ fontSize: 12, color: "#64748b" }}>Field crews open these in Field Mode and redline them. Review and accept redlines here, then export them onto the PDF for as-builts.</div>
        </div>
        {isAdmin && !showUpload && <button onClick={() => setShowUpload(true)} style={bP}><Upload size={15} />Upload drawing set</button>}
      </div>

      {showUpload && isAdmin && <UploadPanel project={project} myName={myName} current={current} isMobile={isMobile} onDone={() => setShowUpload(false)} />}

      {sets.length === 0 && !showUpload && (
        <div style={{ textAlign: "center", padding: "36px 16px", border: "1px dashed #1A3050", borderRadius: 12, color: "#64748b", fontSize: 13 }}>
          <Layers size={28} style={{ color: "#334155", marginBottom: 8 }} />
          <div>No drawings yet.{isAdmin ? " Upload the system drawing PDF to share it with the field." : " The office hasn't uploaded drawings for this job."}</div>
        </div>
      )}

      {current.map(set => (
        <SetCard key={set.id} project={project} set={set} outbox={outbox} isAdmin={isAdmin} isMobile={isMobile}
          onOpen={sheetId => setViewer({ sets: current, sheetId })} onExport={() => setExporting(set)} />
      ))}

      {old.length > 0 && (
        <div style={{ marginTop: 18 }}>
          <button onClick={() => setShowOld(!showOld)} style={{ ...bS, border: "none", padding: "4px 0", color: "#64748b" }}>
            {showOld ? <ChevronDown size={14} /> : <ChevronRight size={14} />}<History size={14} />Superseded revisions ({old.length})
          </button>
          {showOld && old.map(set => (
            <SetCard key={set.id} project={project} set={set} outbox={outbox} isAdmin={isAdmin} isMobile={isMobile} superseded
              onOpen={sheetId => setViewer({ sets: [set], sheetId })} onExport={() => setExporting(set)} />
          ))}
        </div>
      )}

      {exporting && <ExportModal project={project} set={exporting} outbox={outbox} myName={myName} onUpdate={onUpdate} onClose={() => setExporting(null)} />}

      {viewer && <DrawingViewer project={project} sets={viewer.sets} startSheetId={viewer.sheetId} myName={myName} canReview={isAdmin} onClose={() => setViewer(null)} />}
    </div>
  );
}

/* ── upload / revise ─────────────────────────────────────────── */
function UploadPanel({ project, myName, current, isMobile, onDone }) {
  const [file, setFile] = useState(null);
  const [name, setName] = useState("");
  const [rev, setRev] = useState("Rev 0");
  const [replaces, setReplaces] = useState("");
  const [carry, setCarry] = useState(true);
  const [prog, setProg] = useState(null);
  const [err, setErr] = useState("");
  const fileRef = useRef(null);

  function pick(f) {
    if (!f) return;
    if (!/pdf$/i.test(f.type) && !/\.pdf$/i.test(f.name)) { setErr("Pick a PDF."); return; }
    setErr(""); setFile(f);
    if (!name) setName(f.name.replace(/\.pdf$/i, "").replace(/[_]+/g, " ").trim());
  }
  function chooseReplaces(id) {
    setReplaces(id);
    const s = current.find(x => x.id === id);
    if (s) {
      if (!name || name === file?.name?.replace(/\.pdf$/i, "")) setName(s.name);
      const m = /(\d+)\s*$/.exec(s.rev || "");
      setRev(m ? (s.rev || "").replace(/(\d+)\s*$/, String(parseInt(m[1], 10) + 1)) : "Rev 1");
    }
  }

  async function go() {
    if (!file) return;
    setErr("");
    const pid = project.id, setId = genId();
    try {
      setProg({ step: "open", page: 0, pages: 0 });
      const { pageCount, sheets } = await processDrawingPdf(file, { pid, setId, onProgress: setProg });
      setProg({ step: "original", page: pageCount, pages: pageCount });
      let pdfUrl = null, pdfNote = "";
      try { pdfUrl = await uploadOriginalPdf(pid, setId, file); }
      catch (e) { pdfNote = `Original PDF wasn't stored (${e?.code || "upload failed"}). Export will ask you to pick the file.`; }
      const set = {
        id: setId, name: name.trim() || file.name, rev: rev.trim(), status: "current",
        uploadedAt: new Date().toISOString(), uploadedBy: myName || "",
        fileName: file.name, fileSize: file.size, pageCount, sheets,
        ...(pdfUrl ? { pdfUrl } : {}), ...(replaces ? { supersedes: replaces } : {}),
      };
      await writeDrawing(pid, `sets/${setId}`, set);
      let carried = 0;
      if (replaces) {
        const oldSet = current.find(s => s.id === replaces);
        writeDrawing(pid, `sets/${replaces}/status`, "superseded");
        writeDrawing(pid, `sets/${replaces}/supersededBy`, setId);
        if (carry && oldSet) {
          const cf = carryForward(project, oldSet, Object.values(sheets));
          Object.entries(cf.marks).forEach(([sid, marks]) => writeDrawing(pid, `marks/${sid}`, marks));
          carried = cf.count;
        }
      }
      setProg({ step: "done", page: pageCount, pages: pageCount, carried, pdfNote });
    } catch (e) {
      console.error("Drawing upload failed", e);
      const code = String(e?.code || "");
      setErr(code.includes("unauthorized") || code.includes("permission")
        ? "Storage refused the upload. Firebase Storage rules need to allow projects/{id}/drawings/."
        : code.includes("password") || /password/i.test(e?.message || "")
          ? "This PDF is password-protected. Save an unlocked copy and upload that."
          : `Upload failed: ${e?.message || code || "unknown error"}`);
      setProg(null);
    }
  }

  const working = prog && prog.step !== "done";
  const pct = prog?.pages ? Math.round(((prog.page - (prog.step === "render" ? 1 : 0.5)) / prog.pages) * 100) : 0;

  return (
    <div style={{ background: "#0A192F", border: "1px solid #1A3050", borderRadius: 12, padding: 16, marginBottom: 16 }}>
      {prog?.step === "done" ? (
        <div>
          <div style={{ fontSize: 14, fontWeight: 700, color: "#69BE28", marginBottom: 6 }}>✓ {prog.pages} sheet{prog.pages === 1 ? "" : "s"} uploaded{replaces ? " — previous revision marked superseded" : ""}.</div>
          {prog.carried > 0 && <div style={{ fontSize: 12.5, color: "#cbd5e1", marginBottom: 4 }}>{prog.carried} redline{prog.carried === 1 ? "" : "s"} carried forward to the new revision.</div>}
          {prog.pdfNote && <div style={{ fontSize: 12.5, color: "#f59e0b", marginBottom: 4 }}>{prog.pdfNote}</div>}
          <div style={{ fontSize: 12, color: "#64748b", marginBottom: 10 }}>Check the sheet numbers below. They were read from each title block, so fix any that came out wrong.</div>
          <button onClick={onDone} style={bP}><Check size={15} />Done</button>
        </div>
      ) : (
        <>
          <div style={{ display: "flex", alignItems: "center", marginBottom: 12 }}>
            <div style={{ fontSize: 14, fontWeight: 700, color: "#fff", flex: 1 }}>Upload drawing set</div>
            {!working && <button onClick={onDone} style={{ background: "none", border: "none", color: "#64748b", cursor: "pointer" }}><X size={16} /></button>}
          </div>
          {isMobile && <div style={{ fontSize: 12, color: "#f59e0b", marginBottom: 10 }}>Uploading works best from a computer. Large sets can run a phone out of memory.</div>}
          <div onClick={() => !working && fileRef.current?.click()} onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); if (!working) pick(e.dataTransfer.files?.[0]); }}
            style={{ border: "2px dashed #1A3050", borderRadius: 10, padding: "18px 14px", textAlign: "center", cursor: working ? "default" : "pointer", marginBottom: 12, background: file ? "#0F2444" : "transparent" }}>
            <FileUp size={22} style={{ color: file ? "#69BE28" : "#475569" }} />
            <div style={{ fontSize: 13, color: file ? "#e2e8f0" : "#64748b", marginTop: 4 }}>{file ? `${file.name} · ${(file.size / 1048576).toFixed(1)} MB` : "Drop the drawing PDF here, or click to choose"}</div>
          </div>
          <input ref={fileRef} type="file" accept="application/pdf,.pdf" style={{ display: "none" }} onChange={e => pick(e.target.files?.[0])} />
          <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "2fr 1fr", gap: 10, marginBottom: 10 }}>
            <div><label style={lS}>Set name</label><input style={iS} value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Security System Drawings" disabled={working} /></div>
            <div><label style={lS}>Revision</label><input style={iS} value={rev} onChange={e => setRev(e.target.value)} placeholder="Rev 0" disabled={working} /></div>
          </div>
          {current.length > 0 && (
            <div style={{ marginBottom: 10 }}>
              <label style={lS}>This upload replaces</label>
              <select style={iS} value={replaces} onChange={e => chooseReplaces(e.target.value)} disabled={working}>
                <option value="">Nothing. It's a new set</option>
                {current.map(s => <option key={s.id} value={s.id}>{s.name}{s.rev ? ` (${s.rev})` : ""}</option>)}
              </select>
              {replaces && (
                <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: "#cbd5e1", marginTop: 8 }}>
                  <input type="checkbox" checked={carry} onChange={e => setCarry(e.target.checked)} disabled={working} />
                  Carry open and accepted redlines forward (matched by sheet number)
                </label>
              )}
            </div>
          )}
          {err && <div style={{ fontSize: 12.5, color: "#ef4444", marginBottom: 10 }}>{err}</div>}
          {working ? (
            <div>
              <div style={{ fontSize: 12.5, color: "#cbd5e1", marginBottom: 6 }}>
                {prog.step === "open" ? "Opening PDF…" : prog.step === "original" ? "Storing the original PDF…" : `${prog.step === "render" ? "Rendering" : "Uploading"} sheet ${prog.page} of ${prog.pages}…`}
              </div>
              <div style={{ height: 6, background: "#1A3050", borderRadius: 3, overflow: "hidden" }}><div style={{ width: `${Math.max(3, Math.min(100, pct))}%`, height: "100%", background: "#69BE28", transition: "width .3s" }} /></div>
              <div style={{ fontSize: 11.5, color: "#64748b", marginTop: 6 }}>Keep this tab open until it finishes.</div>
            </div>
          ) : (
            <button onClick={go} disabled={!file} style={{ ...bP, opacity: file ? 1 : 0.4 }}><Upload size={15} />Upload and process</button>
          )}
        </>
      )}
    </div>
  );
}

/* ── one set ─────────────────────────────────────────────────── */
function SetCard({ project, set, outbox, isAdmin, isMobile, superseded, onOpen, onExport }) {
  const sheets = sheetsOf(set);
  const counts = markCounts(project, sheets.map(s => s.id), outbox);
  const [edit, setEdit] = useState(false);
  const [nm, setNm] = useState(set.name || "");
  const [rv, setRv] = useState(set.rev || "");
  const [confirmDel, setConfirmDel] = useState(false);
  const [editSheet, setEditSheet] = useState(null);   // sheetId
  const [sl, setSl] = useState(""); const [st, setSt] = useState("");
  const pid = project.id;

  function saveMeta() { writeDrawing(pid, `sets/${set.id}/name`, nm.trim() || set.name); writeDrawing(pid, `sets/${set.id}/rev`, rv.trim()); setEdit(false); }
  function saveSheet(sh) { writeDrawing(pid, `sets/${set.id}/sheets/${sh.id}/label`, sl.trim() || sh.label); writeDrawing(pid, `sets/${set.id}/sheets/${sh.id}/title`, st.trim()); setEditSheet(null); }
  function del() {
    writeDrawing(pid, `sets/${set.id}`, null);
    sheets.forEach(s => writeDrawing(pid, `marks/${s.id}`, null));
    if (set.supersedes) {
      const prev = allSets(project).find(s => s.id === set.supersedes);
      if (prev && prev.status === "superseded") writeDrawing(pid, `sets/${prev.id}/status`, "current");
    }
    deleteSetFiles(pid, set);
  }

  return (
    <div style={{ background: "#0A192F", border: "1px solid #1A3050", borderRadius: 12, padding: 14, marginBottom: 12, opacity: superseded ? 0.8 : 1 }}>
      <div style={{ display: "flex", alignItems: "flex-start", gap: 10, flexWrap: "wrap", marginBottom: 12 }}>
        <div style={{ flex: 1, minWidth: 200 }}>
          {edit ? (
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <input style={{ ...iS, flex: 2, minWidth: 160 }} value={nm} onChange={e => setNm(e.target.value)} />
              <input style={{ ...iS, flex: 1, minWidth: 80 }} value={rv} onChange={e => setRv(e.target.value)} />
              <button onClick={saveMeta} style={bP}><Check size={14} /></button>
              <button onClick={() => setEdit(false)} style={bS}><X size={14} /></button>
            </div>
          ) : (
            <div style={{ fontSize: 14.5, fontWeight: 700, color: "#fff" }}>
              {set.name}{set.rev && <span style={{ marginLeft: 8, fontSize: 11.5, padding: "2px 8px", borderRadius: 10, background: superseded ? "#33415555" : "#69BE2822", color: superseded ? "#94a3b8" : "#82CC4A" }}>{set.rev}</span>}
              {superseded && <span style={{ marginLeft: 6, fontSize: 11, color: "#f59e0b", fontWeight: 700 }}>SUPERSEDED</span>}
            </div>
          )}
          <div style={{ fontSize: 11.5, color: "#64748b", marginTop: 3 }}>
            {sheets.length} sheet{sheets.length === 1 ? "" : "s"} · uploaded {fmtWhen(set.uploadedAt)}{set.uploadedBy ? ` by ${set.uploadedBy}` : ""}
          </div>
          {counts.total > 0 && (
            <div style={{ display: "flex", gap: 10, fontSize: 12, marginTop: 5 }}>
              {counts.pending > 0 && <span style={{ color: STATUS.pending.color, fontWeight: 700 }}>{counts.pending} redline{counts.pending === 1 ? "" : "s"} to review</span>}
              {counts.accepted > 0 && <span style={{ color: STATUS.accepted.color }}>{counts.accepted} accepted</span>}
              {counts.rejected > 0 && <span style={{ color: "#64748b" }}>{counts.rejected} rejected</span>}
            </div>
          )}
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {sheets.length > 0 && <button onClick={() => onOpen(sheets[0].id)} style={bP}>{isAdmin && counts.pending ? "Review" : "Open"}</button>}
          {isAdmin && <button onClick={onExport} style={bS} title="Export redlines onto the PDF"><Download size={14} />Export</button>}
          {set.pdfUrl && <a href={set.pdfUrl} target="_blank" rel="noreferrer" style={{ ...bS, textDecoration: "none" }}>Original PDF</a>}
          {isAdmin && !edit && <button onClick={() => setEdit(true)} style={bS} title="Rename"><Edit2 size={14} /></button>}
          {isAdmin && (!confirmDel
            ? <button onClick={() => setConfirmDel(true)} style={{ ...bS, color: "#ef4444", borderColor: "#7f1d1d" }} title="Delete set"><Trash2 size={14} /></button>
            : <button onClick={del} style={{ ...bP, background: "#dc2626" }}>Delete set + {counts.total} redlines</button>)}
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: `repeat(auto-fill, minmax(${isMobile ? 120 : 150}px, 1fr))`, gap: 10 }}>
        {sheets.map(sh => {
          const marks = marksForSheet(project, sh.id, outbox);
          const pend = marks.filter(m => (m.status || "pending") === "pending").length;
          const live = marks.filter(m => m.status !== "rejected").length;
          return (
            <div key={sh.id} style={{ background: "#0F2444", border: "1px solid #1A3050", borderRadius: 10, padding: 6 }}>
              <div onClick={() => onOpen(sh.id)} style={{ position: "relative", background: "#fff", borderRadius: 6, overflow: "hidden", aspectRatio: `${sh.w} / ${sh.h}`, cursor: "pointer" }}>
                <img src={sh.thumbUrl} alt="" loading="lazy" style={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }} />
                {live > 0 && <span style={{ position: "absolute", top: 4, right: 4, background: pend ? "#D97706" : "#16A34A", color: "#fff", fontSize: 11, fontWeight: 800, borderRadius: 9, padding: "1px 7px" }}>{pend ? `${pend} new` : live}</span>}
              </div>
              {editSheet === sh.id ? (
                <div style={{ marginTop: 6, display: "flex", flexDirection: "column", gap: 4 }}>
                  <input style={{ ...iS, padding: "5px 8px", fontSize: 12 }} value={sl} onChange={e => setSl(e.target.value)} placeholder="Sheet no." autoFocus />
                  <input style={{ ...iS, padding: "5px 8px", fontSize: 12 }} value={st} onChange={e => setSt(e.target.value)} placeholder="Title (optional)" />
                  <div style={{ display: "flex", gap: 4 }}>
                    <button onClick={() => saveSheet(sh)} style={{ ...bP, padding: "4px 10px", fontSize: 12 }}><Check size={13} /></button>
                    <button onClick={() => setEditSheet(null)} style={{ ...bS, padding: "4px 10px", fontSize: 12 }}><X size={13} /></button>
                  </div>
                </div>
              ) : (
                <div style={{ display: "flex", alignItems: "center", gap: 4, marginTop: 5 }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 12.5, fontWeight: 700, color: "#e2e8f0", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{sh.label}</div>
                    {sh.title && <div style={{ fontSize: 11, color: "#64748b", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{sh.title}</div>}
                  </div>
                  {isAdmin && <button onClick={() => { setEditSheet(sh.id); setSl(sh.label || ""); setSt(sh.title || ""); }} style={{ background: "none", border: "none", color: "#475569", cursor: "pointer", padding: 2 }} title="Rename sheet"><Edit2 size={12} /></button>}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ── export ──────────────────────────────────────────────────── */
function ExportModal({ project, set, outbox, myName, onUpdate, onClose }) {
  const sheets = sheetsOf(set);
  const counts = markCounts(project, sheets.map(s => s.id), outbox);
  const [which, setWhich] = useState(counts.accepted ? "accepted" : "open");
  const [toDocs, setToDocs] = useState(true);
  const [state, setState] = useState("");             // "", working, needFile, done, error
  const [msg, setMsg] = useState("");
  const fileRef = useRef(null);
  const unsent = outbox.filter(x => x.pid === project.id).length;

  const chosen = useMemo(() => {
    const out = {}; let n = 0;
    sheets.forEach(sh => {
      const ms = marksForSheet(project, sh.id, []).filter(m => which === "accepted" ? m.status === "accepted" : m.status !== "rejected");
      if (ms.length) { out[sh.id] = ms; n += ms.length; }
    });
    return { out, n };
  }, [project, sheets, which]);

  async function run(bytes) {
    setState("working"); setMsg("Drawing redlines onto the PDF…");
    try {
      const date = new Date().toLocaleDateString();
      const stamp = `${which === "accepted" ? "AS-BUILT REDLINES" : "FIELD REDLINES (INCLUDES UNREVIEWED)"} - ${project.jobNumber ? "#" + project.jobNumber + " " : ""}${project.name || ""} - ${date}`;
      const { bytes: out } = await exportRedlinePdf(bytes, set, chosen.out, stamp);
      const fname = `${safeName(`${project.jobNumber ? project.jobNumber + " " : ""}${set.name} ${set.rev || ""} ${which === "accepted" ? "As-Built Redlines" : "Field Redlines"}`)}.pdf`;
      const blob = new Blob([out], { type: "application/pdf" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob); a.download = fname; document.body.appendChild(a); a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
      if (toDocs && onUpdate) {
        setMsg("Saving a copy to the job's Docs…");
        const ref = storageRef(storage, `projects/${project.id}/docs/${Date.now()}_${fname.replace(/\s+/g, "_")}`);
        await uploadBytes(ref, blob, { contentType: "application/pdf" });
        const url = await getDownloadURL(ref);
        onUpdate({ documents: [...(project.documents || []), { name: fname.replace(/\.pdf$/, ""), type: which === "accepted" ? "as-built" : "drawing", addedAt: new Date().toISOString(), addedBy: myName || "", fileUrl: url, fileName: fname, fileSize: blob.size }] });
      }
      setState("done"); setMsg(`Exported ${chosen.n} redline${chosen.n === 1 ? "" : "s"}.${toDocs ? " A copy is in the job's Docs tab." : ""}`);
    } catch (e) {
      console.error("Export failed", e);
      setState("error"); setMsg(`Export failed: ${e?.message || e}`);
    }
  }

  async function start() {
    setState("working"); setMsg("Getting the original PDF…");
    try { run(await fetchOriginalPdf(set)); }
    catch { setState("needFile"); setMsg(""); }
  }

  async function fromFile(f) {
    if (!f) return;
    const bytes = new Uint8Array(await f.arrayBuffer());
    try {
      const { PDFDocument } = await import("pdf-lib");
      const doc = await PDFDocument.load(bytes.slice(), { ignoreEncryption: true });
      if (set.pageCount && doc.getPageCount() !== set.pageCount) { setState("needFile"); setMsg(`That PDF has ${doc.getPageCount()} pages. This set has ${set.pageCount}. Pick the same file that was uploaded.`); return; }
    } catch { setState("needFile"); setMsg("Couldn't read that file as a PDF."); return; }
    run(bytes);
  }

  return (
    <>
      <div onClick={() => state !== "working" && onClose()} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.55)", zIndex: 250 }} />
      <div style={{ position: "fixed", top: "50%", left: "50%", transform: "translate(-50%,-50%)", width: 460, maxWidth: "94vw", background: "#0F2444", border: "1px solid #1A3050", borderRadius: 14, padding: 20, zIndex: 251, color: "#e2e8f0" }}>
        <div style={{ fontSize: 16, fontWeight: 700, color: "#fff", marginBottom: 4 }}>Export redlines</div>
        <div style={{ fontSize: 12.5, color: "#64748b", marginBottom: 14 }}>{set.name}{set.rev ? ` · ${set.rev}` : ""}. Redlines are drawn onto the original PDF as vector markup, which keeps it sharp for your PDF editor.</div>

        {state !== "done" && <>
          {[["accepted", `Accepted only (${counts.accepted})`, "For as-builts and closeout"], ["open", `Accepted + pending (${counts.accepted + counts.pending})`, "Working copy: everything the field has marked, except rejected"]].map(([id, l, d]) => (
            <label key={id} style={{ display: "flex", gap: 10, padding: "10px 12px", borderRadius: 10, border: `1px solid ${which === id ? "#69BE28" : "#1A3050"}`, background: which === id ? "#69BE2812" : "transparent", marginBottom: 8, cursor: "pointer" }}>
              <input type="radio" checked={which === id} onChange={() => setWhich(id)} style={{ marginTop: 2 }} />
              <div><div style={{ fontSize: 13.5, fontWeight: 700 }}>{l}</div><div style={{ fontSize: 11.5, color: "#64748b" }}>{d}</div></div>
            </label>
          ))}
          <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, margin: "10px 0 14px" }}>
            <input type="checkbox" checked={toDocs} onChange={e => setToDocs(e.target.checked)} /> Also save a copy to this job's Docs
          </label>
          {unsent > 0 && <div style={{ fontSize: 12, color: "#f59e0b", marginBottom: 10 }}>{unsent} change{unsent === 1 ? "" : "s"} on this device haven't synced yet and won't be in the export.</div>}
        </>}

        {state === "needFile" && (
          <div style={{ background: "#0A192F", border: "1px solid #f59e0b55", borderRadius: 10, padding: 12, marginBottom: 12 }}>
            <div style={{ fontSize: 12.5, color: "#fbbf24", marginBottom: 8, lineHeight: 1.5 }}>
              {msg || "The browser couldn't download the stored original. Firebase Storage needs a one-time CORS setting (see the release notes). For now, pick the original PDF from your computer."}
            </div>
            <button onClick={() => fileRef.current?.click()} style={bP}><FileUp size={14} />Choose original PDF</button>
            <input ref={fileRef} type="file" accept="application/pdf,.pdf" style={{ display: "none" }} onChange={e => { fromFile(e.target.files?.[0]); e.target.value = ""; }} />
          </div>
        )}
        {(state === "working" || state === "done" || state === "error") && msg && <div style={{ fontSize: 13, color: state === "error" ? "#ef4444" : state === "done" ? "#69BE28" : "#cbd5e1", marginBottom: 12 }}>{state === "done" ? "✓ " : ""}{msg}</div>}

        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
          <button onClick={onClose} disabled={state === "working"} style={bS}>{state === "done" ? "Close" : "Cancel"}</button>
          {state !== "done" && state !== "needFile" && <button onClick={start} disabled={state === "working" || chosen.n === 0} style={{ ...bP, opacity: state === "working" || chosen.n === 0 ? 0.5 : 1 }}><Download size={14} />{state === "working" ? "Working…" : chosen.n === 0 ? "Nothing to export" : `Export ${chosen.n} redline${chosen.n === 1 ? "" : "s"}`}</button>}
        </div>
      </div>
    </>
  );
}

/* ════════════════ FIELD MODE CARD ════════════════ */

export function FieldDrawingsCard({ project, myName, T, card, eyebrow }) {
  const outbox = useDrawingOutbox();
  const sets = currentSets(project);
  const [viewer, setViewer] = useState(null);
  const [off, setOff] = useState("");
  if (!sets.length) return null;
  const unsent = outbox.filter(x => x.pid === project.id).length;

  return (
    <div style={{ ...card, padding: "13px 16px" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10 }}>
        <div style={eyebrow}>Drawings</div>
        {unsent > 0 && <span style={{ fontSize: 11.5, fontWeight: 800, color: T.amber, display: "inline-flex", alignItems: "center", gap: 4 }}><CloudOff size={13} />{unsent} unsent</span>}
        <button onClick={async () => { setOff("…"); const n = await cacheSetForOffline(sets, (d, t) => setOff(`${Math.round(d / t * 100)}%`)); setOff(n ? "✓" : ""); }}
          style={{ marginLeft: "auto", minHeight: 34, padding: "0 10px", borderRadius: 9, border: `1px solid ${T.line}`, background: T.cardAlt, color: T.inkSoft, fontSize: 12, fontWeight: 800, cursor: "pointer", fontFamily: "inherit", display: "inline-flex", alignItems: "center", gap: 5 }}>
          <CloudOff size={13} />{off === "✓" ? "Saved offline" : off ? `Saving ${off}` : "Save offline"}
        </button>
      </div>
      {sets.map(set => {
        const sheets = sheetsOf(set);
        return (
          <div key={set.id} style={{ marginBottom: 10 }}>
            <div style={{ fontSize: 13, fontWeight: 800, color: T.ink, marginBottom: 7 }}>{set.name}{set.rev ? <span style={{ color: T.inkFaint, fontWeight: 600 }}> · {set.rev}</span> : null}</div>
            <div style={{ display: "flex", gap: 9, overflowX: "auto", paddingBottom: 4, WebkitOverflowScrolling: "touch" }}>
              {sheets.map(sh => {
                const n = marksForSheet(project, sh.id, outbox).filter(m => m.status !== "rejected").length;
                return (
                  <button key={sh.id} onClick={() => setViewer(sh.id)} style={{ flexShrink: 0, width: 132, padding: 5, borderRadius: 11, border: `1px solid ${T.line}`, background: T.cardAlt, cursor: "pointer", fontFamily: "inherit", textAlign: "left" }}>
                    <div style={{ position: "relative", background: "#fff", borderRadius: 7, overflow: "hidden", height: 88 }}>
                      <img src={sh.thumbUrl} alt="" loading="lazy" style={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }} />
                      {n > 0 && <span style={{ position: "absolute", top: 4, right: 4, background: "#DC2626", color: "#fff", fontSize: 11, fontWeight: 800, borderRadius: 9, padding: "1px 6px" }}>{n}</span>}
                    </div>
                    <div style={{ fontSize: 12.5, fontWeight: 800, color: T.ink, marginTop: 5, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{sh.label}</div>
                    {sh.title && <div style={{ fontSize: 11, color: T.inkFaint, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{sh.title}</div>}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
      <div style={{ fontSize: 11.5, color: T.inkFaint }}>Tap a sheet to open it and redline: pathways, device adds, relocations, notes, photos.</div>
      {viewer && <DrawingViewer project={project} sets={sets} startSheetId={viewer} myName={myName} canReview={false} onClose={() => setViewer(null)} />}
    </div>
  );
}

/** Pending-redline count for a tab label. */
export function pendingRedlines(project, outbox) {
  const ids = currentSets(project).flatMap(s => sheetsOf(s).map(sh => sh.id));
  return ids.reduce((n, id) => n + marksForSheet(project, id, outbox).filter(m => (m.status || "pending") === "pending").length, 0);
}
