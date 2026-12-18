import { useState, useEffect, useRef, useMemo, useCallback, memo } from "react";
import { Hand, Route, PlusCircle, Move, Pencil, Cloud, Type, Camera, Undo2, Check, X, ZoomIn, ZoomOut, Maximize, ChevronLeft, ChevronRight, Trash2, CheckCircle2, XCircle, SlidersHorizontal, CloudOff, Layers } from "lucide-react";
import {
  CABLE_TYPES, DEVICES, ACTIONS, ACTION, PEN_COLORS, MARK_LABEL, STATUS, RELOCATE_COLOR, CABLE, DEVICE,
  sheetsOf, marksForSheet, markShapes, markDistance, markCenter, nearestOnPolyline, runPolyline, dropCounts, approxTextWidth, simplify, roundPt, nextTag,
  writeDrawing, useDrawingOutbox, uploadPinPhoto, whoAmI, canDeleteMark, genId, fmtWhen, cacheSetForOffline,
} from "./drawings.js";

/**
 * DrawingViewer — full-screen sheet viewer with redline tools.
 *
 * One component for both sides:
 *   - Field (phones/tablets): pinch to zoom, drag to pan, thumb toolbar.
 *     Tap tools (pathway, device, relocate, note, photo) place on a tap and
 *     pan on a drag, so you never fight the tool to move around. Drag tools
 *     (pen, cloud) draw with one finger; pan with two.
 *   - Office (desktop, canReview): same canvas plus a review panel to accept
 *     or reject each mark. Mouse wheel zooms; drag pans.
 *
 * Every change goes through writeDrawing (drawings.js), which queues it on
 * the device first, so redlines made with no signal aren't lost.
 */

const NAVY = "#0F1E3C", GREEN = "#4BA53C", INK = "#E2E8F0", FAINT = "#94A3B8", LINE = "#24385C", PANEL = "#13264A";
const MIN_S = 0.02, MAX_S = 6;
const TAP_SLOP = 8;

const TOOLS = [
  { id: "hand",  label: "Move",     icon: Hand },
  { id: "path",  label: "Pathway",  icon: Route },
  { id: "stamp", label: "Device",   icon: PlusCircle },
  { id: "move",  label: "Relocate", icon: Move },
  { id: "pen",   label: "Pen",      icon: Pencil },
  { id: "cloud", label: "Cloud",    icon: Cloud },
  { id: "text",  label: "Note",     icon: Type },
  { id: "photo", label: "Photo",    icon: Camera },
];

const TOOL_HINT = {
  hand: "Drag to move · pinch to zoom · tap a redline to open it",
  path: "Start at the device, tap each turn back to the headend, then Done",
  drop: "Tap each device that rides this pathway. Its cable joins the trunk at the closest point",
  stamp: "Tap where the device goes",
  move: "Tap the device's current spot, then where it's moving",
  pen: "Draw with one finger · two fingers to move",
  cloud: "Drag a box around the area",
  text: "Tap where the note goes",
  photo: "Tap the spot, then pick or take a photo",
};

/* ── SVG rendering of mark primitives ───────────────────────── */
function Prim({ s, i }) {
  if (s.k === "poly") {
    const pts = s.pts.map(p => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
    const common = { points: pts, fill: s.fill || "none", stroke: s.stroke || "none", strokeWidth: s.width || 0, strokeLinecap: "round", strokeLinejoin: "round", strokeDasharray: s.dash ? s.dash.join(" ") : undefined };
    return s.closed ? <polygon key={i} {...common} /> : <polyline key={i} {...common} />;
  }
  if (s.k === "circle") return <circle key={i} cx={s.c[0]} cy={s.c[1]} r={s.r} fill={s.fill || "none"} stroke={s.stroke || "none"} strokeWidth={s.width || 0} strokeDasharray={s.dash ? s.dash.join(" ") : undefined} />;
  if (s.k === "text") {
    const tw = approxTextWidth(s.text, s.size, s.bold);
    const x0 = s.anchor === "middle" ? s.at[0] - tw / 2 : s.at[0];
    const pad = s.size * 0.25;
    return (
      <g key={i}>
        {s.bg && <rect x={x0 - pad} y={s.at[1] - s.size * 0.92} width={tw + pad * 2} height={s.size * 1.22} fill={s.bg} stroke={s.bgStroke || "none"} strokeWidth={s.bgStroke ? s.size * 0.08 : 0} rx={s.size * 0.15} />}
        <text x={s.at[0]} y={s.at[1]} fontSize={s.size} fontWeight={s.bold ? 700 : 400} fill={s.color} textAnchor={s.anchor === "middle" ? "middle" : "start"} fontFamily="Helvetica, Arial, sans-serif">{s.text}</text>
      </g>
    );
  }
  return null;
}

function bboxOf(shapes) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (x, y) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
  shapes.forEach(s => {
    if (s.k === "poly") s.pts.forEach(p => add(p[0], p[1]));
    else if (s.k === "circle") { add(s.c[0] - s.r, s.c[1] - s.r); add(s.c[0] + s.r, s.c[1] + s.r); }
    else if (s.k === "text") { const tw = approxTextWidth(s.text, s.size, s.bold); const x = s.anchor === "middle" ? s.at[0] - tw / 2 : s.at[0]; add(x, s.at[1] - s.size); add(x + tw, s.at[1] + s.size * 0.3); }
  });
  return [x0, y0, x1, y1];
}

const MarksLayer = memo(function MarksLayer({ marks, w, h, selectedId, ctx, runs }) {
  const u = w / 1000;
  return (
    <>
      {/* the selected device's whole cable run, glowing under everything */}
      {runs.map((r, i) => <polyline key={"run" + i} points={r.pts.map(p => `${(p[0] * w).toFixed(1)},${(p[1] * h).toFixed(1)}`).join(" ")} fill="none" stroke={r.color} strokeOpacity={0.3} strokeWidth={12 * u} strokeLinecap="round" strokeLinejoin="round" />)}
      {marks.map(m => {
        const shapes = markShapes(m, w, h, ctx);
        const sel = m.id === selectedId;
        const bb = sel ? bboxOf(shapes) : null;
        return (
          <g key={m.id} opacity={m.status === "rejected" ? 0.35 : 1}>
            {shapes.map((s, i) => <Prim key={i} s={s} i={i} />)}
            {sel && <rect x={bb[0] - 6 * u} y={bb[1] - 6 * u} width={bb[2] - bb[0] + 12 * u} height={bb[3] - bb[1] + 12 * u} fill="rgba(75,165,60,0.08)" stroke={GREEN} strokeWidth={2 * u} strokeDasharray={`${6 * u} ${4 * u}`} rx={4 * u} />}
            {m._unsent && !sel && (() => { const b = bboxOf(shapes); return <circle cx={b[2] + 3 * u} cy={b[1] - 3 * u} r={3.2 * u} fill="#F59E0B" stroke="#fff" strokeWidth={u} />; })()}
          </g>
        );
      })}
    </>
  );
});

/* ── bottom sheet / panel shell ─────────────────────────────── */
function Sheet({ onClose, title, children, wide, floating }) {
  // Close only on a press that STARTED on the backdrop. The tap that opens a
  // sheet is followed by a click at the same spot, which would otherwise
  // land on the brand-new backdrop and close it instantly.
  const armed = useRef(false);
  return (
    <>
      {!floating && <div onPointerDown={() => { armed.current = true; }} onClick={() => { if (armed.current) onClose(); armed.current = false; }} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", zIndex: 320 }} />}
      <div style={{ position: "fixed", zIndex: 321, background: PANEL, color: INK, boxSizing: "border-box", boxShadow: "0 -8px 30px rgba(0,0,0,0.4)",
        ...(floating ? { left: 16, bottom: 150, width: 380, maxWidth: "calc(100vw - 32px)", maxHeight: "60vh", borderRadius: 16, padding: 16, overflowY: "auto", border: `1px solid ${LINE}` }
          : wide ? { top: "50%", left: "50%", transform: "translate(-50%,-50%)", width: 440, maxWidth: "94vw", maxHeight: "86vh", borderRadius: 16, padding: 18, overflowY: "auto" }
          : { left: 0, right: 0, bottom: 0, maxHeight: "78vh", borderRadius: "18px 18px 0 0", padding: "14px 16px max(18px, env(safe-area-inset-bottom))", overflowY: "auto" }) }}>
        {!wide && !floating && <div style={{ width: 38, height: 4, borderRadius: 2, background: "#3A5280", margin: "0 auto 12px" }} />}
        {title && <div style={{ fontSize: 16, fontWeight: 800, fontFamily: "'Outfit',sans-serif", marginBottom: 12 }}>{title}</div>}
        {children}
      </div>
    </>
  );
}

const chip = (on, color) => ({
  minHeight: 38, padding: "0 12px", borderRadius: 19, border: `1.5px solid ${on ? (color || GREEN) : LINE}`,
  background: on ? (color || GREEN) + "26" : "transparent", color: on ? "#fff" : FAINT,
  fontSize: 13, fontWeight: 700, cursor: "pointer", fontFamily: "inherit", whiteSpace: "nowrap", flexShrink: 0,
  display: "inline-flex", alignItems: "center", gap: 6,
});
const btn = (bg, fg = "#fff", border) => ({
  minHeight: 46, padding: "0 16px", borderRadius: 12, border: border ? `1px solid ${border}` : "none", background: bg, color: fg,
  fontSize: 14.5, fontWeight: 800, cursor: "pointer", fontFamily: "inherit", display: "inline-flex", alignItems: "center", justifyContent: "center", gap: 7,
});

export default function DrawingViewer({ project, sets, startSheetId, myName, canReview, onClose }) {
  const outbox = useDrawingOutbox();
  const me = useMemo(() => whoAmI(myName), [myName]);
  const [wide, setWide] = useState(() => window.innerWidth >= 900);
  useEffect(() => { const f = () => setWide(window.innerWidth >= 900); window.addEventListener("resize", f); return () => window.removeEventListener("resize", f); }, []);

  /* flat sheet list across the sets being viewed */
  const flat = useMemo(() => sets.flatMap(set => sheetsOf(set).map(sheet => ({ set, sheet }))), [sets]);
  const [idx, setIdx] = useState(() => Math.max(0, flat.findIndex(x => x.sheet.id === startSheetId)));
  const cur = flat[Math.min(idx, flat.length - 1)];
  const sheet = cur?.sheet;
  const W = sheet?.w || 1000, H = sheet?.h || 700;

  const [tool, setTool] = useState("hand");
  const [cable, setCable] = useState("cat6");
  const [device, setDevice] = useState("cam");
  const [action, setAction] = useState("add");
  const [tag, setTag] = useState("");
  const [penColor, setPenColor] = useState(PEN_COLORS[0]);
  const [draftPath, setDraftPath] = useState([]);       // normalized pts
  const [moveFrom, setMoveFrom] = useState(null);       // normalized pt
  const [live, setLive] = useState(null);               // { type: "pen"|"cloud", pts } in sheet px
  const [selectedId, setSelectedId] = useState(null);
  const [dropTrunk, setDropTrunk] = useState(null);     // trunk pathway id while adding devices
  const [draftOrigin, setDraftOrigin] = useState(null); // device stamp the pathway starts at
  const [textAt, setTextAt] = useState(null);
  const [textVal, setTextVal] = useState("");
  const [editVal, setEditVal] = useState("");
  const [showPicker, setShowPicker] = useState(false);
  const [showView, setShowView] = useState(false);
  const [filter, setFilter] = useState("all");
  const [showRejected, setShowRejected] = useState(false);
  const [toast, setToast] = useState("");
  const [busy, setBusy] = useState("");
  const [hiOn, setHiOn] = useState({});                  // sheetId → hi image ready
  const [wantHi, setWantHi] = useState(false);
  const wantHiRef = useRef(false);
  const [confirmDel, setConfirmDel] = useState(false);

  const wrapRef = useRef(null), contentRef = useRef(null), fileRef = useRef(null);
  const view = useRef({ s: 1, tx: 0, ty: 0 });
  const pointers = useRef(new Map());
  const g = useRef({});
  const undoStack = useRef([]);
  const photoPt = useRef(null);
  const toastTimer = useRef(null);

  const say = useCallback(msg => { setToast(msg); clearTimeout(toastTimer.current); toastTimer.current = setTimeout(() => setToast(""), 2600); }, []);

  const allMarks = useMemo(() => sheet ? marksForSheet(project, sheet.id, outbox) : [], [project, sheet, outbox]);
  const isMine = useCallback(m => (m.byUid && m.byUid === me.uid) || (!m.byUid && m.by === me.name), [me]);
  const shown = useMemo(() => allMarks.filter(m => {
    const st = m.status || "pending";
    if (filter === "rejected") return st === "rejected";
    if (st === "rejected" && !showRejected) return false;
    if (filter === "mine") return isMine(m);
    if (filter === "pending") return st === "pending";
    if (filter === "accepted") return st === "accepted";
    return true;
  }), [allMarks, filter, showRejected, isMine]);
  const selected = allMarks.find(m => m.id === selectedId) || null;
  const dropCtx = useMemo(() => ({ drops: dropCounts(shown) }), [shown]);
  const trunkOf = m => m && (m.type === "path" ? m : m.type === "drop" ? allMarks.find(x => x.id === m.trunkId)
    : m.type === "stamp" ? (allMarks.find(x => x.type === "path" && x.originMarkId === m.id) || allMarks.find(x => x.id === allMarks.find(d => d.type === "drop" && d.deviceMarkId === m.id)?.trunkId)) : null);
  const runs = useMemo(() => {
    if (!selected) return [];
    const color = c => (CABLE[c] || CABLE.other).color;
    if (selected.type === "path") return [selected, ...allMarks.filter(d => d.type === "drop" && d.trunkId === selected.id)].map(m => ({ pts: m.pts, color: color(selected.cable) }));
    const pts = runPolyline(selected, allMarks);
    if (!pts || pts.length < 2 || selected.type === "move") return [];
    const t = selected.type === "drop" ? selected : allMarks.find(d => d.type === "drop" && d.deviceMarkId === selected.id) || allMarks.find(x => x.type === "path" && x.originMarkId === selected.id);
    return [{ pts, color: color(t?.cable) }];
  }, [selected, allMarks]);
  const dropTrunkMark = dropTrunk ? allMarks.find(m => m.id === dropTrunk) : null;
  const trunkDrops = t => allMarks.filter(d => d.type === "drop" && d.trunkId === t.id);
  useEffect(() => { setEditVal(selected?.text || ""); setConfirmDel(false); }, [selectedId]); // eslint-disable-line react-hooks/exhaustive-deps
  const unsentHere = outbox.filter(x => x.pid === project.id).length;

  /* ── view transform (written straight to the DOM: no re-render per frame) ── */
  const apply = useCallback(() => {
    const { s, tx, ty } = view.current;
    if (contentRef.current) contentRef.current.style.transform = `translate3d(${tx}px,${ty}px,0) scale(${s})`;
    // Swap in the high-res image once the light one would look soft
    const dpr = window.devicePixelRatio || 1;
    const viewW = W * Math.min(1, 2000 / Math.max(W, H));
    if (!wantHiRef.current && s * W * dpr > viewW * 1.15) { wantHiRef.current = true; setWantHi(true); }
  }, [W, H]);

  const fit = useCallback(() => {
    const el = wrapRef.current; if (!el) return;
    const r = el.getBoundingClientRect();
    const s = Math.min(r.width / W, r.height / H) * 0.96;
    view.current = { s, tx: (r.width - W * s) / 2, ty: (r.height - H * s) / 2 };
    apply();
  }, [W, H, apply]);

  useEffect(() => { wantHiRef.current = false; setWantHi(false); setDraftPath([]); setMoveFrom(null); setLive(null); setSelectedId(null); undoStack.current = undoStack.current.filter(Boolean); }, [sheet?.id]);
  useEffect(() => { fit(); }, [sheet?.id, fit]);
  useEffect(() => {
    const el = wrapRef.current; if (!el || typeof ResizeObserver === "undefined") return;
    // The canvas changes size when a tool's option row opens or the phone
    // rotates. Keep the same spot centered instead of re-fitting the sheet.
    let last = el.getBoundingClientRect();
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect();
      if (r.width === last.width && r.height === last.height) return;
      view.current = { ...view.current, tx: view.current.tx + (r.width - last.width) / 2, ty: view.current.ty + (r.height - last.height) / 2 };
      last = r;
      apply();
    });
    ro.observe(el); return () => ro.disconnect();
  }, [apply]);

  // Load the high-res image only once zoomed past what the light one can show
  useEffect(() => {
    if (!sheet || !wantHi || hiOn[sheet.id] || !sheet.hiUrl) return;
    const img = new Image();
    img.onload = () => setHiOn(h => ({ ...h, [sheet.id]: true }));
    img.src = sheet.hiUrl;
  }, [sheet, wantHi, hiOn]);

  const zoomAt = useCallback((factor, cx, cy) => {
    const v = view.current;
    const s = Math.max(MIN_S, Math.min(MAX_S, v.s * factor));
    const k = s / v.s;
    view.current = { s, tx: cx - (cx - v.tx) * k, ty: cy - (cy - v.ty) * k };
    apply();
  }, [apply]);
  const zoomBtn = f => { const r = wrapRef.current.getBoundingClientRect(); zoomAt(f, r.width / 2, r.height / 2); };

  const centerOn = useCallback(m => {
    const r = wrapRef.current?.getBoundingClientRect(); if (!r) return;
    const [nx, ny] = markCenter(m);
    const s = Math.max(view.current.s, Math.min(r.width / W, r.height / H) * 2.2);
    view.current = { s, tx: r.width / 2 - nx * W * s, ty: r.height / 2 - ny * H * s };
    apply();
  }, [W, H, apply]);

  /* ── wheel (desktop): mouse wheel / trackpad pinch zooms, trackpad scroll pans ── */
  useEffect(() => {
    const el = wrapRef.current; if (!el) return;
    const onWheel = e => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const zoom = e.ctrlKey || (e.deltaMode === 0 && e.deltaX === 0 && Math.abs(e.deltaY) >= 50) || e.deltaMode === 1;
      if (zoom) zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX - r.left, e.clientY - r.top);
      else { view.current = { ...view.current, tx: view.current.tx - e.deltaX, ty: view.current.ty - e.deltaY }; apply(); }
    };
    const stop = e => e.preventDefault();
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("gesturestart", stop);                // iOS page zoom
    return () => { el.removeEventListener("wheel", onWheel); el.removeEventListener("gesturestart", stop); };
  }, [zoomAt, apply]);

  /* ── saving ─────────────────────────────────────────────── */
  const pid = project.id;
  const saveMark = useCallback((type, extra) => {
    if (!sheet) return null;
    const id = genId();
    const mark = { id, type, sheetId: sheet.id, by: me.name, byUid: me.uid, at: new Date().toISOString(), status: "pending", ...extra };
    writeDrawing(pid, `marks/${sheet.id}/${id}`, mark);
    undoStack.current.push({ sheetId: sheet.id, id });
    return mark;
  }, [sheet, me, pid]);

  const putMark = useCallback(m => { const { _unsent, ...clean } = m; writeDrawing(pid, `marks/${clean.sheetId || sheet.id}/${clean.id}`, clean); }, [pid, sheet]);
  const deleteMark = useCallback(m => {
    const sid = m.sheetId || sheet.id;
    writeDrawing(pid, `marks/${sid}/${m.id}`, null);
    // a trunk takes its device drops with it
    if (m.type === "path") allMarks.filter(d => d.type === "drop" && d.trunkId === m.id).forEach(d => writeDrawing(pid, `marks/${sid}/${d.id}`, null));
    setSelectedId(null);
  }, [pid, sheet, allMarks]);
  const review = useCallback((m, status) => putMark({ ...m, status, reviewedBy: me.name, reviewedAt: new Date().toISOString() }), [putMark, me]);

  function undo() {
    if (draftPath.length) { setDraftPath(d => d.slice(0, -1)); return; }
    if (moveFrom) { setMoveFrom(null); return; }
    while (undoStack.current.length) {
      const last = undoStack.current.pop();
      const m = marksForSheet(project, last.sheetId, outbox).find(x => x.id === last.id);
      if (m && (m.status || "pending") === "pending") {
        writeDrawing(pid, `marks/${last.sheetId}/${last.id}`, null);
        if (last.sheetId !== sheet.id) { const i = flat.findIndex(x => x.sheet.id === last.sheetId); if (i >= 0) setIdx(i); }
        say("Undone");
        return;
      }
    }
    say("Nothing to undo");
  }

  function finishPath() {
    if (draftPath.length < 2) { say("Tap at least two points"); return; }
    const origin = draftOrigin ? allMarks.find(m => m.id === draftOrigin) : null;
    const label = tag.trim();     // a name for the run itself (optional); devices keep their own tags
    const m = saveMark("path", { pts: draftPath.map(roundPt), cable, head: 1, ...(label ? { text: label } : {}), ...(origin ? { originMarkId: origin.id } : {}) });
    setDraftPath([]); setDraftOrigin(null); setTag("");
    // straight into adding the other devices that ride this run
    if (m) { setTool("drop"); setDropTrunk(m.id); }
    say(`${CABLE[cable].label} pathway saved. Tap other devices on this run, or Done`);
  }

  /** A device stamp near a sheet-px point, if any (to snap onto). */
  function stampNear(p) {
    const tol = 16 / view.current.s + 11 * W / 1000;
    let best = null, bd = Infinity;
    allMarks.forEach(m => {
      if (m.type !== "stamp" || m.status === "rejected") return;
      const d = Math.hypot(m.pts[0][0] * W - p[0], m.pts[0][1] * H - p[1]);
      if (d < bd) { bd = d; best = m; }
    });
    return bd <= tol ? best : null;
  }

  function addDrop(p) {
    const trunk = dropTrunkMark;
    if (!trunk) { setTool("hand"); setDropTrunk(null); return; }
    const st = stampNear(p);
    if (st && allMarks.some(d => d.type === "drop" && d.deviceMarkId === st.id)) { say(`${st.text || "That device"} is already on a run`); return; }
    if (st && trunk.originMarkId === st.id) { say("That's the device this pathway starts at"); return; }
    const dev = st ? [st.pts[0][0] * W, st.pts[0][1] * H] : p;
    const tp = (trunk.pts || []).map(q => [q[0] * W, q[1] * H]);
    const near = nearestOnPolyline(tp, dev);
    const label = tag.trim() || st?.text || "";
    saveMark("drop", {
      trunkId: trunk.id, cable: trunk.cable, seg: near.seg,
      pts: [toNorm(dev), toNorm(near.pt)].map(roundPt),
      ...(label ? { text: label } : {}), ...(st ? { deviceMarkId: st.id } : {}),
    });
    if (tag.trim()) setTag(t => nextTag(t));
    say(`${label || "Device"} added to the ${(CABLE[trunk.cable] || CABLE.other).label} run`);
  }

  /* ── pointer handling ───────────────────────────────────── */
  const toSheet = (cx, cy) => {
    const r = wrapRef.current.getBoundingClientRect();
    const { s, tx, ty } = view.current;
    return [(cx - r.left - tx) / s, (cy - r.top - ty) / s];
  };
  const toNorm = p => [Math.max(0, Math.min(1, p[0] / W)), Math.max(0, Math.min(1, p[1] / H))];

  function startPinch() {
    const [a, b] = [...pointers.current.values()];
    const r = wrapRef.current.getBoundingClientRect();
    g.current = { mode: "pinch", d0: Math.hypot(b.x - a.x, b.y - a.y) || 1, c0: [(a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top], v0: { ...view.current } };
  }
  function startPan(p) {
    g.current = { mode: "pan", x0: p.x, y0: p.y, v0: { ...view.current }, t0: Date.now(), moved: false };
  }

  function onPointerDown(e) {
    if (e.pointerType === "mouse" && e.button > 2) return;
    wrapRef.current.setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
    if (pointers.current.size === 2) {
      if (g.current.mode === "draw") setLive(null);            // second finger: it was a pinch, not a stroke
      startPinch();
      return;
    }
    if (pointers.current.size > 2) return;
    const drawTool = tool === "pen" || tool === "cloud";
    const mouseAlt = e.pointerType === "mouse" && e.button !== 0;
    if (drawTool && !mouseAlt) {
      const p = toSheet(e.clientX, e.clientY);
      g.current = { mode: "draw", type: tool, pts: [p], t0: Date.now() };
      setLive({ type: tool, pts: [p, p] });
    } else startPan({ x: e.clientX, y: e.clientY });
  }

  function onPointerMove(e) {
    const pt = pointers.current.get(e.pointerId);
    if (!pt) return;
    pt.x = e.clientX; pt.y = e.clientY;
    const G = g.current;
    if (G.mode === "pinch" && pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      const r = wrapRef.current.getBoundingClientRect();
      const d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const c = [(a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top];
      const s = Math.max(MIN_S, Math.min(MAX_S, G.v0.s * d / G.d0));
      const sx = (G.c0[0] - G.v0.tx) / G.v0.s, sy = (G.c0[1] - G.v0.ty) / G.v0.s;
      view.current = { s, tx: c[0] - sx * s, ty: c[1] - sy * s };
      apply();
    } else if (G.mode === "pan") {
      const dx = e.clientX - G.x0, dy = e.clientY - G.y0;
      if (!G.moved && Math.hypot(dx, dy) > TAP_SLOP) G.moved = true;
      if (G.moved) { view.current = { ...G.v0, tx: G.v0.tx + dx, ty: G.v0.ty + dy }; apply(); }
    } else if (G.mode === "draw") {
      const p = toSheet(e.clientX, e.clientY);
      if (G.type === "pen") {
        const last = G.pts[G.pts.length - 1];
        if (Math.hypot(p[0] - last[0], p[1] - last[1]) * view.current.s > 1.5) { G.pts.push(p); setLive({ type: "pen", pts: G.pts.slice() }); }
      } else { G.pts[1] = p; setLive({ type: "cloud", pts: [G.pts[0], p] }); }
    }
  }

  function onPointerUp(e, cancelled) {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.delete(e.pointerId);
    const G = g.current;
    if (G.mode === "pinch") {
      if (pointers.current.size === 1) { const [p] = [...pointers.current.values()]; startPan(p); g.current.moved = true; }
      else if (pointers.current.size === 0) g.current = {};
      return;
    }
    if (pointers.current.size > 0) return;
    if (G.mode === "pan") {
      g.current = {};
      if (!cancelled && !G.moved && Date.now() - G.t0 < 600) onTap(toSheet(e.clientX, e.clientY));
    } else if (G.mode === "draw") {
      g.current = {};
      setLive(null);
      if (cancelled) return;
      const s = view.current.s;
      if (G.type === "pen") {
        if (G.pts.length < 2) return;
        const pts = simplify(G.pts, 0.9 * W / 1000).map(toNorm).map(roundPt);
        saveMark("pen", { pts, color: penColor, size: 2.4 });
      } else {
        const [a, b] = G.pts;
        if (!b || Math.hypot(b[0] - a[0], b[1] - a[1]) * s < 14) { say("Drag a box around the area"); return; }
        const m = saveMark("cloud", { pts: [toNorm(a), toNorm(b)].map(roundPt), color: penColor });
        if (m) { setSelectedId(m.id); say("Cloud saved — add a note below"); }
      }
    }
  }

  function onTap(p) {
    const n = toNorm(p);
    switch (tool) {
      case "hand": {
        const tol = 18 / view.current.s;
        let best = null, bd = Infinity;
        shown.forEach(m => { const d = markDistance(m, W, H, p); if (d < bd) { bd = d; best = m; } });
        // a drop that ends on a device stamp: open the device (it shows the run)
        if (best?.type === "drop" && best.deviceMarkId) { const st = shown.find(x => x.id === best.deviceMarkId); if (st && markDistance(st, W, H, p) <= tol) best = st; }
        setSelectedId(best && bd <= tol ? best.id : null);
        break;
      }
      case "path": {
        if (!draftPath.length) {
          const st = stampNear(p);       // start the run on a device stamp you already placed
          if (st) { setDraftOrigin(st.id); setDraftPath([[st.pts[0][0], st.pts[0][1]]]); break; }
          setDraftOrigin(null);
        }
        setDraftPath(d => [...d, n]);
        break;
      }
      case "drop": addDrop(p); break;
      case "stamp": {
        saveMark("stamp", { pts: [roundPt(n)], device, action, ...(tag.trim() ? { text: tag.trim() } : {}) });
        if (tag.trim()) setTag(t => nextTag(t));
        say(`${ACTION[action].label} ${DEVICE[device].label.toLowerCase()} placed`);
        break;
      }
      case "move": {
        if (!moveFrom) { setMoveFrom(n); say("Now tap where it's moving to"); }
        else {
          saveMark("move", { pts: [roundPt(moveFrom), roundPt(n)], device, ...(tag.trim() ? { text: tag.trim() } : {}) });
          if (tag.trim()) setTag(t => nextTag(t));
          setMoveFrom(null);
          say("Relocation saved");
        }
        break;
      }
      case "text": setTextAt(n); setTextVal(""); break;
      case "photo": photoPt.current = n; fileRef.current?.click(); break;
      default: break;
    }
  }

  async function onPhoto(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    const pt = photoPt.current;
    if (!file || !pt) return;
    const id = genId();
    setBusy("Uploading photo…");
    try {
      const url = await uploadPinPhoto(pid, id, file);
      const mark = { id, type: "photo", sheetId: sheet.id, by: me.name, byUid: me.uid, at: new Date().toISOString(), status: "pending", pts: [roundPt(pt)], photoUrl: url };
      writeDrawing(pid, `marks/${sheet.id}/${id}`, mark);
      undoStack.current.push({ sheetId: sheet.id, id });
      setSelectedId(id);
      say("Photo pinned — add a caption below");
    } catch {
      say(navigator.onLine === false ? "No signal — photo pins need a connection. Drop a note for now." : "Photo upload failed. Try again.");
    } finally { setBusy(""); }
  }

  /* ── keyboard (desktop) ─────────────────────────────────── */
  useEffect(() => {
    const onKey = e => {
      if (/input|textarea|select/i.test(e.target.tagName)) return;
      if (e.key === "Escape" && tool === "drop") { setTool("hand"); setDropTrunk(null); }
      else if (e.key === "Escape") { if (draftPath.length || moveFrom) { setDraftPath([]); setMoveFrom(null); } else if (selectedId) setSelectedId(null); else onClose(); }
      else if (e.key === "Enter" && tool === "path") finishPath();
      else if ((e.key === "Delete" || e.key === "Backspace") && selected && canDeleteMark(selected, me, canReview)) deleteMark(selected);
      else if (e.key === "ArrowRight") setIdx(i => Math.min(flat.length - 1, i + 1));
      else if (e.key === "ArrowLeft") setIdx(i => Math.max(0, i - 1));
      else if ((e.metaKey || e.ctrlKey) && e.key === "z") { e.preventDefault(); undo(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!sheet) {
    return (
      <div style={{ position: "fixed", inset: 0, zIndex: 300, background: NAVY, color: INK, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 14 }}>
        <div>No sheets in this set.</div>
        <button onClick={onClose} style={btn(GREEN)}>Close</button>
      </div>
    );
  }

  const imgSrc = hiOn[sheet.id] ? sheet.hiUrl : (sheet.viewUrl || sheet.hiUrl);
  const u = W / 1000;
  const reviewPanel = wide && canReview;
  const counts = allMarks.reduce((a, m) => { const st = m.status || "pending"; a[st] = (a[st] || 0) + 1; return a; }, {});

  /* ── draft overlay ──────────────────────────────────────── */
  const draftShapes = [];
  if (draftPath.length) {
    const ct = CABLE[cable];
    const pts = draftPath.map(p => [p[0] * W, p[1] * H]);
    draftShapes.push({ k: "poly", pts, stroke: ct.color, width: 2.6 * u, dash: [6 * u, 4 * u] });
    pts.forEach(p => draftShapes.push({ k: "circle", c: p, r: 4 * u, fill: "#fff", stroke: ct.color, width: 1.8 * u }));
  }
  if (moveFrom) draftShapes.push(...markShapes({ type: "stamp", pts: [moveFrom], device, action: "existing" }, W, H).map(s => s.k === "circle" ? { ...s, stroke: RELOCATE_COLOR, dash: [3 * u, 2 * u] } : s));
  if (live?.type === "pen") draftShapes.push({ k: "poly", pts: live.pts, stroke: penColor, width: 2.4 * u });
  if (live?.type === "cloud") {
    const [a, b] = live.pts;
    draftShapes.push(...markShapes({ type: "cloud", pts: [[a[0] / W, a[1] / H], [b[0] / W, b[1] / H]], color: penColor }, W, H));
  }

  /* ── option row for the active tool ─────────────────────── */
  const tagInput = (ph) => (
    <input value={tag} onChange={e => setTag(e.target.value)} placeholder={ph} autoCapitalize="characters"
      style={{ minHeight: 38, width: 118, flexShrink: 0, padding: "0 10px", borderRadius: 10, border: `1px solid ${LINE}`, background: "#0B1A33", color: "#fff", fontSize: 14, fontFamily: "inherit", outline: "none" }} />
  );
  const deviceChips = DEVICES.map(d => <button key={d.id} onClick={() => setDevice(d.id)} style={chip(device === d.id)}><b style={{ fontSize: 11.5 }}>{d.code}</b>{d.label}</button>);
  const colorChips = PEN_COLORS.map(c => <button key={c} onClick={() => setPenColor(c)} aria-label="color" style={{ width: 38, height: 38, borderRadius: 19, border: penColor === c ? "3px solid #fff" : `2px solid ${LINE}`, background: c, cursor: "pointer", flexShrink: 0 }} />);
  let options = null;
  if (tool === "path") options = <>{CABLE_TYPES.map(c => <button key={c.id} onClick={() => setCable(c.id)} style={chip(cable === c.id, c.color)}><span style={{ width: 16, height: 4, borderRadius: 2, background: c.color }} />{c.label}</button>)}{tagInput("Run name (opt.)")}</>;
  if (tool === "stamp") options = <>{ACTIONS.map(a => <button key={a.id} onClick={() => setAction(a.id)} style={chip(action === a.id, a.color)}>{a.label}</button>)}<span style={{ width: 1, background: LINE, alignSelf: "stretch", flexShrink: 0 }} />{tagInput("Tag e.g. CAM-12")}{deviceChips}</>;
  if (tool === "drop") options = <>{tagInput("Tag e.g. CAM-13")}<span style={{ fontSize: 12, color: FAINT, whiteSpace: "nowrap" }}>Tap a device stamp to use its tag</span></>;
  if (tool === "move") options = <>{tagInput("Tag e.g. CAM-12")}{deviceChips}</>;
  if (tool === "pen" || tool === "cloud" || tool === "text") options = <>{colorChips}</>;

  const canEditSel = selected && (canReview || (isMine(selected) && (selected.status || "pending") === "pending"));

  /* ── render ─────────────────────────────────────────────── */
  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 300, background: "#0B1220", display: "flex", flexDirection: "column", fontFamily: "'DM Sans',sans-serif", color: INK, userSelect: "none", WebkitUserSelect: "none" }}>
      {/* top bar */}
      <div style={{ background: NAVY, padding: "max(8px, env(safe-area-inset-top)) 10px 8px", display: "flex", alignItems: "center", gap: 8, borderBottom: `1px solid ${LINE}`, flexShrink: 0 }}>
        <button onClick={onClose} style={{ ...btn("transparent", INK, LINE), minHeight: 42, padding: "0 12px" }}><ChevronLeft size={18} />{wide ? "Close" : ""}</button>
        <button disabled={idx === 0} onClick={() => setIdx(i => Math.max(0, i - 1))} style={{ ...btn("transparent", idx === 0 ? "#3A5280" : INK), minHeight: 42, padding: "0 8px" }}><ChevronLeft size={20} /></button>
        <button onClick={() => setShowPicker(true)} style={{ flex: 1, minWidth: 0, background: "transparent", border: "none", color: INK, cursor: "pointer", fontFamily: "inherit", textAlign: "center", padding: "2px 4px" }}>
          <div style={{ fontSize: 15.5, fontWeight: 800, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{sheet.label}{sheet.title ? ` · ${sheet.title}` : ""} <span style={{ color: FAINT, fontWeight: 600 }}>▾</span></div>
          <div style={{ fontSize: 11.5, color: FAINT, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{cur.set.name}{cur.set.rev ? ` · ${cur.set.rev}` : ""} · {idx + 1}/{flat.length}{cur.set.status === "superseded" ? " · SUPERSEDED" : ""}</div>
        </button>
        <button disabled={idx >= flat.length - 1} onClick={() => setIdx(i => Math.min(flat.length - 1, i + 1))} style={{ ...btn("transparent", idx >= flat.length - 1 ? "#3A5280" : INK), minHeight: 42, padding: "0 8px" }}><ChevronRight size={20} /></button>
        {unsentHere > 0 && <span title="Saved on this device — will sync when back online" style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 12, fontWeight: 800, color: "#F59E0B", padding: "0 6px" }}><CloudOff size={15} />{unsentHere}</span>}
        <button onClick={() => setShowView(true)} style={{ ...btn("transparent", INK, LINE), minHeight: 42, padding: "0 12px" }}><SlidersHorizontal size={17} />{wide ? "View" : ""}</button>
      </div>

      <div style={{ flex: 1, display: "flex", minHeight: 0 }}>
        {/* canvas */}
        <div ref={wrapRef}
          onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={e => onPointerUp(e, false)} onPointerCancel={e => onPointerUp(e, true)}
          onContextMenu={e => e.preventDefault()}
          style={{ flex: 1, position: "relative", overflow: "hidden", touchAction: "none", background: "#1B2638", cursor: tool === "hand" ? "grab" : "crosshair" }}>
          <div ref={contentRef} style={{ position: "absolute", left: 0, top: 0, width: W, height: H, transformOrigin: "0 0", willChange: "transform", background: "#fff", boxShadow: "0 4px 30px rgba(0,0,0,0.5)" }}>
            <img src={imgSrc} alt="" draggable={false} style={{ position: "absolute", inset: 0, width: W, height: H, pointerEvents: "none" }} />
            <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ position: "absolute", inset: 0, overflow: "visible", pointerEvents: "none" }}>
              <MarksLayer marks={shown} w={W} h={H} selectedId={selectedId} ctx={dropCtx} runs={runs} />
              {draftShapes.map((s, i) => <Prim key={i} s={s} i={i} />)}
            </svg>
          </div>

          {/* zoom controls */}
          <div style={{ position: "absolute", right: 10, top: 10, display: "flex", flexDirection: "column", gap: 6 }} onPointerDown={e => e.stopPropagation()}>
            {[[ZoomIn, () => zoomBtn(1.5), "Zoom in"], [ZoomOut, () => zoomBtn(1 / 1.5), "Zoom out"], [Maximize, fit, "Fit sheet"], [Undo2, undo, "Undo"]].map(([I, fn, t], i) => (
              <button key={i} title={t} aria-label={t} onClick={fn} style={{ width: 44, height: 44, borderRadius: 12, border: `1px solid ${LINE}`, background: "rgba(15,30,60,0.88)", color: INK, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", marginTop: i === 3 ? 8 : 0 }}><I size={18} /></button>
            ))}
          </div>

          {/* hint + in-progress actions */}
          <div style={{ position: "absolute", left: 10, right: 62, top: 10, pointerEvents: "none" }}>
            <span style={{ display: "inline-block", background: "rgba(15,30,60,0.88)", color: FAINT, fontSize: 12, fontWeight: 600, padding: "6px 10px", borderRadius: 10, border: `1px solid ${LINE}` }}>{TOOL_HINT[tool]}</span>
          </div>
          {tool === "drop" && dropTrunkMark && (
            <div onPointerDown={e => e.stopPropagation()} style={{ position: "absolute", left: "50%", bottom: 12, transform: "translateX(-50%)", display: "flex", alignItems: "center", gap: 10, background: "rgba(15,30,60,0.94)", padding: "8px 8px 8px 14px", borderRadius: 14, border: `1px solid ${LINE}`, maxWidth: "calc(100% - 24px)" }}>
              <span style={{ width: 16, height: 4, borderRadius: 2, background: (CABLE[dropTrunkMark.cable] || CABLE.other).color, flexShrink: 0 }} />
              <span style={{ fontSize: 13, fontWeight: 700, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{(CABLE[dropTrunkMark.cable] || CABLE.other).label} run · {trunkDrops(dropTrunkMark).length + 1} cable{trunkDrops(dropTrunkMark).length ? "s" : ""}</span>
              <button onClick={() => { setTool("hand"); setDropTrunk(null); setSelectedId(dropTrunkMark.id); }} style={btn(GREEN)}><Check size={17} />Done</button>
            </div>
          )}
          {(draftPath.length > 0 || moveFrom) && (
            <div onPointerDown={e => e.stopPropagation()} style={{ position: "absolute", left: "50%", bottom: 12, transform: "translateX(-50%)", display: "flex", gap: 8, background: "rgba(15,30,60,0.94)", padding: 8, borderRadius: 14, border: `1px solid ${LINE}` }}>
              <button onClick={() => { setDraftPath([]); setMoveFrom(null); }} style={btn("transparent", INK, LINE)}><X size={17} />Cancel</button>
              {draftPath.length > 0 && <button onClick={() => setDraftPath(d => d.slice(0, -1))} style={btn("transparent", INK, LINE)}><Undo2 size={17} />Point</button>}
              {draftPath.length > 0 && <button onClick={finishPath} style={btn(GREEN)}><Check size={17} />Done ({draftPath.length})</button>}
            </div>
          )}
          {busy && <div style={{ position: "absolute", inset: 0, background: "rgba(11,18,32,0.55)", display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 800 }}>{busy}</div>}
        </div>

        {/* review panel (desktop) */}
        {reviewPanel && (
          <div style={{ width: 330, flexShrink: 0, background: PANEL, borderLeft: `1px solid ${LINE}`, display: "flex", flexDirection: "column", minHeight: 0 }}>
            <div style={{ padding: "12px 14px", borderBottom: `1px solid ${LINE}` }}>
              <div style={{ fontSize: 13, fontWeight: 800, marginBottom: 6 }}>Redlines on this sheet</div>
              <div style={{ display: "flex", gap: 10, fontSize: 12, color: FAINT }}>
                <span style={{ color: STATUS.pending.color }}>{counts.pending || 0} pending</span>
                <span style={{ color: STATUS.accepted.color }}>{counts.accepted || 0} accepted</span>
                <span style={{ color: STATUS.rejected.color }}>{counts.rejected || 0} rejected</span>
              </div>
              {(counts.pending || 0) > 0 && (
                <button onClick={() => { allMarks.filter(m => (m.status || "pending") === "pending").forEach(m => review(m, "accepted")); say("All pending accepted"); }}
                  style={{ ...btn(GREEN + "26", "#B5E3AC", GREEN + "70"), minHeight: 36, fontSize: 12.5, marginTop: 10, width: "100%" }}><CheckCircle2 size={15} />Accept all pending on this sheet</button>
              )}
            </div>
            <div style={{ flex: 1, overflowY: "auto" }}>
              {shown.length === 0 && <div style={{ padding: 16, fontSize: 12.5, color: FAINT }}>No redlines {filter !== "all" ? "match this filter" : "yet"}.</div>}
              {shown.map(m => {
                const st = STATUS[m.status || "pending"];
                return (
                  <div key={m.id} onClick={() => { setSelectedId(m.id); centerOn(m); }} style={{ padding: "10px 14px", borderBottom: `1px solid ${LINE}`, cursor: "pointer", background: m.id === selectedId ? "#1B3563" : "transparent" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span style={{ width: 9, height: 9, borderRadius: 5, background: markColor(m), flexShrink: 0 }} />
                      <span style={{ fontSize: 13, fontWeight: 700, flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{markSummary(m)}</span>
                      <span style={{ fontSize: 10.5, fontWeight: 800, color: st.color }}>{st.label.replace(" review", "")}</span>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 5 }}>
                      <span style={{ fontSize: 11.5, color: FAINT, flex: 1 }}>{m.by} · {fmtWhen(m.at)}{m._unsent ? " · unsent" : ""}</span>
                      {(m.status || "pending") !== "accepted" && <button title="Accept" onClick={e => { e.stopPropagation(); review(m, "accepted"); }} style={{ background: "none", border: "none", color: STATUS.accepted.color, cursor: "pointer", padding: 2 }}><CheckCircle2 size={19} /></button>}
                      {(m.status || "pending") !== "rejected" && <button title="Reject" onClick={e => { e.stopPropagation(); review(m, "rejected"); }} style={{ background: "none", border: "none", color: STATUS.rejected.color, cursor: "pointer", padding: 2 }}><XCircle size={19} /></button>}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* tool option row */}
      {options && (
        <div style={{ background: NAVY, borderTop: `1px solid ${LINE}`, padding: "8px 10px", display: "flex", gap: 7, overflowX: "auto", flexShrink: 0, alignItems: "center" }}>{options}</div>
      )}

      {/* toolbar */}
      <div style={{ background: NAVY, borderTop: `1px solid ${LINE}`, display: "flex", alignItems: "stretch", justifyContent: "center", gap: 2, padding: "4px 4px max(6px, env(safe-area-inset-bottom))", flexShrink: 0 }}>
        {TOOLS.map(t => (
          <button key={t.id} onClick={() => { setTool(t.id); setDropTrunk(null); setDraftPath([]); setDraftOrigin(null); setMoveFrom(null); if (t.id !== "hand") setSelectedId(null); }}
            style={{ flex: "1 1 0", minWidth: 0, maxWidth: 96, minHeight: 56, padding: 0, border: "none", borderRadius: 12, background: tool === t.id || (tool === "drop" && t.id === "path") ? GREEN + "2E" : "transparent", color: tool === t.id || (tool === "drop" && t.id === "path") ? "#B5E3AC" : FAINT, cursor: "pointer", fontFamily: "inherit", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 3, fontSize: 10.5, fontWeight: 800, letterSpacing: "-0.01em" }}>
            <t.icon size={20} />{t.label}
          </button>
        ))}
      </div>

      <input ref={fileRef} type="file" accept="image/*" style={{ display: "none" }} onChange={onPhoto} />

      {/* selected mark */}
      {selected && (
        <Sheet wide={wide} floating={wide} onClose={() => setSelectedId(null)} title={null}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
            <span style={{ width: 12, height: 12, borderRadius: 6, background: markColor(selected) }} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 16, fontWeight: 800, fontFamily: "'Outfit',sans-serif" }}>{markSummary(selected)}</div>
              <div style={{ fontSize: 12, color: FAINT }}>{selected.by} · {fmtWhen(selected.at)}{selected.carriedFrom ? ` · carried from ${selected.carriedFrom}` : ""}</div>
            </div>
            <span style={{ fontSize: 11.5, fontWeight: 800, color: STATUS[selected.status || "pending"].color, border: `1px solid ${STATUS[selected.status || "pending"].color}70`, borderRadius: 12, padding: "3px 9px" }}>{STATUS[selected.status || "pending"].label}</span>
          </div>
          {selected._unsent && <div style={{ fontSize: 12, color: "#F59E0B", fontWeight: 700, marginBottom: 8 }}>Saved on this device — sends when you're back online.</div>}
          {selected.reviewedBy && <div style={{ fontSize: 12, color: FAINT, marginBottom: 8 }}>{STATUS[selected.status]?.label} by {selected.reviewedBy} · {fmtWhen(selected.reviewedAt)}</div>}
          <RunInfo selected={selected} allMarks={allMarks} trunk={trunkOf(selected)} drops={t => trunkDrops(t)}
            onPick={id => { setSelectedId(id); const m = allMarks.find(x => x.id === id); if (m) centerOn(m); }}
            onAdd={t => { setSelectedId(null); setTool("drop"); setDropTrunk(t.id); setDraftPath([]); setMoveFrom(null); }}
            onFlip={canEditSel && selected.type === "path" ? () => { putMark({ ...selected, head: selected.head === 0 ? 1 : 0 }); say("Headend end flipped"); } : null} />
          {selected.photoUrl && <a href={selected.photoUrl} target="_blank" rel="noreferrer"><img src={selected.photoUrl} alt="" style={{ width: "100%", maxHeight: 260, objectFit: "cover", borderRadius: 12, marginBottom: 10, border: `1px solid ${LINE}` }} /></a>}
          {canEditSel ? (
            <>
              <label style={{ fontSize: 11, fontWeight: 800, color: FAINT, textTransform: "uppercase", letterSpacing: "0.05em" }}>{selected.type === "text" ? "Note" : selected.type === "stamp" || selected.type === "move" ? "Tag" : selected.type === "photo" ? "Caption" : "Label / note"}</label>
              <textarea value={editVal} onChange={e => setEditVal(e.target.value)} rows={selected.type === "text" ? 3 : 2}
                style={{ width: "100%", boxSizing: "border-box", marginTop: 5, padding: 10, borderRadius: 10, border: `1px solid ${LINE}`, background: "#0B1A33", color: "#fff", fontSize: 16, fontFamily: "inherit", outline: "none", resize: "vertical", userSelect: "text", WebkitUserSelect: "text" }} />
              {editVal !== (selected.text || "") && <button onClick={() => { putMark({ ...selected, text: editVal.trim() }); say("Saved"); }} style={{ ...btn(GREEN), width: "100%", marginTop: 8 }}><Check size={17} />Save</button>}
            </>
          ) : selected.text ? <div style={{ fontSize: 14, lineHeight: 1.5, whiteSpace: "pre-wrap", marginBottom: 6 }}>{selected.text}</div> : null}
          <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
            {canReview && (selected.status || "pending") !== "accepted" && <button onClick={() => review(selected, "accepted")} style={{ ...btn(STATUS.accepted.color), flex: 1 }}><CheckCircle2 size={17} />Accept</button>}
            {canReview && (selected.status || "pending") !== "rejected" && <button onClick={() => review(selected, "rejected")} style={{ ...btn("transparent", "#FCA5A5", "#7F1D1D"), flex: 1 }}><XCircle size={17} />Reject</button>}
            {canDeleteMark(selected, me, canReview) && (!confirmDel
              ? <button onClick={() => setConfirmDel(true)} style={{ ...btn("transparent", "#FCA5A5", "#7F1D1D"), flex: 1 }}><Trash2 size={17} />Delete</button>
              : <button onClick={() => deleteMark(selected)} style={{ ...btn("#DC2626"), flex: 1 }}><Trash2 size={17} />{selected.type === "path" && trunkDrops(selected).length ? `Delete run + ${trunkDrops(selected).length} drop${trunkDrops(selected).length === 1 ? "" : "s"}` : "Tap again to delete"}</button>)}
            <button onClick={() => setSelectedId(null)} style={{ ...btn("transparent", INK, LINE), flex: 1 }}>Close</button>
          </div>
        </Sheet>
      )}

      {/* note entry */}
      {textAt && (
        <Sheet wide={wide} onClose={() => setTextAt(null)} title="Add a note">
          <textarea autoFocus value={textVal} onChange={e => setTextVal(e.target.value)} rows={3} placeholder="e.g. Ceiling is hard lid here — route through corridor"
            style={{ width: "100%", boxSizing: "border-box", padding: 12, borderRadius: 12, border: `1px solid ${LINE}`, background: "#0B1A33", color: "#fff", fontSize: 16, fontFamily: "inherit", outline: "none", resize: "vertical", userSelect: "text", WebkitUserSelect: "text" }} />
          <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
            <button onClick={() => setTextAt(null)} style={{ ...btn("transparent", INK, LINE), flex: 1 }}>Cancel</button>
            <button disabled={!textVal.trim()} onClick={() => { saveMark("text", { pts: [roundPt(textAt)], text: textVal.trim(), color: penColor }); setTextAt(null); say("Note saved"); }} style={{ ...btn(textVal.trim() ? GREEN : "#24385C"), flex: 2 }}><Check size={17} />Save note</button>
          </div>
        </Sheet>
      )}

      {/* sheet picker */}
      {showPicker && (
        <Sheet wide={wide} onClose={() => setShowPicker(false)} title="Sheets">
          {sets.map(set => (
            <div key={set.id} style={{ marginBottom: 12 }}>
              {sets.length > 1 && <div style={{ fontSize: 11.5, fontWeight: 800, color: FAINT, textTransform: "uppercase", letterSpacing: "0.05em", marginBottom: 6 }}>{set.name}{set.rev ? ` · ${set.rev}` : ""}</div>}
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(130px, 1fr))", gap: 8 }}>
                {sheetsOf(set).map(sh => {
                  const i = flat.findIndex(x => x.sheet.id === sh.id);
                  const n = marksForSheet(project, sh.id, outbox).filter(m => m.status !== "rejected").length;
                  return (
                    <button key={sh.id} onClick={() => { setIdx(i); setShowPicker(false); }} style={{ background: i === idx ? "#1B3563" : "#0B1A33", border: `1.5px solid ${i === idx ? GREEN : LINE}`, borderRadius: 12, padding: 6, cursor: "pointer", color: INK, fontFamily: "inherit", textAlign: "left" }}>
                      <div style={{ position: "relative", background: "#fff", borderRadius: 7, overflow: "hidden", aspectRatio: `${sh.w} / ${sh.h}` }}>
                        <img src={sh.thumbUrl} alt="" style={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }} />
                        {n > 0 && <span style={{ position: "absolute", top: 4, right: 4, background: "#DC2626", color: "#fff", fontSize: 11, fontWeight: 800, borderRadius: 9, padding: "1px 6px" }}>{n}</span>}
                      </div>
                      <div style={{ fontSize: 12.5, fontWeight: 800, marginTop: 5, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{sh.label}</div>
                      {sh.title && <div style={{ fontSize: 11, color: FAINT, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{sh.title}</div>}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </Sheet>
      )}

      {/* view options + legend */}
      {showView && (
        <Sheet wide={wide} onClose={() => setShowView(false)} title="View">
          <div style={{ fontSize: 11.5, fontWeight: 800, color: FAINT, textTransform: "uppercase", letterSpacing: "0.05em", marginBottom: 7 }}>Show redlines</div>
          <div style={{ display: "flex", gap: 7, flexWrap: "wrap", marginBottom: 10 }}>
            {[["all", "All"], ["mine", "Mine"], ["pending", "Pending"], ["accepted", "Accepted"], ...(canReview ? [["rejected", "Rejected"]] : [])].map(([id, l]) => <button key={id} onClick={() => setFilter(id)} style={chip(filter === id)}>{l}</button>)}
          </div>
          {canReview && filter !== "rejected" && (
            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, color: INK, marginBottom: 14 }}>
              <input type="checkbox" checked={showRejected} onChange={e => setShowRejected(e.target.checked)} /> Include rejected (faded)
            </label>
          )}
          <OfflineButton sets={sets} />
          <div style={{ fontSize: 11.5, fontWeight: 800, color: FAINT, textTransform: "uppercase", letterSpacing: "0.05em", margin: "14px 0 7px", display: "flex", alignItems: "center", gap: 6 }}><Layers size={13} />Legend</div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px 12px", fontSize: 12.5 }}>
            {CABLE_TYPES.map(c => <div key={c.id} style={{ display: "flex", alignItems: "center", gap: 8 }}><span style={{ width: 22, height: 0, borderTop: `3px ${c.dash ? "dashed" : "solid"} ${c.color}` }} />{c.label}</div>)}
            {ACTIONS.map(a => <div key={a.id} style={{ display: "flex", alignItems: "center", gap: 8 }}><span style={{ width: 14, height: 14, borderRadius: 7, border: `2px solid ${a.color}`, background: "#fff" }} />{a.label} device</div>)}
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}><span style={{ width: 14, height: 14, borderRadius: 7, border: `2px solid ${RELOCATE_COLOR}`, background: "#fff" }} />Relocated to</div>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}><span style={{ width: 14, height: 14, borderRadius: 7, border: "2px dashed #64748B" }} />Relocated from</div>
          </div>
          <button onClick={() => setShowView(false)} style={{ ...btn("transparent", INK, LINE), width: "100%", marginTop: 16 }}>Done</button>
        </Sheet>
      )}

      {toast && (
        <div style={{ position: "fixed", left: "50%", top: "calc(env(safe-area-inset-top) + 112px)", transform: "translateX(-50%)", pointerEvents: "none", background: NAVY, border: `1px solid ${GREEN}70`, color: "#fff", padding: "11px 16px", borderRadius: 12, fontSize: 14, fontWeight: 700, zIndex: 340, boxShadow: "0 6px 24px rgba(0,0,0,0.4)", maxWidth: "86vw", textAlign: "center" }}>{toast}</div>
      )}
    </div>
  );
}

function OfflineButton({ sets }) {
  const [st, setSt] = useState("");
  return (
    <button onClick={async () => { setSt("0%"); const n = await cacheSetForOffline(sets, (d, t) => setSt(`${Math.round((d / t) * 100)}%`)); setSt(n ? "done" : ""); }}
      style={{ ...btn("transparent", INK, LINE), width: "100%" }}>
      <CloudOff size={16} />{st === "done" ? "Saved for offline ✓" : st ? `Saving… ${st}` : "Save these sheets for offline"}
    </button>
  );
}

export function markColor(m) {
  if (m.type === "path" || m.type === "drop") return (CABLE[m.cable] || CABLE.other).color;
  if (m.type === "stamp") return (ACTION[m.action] || ACTION.add).color;
  if (m.type === "move") return RELOCATE_COLOR;
  if (m.type === "photo") return GREEN;
  return m.color || PEN_COLORS[0];
}

export function markSummary(m) {
  if (m.type === "path") return `${(CABLE[m.cable] || CABLE.other).label} pathway${m.text ? ` · ${m.text}` : ""}`;
  if (m.type === "drop") return `${(CABLE[m.cable] || CABLE.other).label} drop${m.text ? ` · ${m.text}` : ""}`;
  if (m.type === "stamp") return `${(ACTION[m.action] || ACTION.add).label} ${(DEVICE[m.device] || { label: "device" }).label.toLowerCase()}${m.text ? ` · ${m.text}` : ""}`;
  if (m.type === "move") return `Relocate ${(DEVICE[m.device] || { label: "device" }).label.toLowerCase()}${m.text ? ` · ${m.text}` : ""}`;
  if (m.type === "text") return `Note: ${String(m.text || "").split("\n")[0]}`;
  if (m.type === "photo") return `Photo${m.text ? ` · ${m.text}` : ""}`;
  if (m.type === "cloud") return `Cloud${m.text ? ` · ${m.text}` : ""}`;
  return MARK_LABEL[m.type] || "Redline";
}

/** Detail-sheet block: how a device's cable gets home, or what a trunk carries. */
function RunInfo({ selected, allMarks, trunk, drops, onPick, onAdd, onFlip }) {
  if (!trunk) return null;
  const ct = CABLE[trunk.cable] || CABLE.other;
  const ds = drops(trunk);
  const origin = trunk.originMarkId ? allMarks.find(m => m.id === trunk.originMarkId) : null;
  const tagOf = d => d.text || (d.deviceMarkId && allMarks.find(m => m.id === d.deviceMarkId)?.text) || "Untagged device";
  const devices = [{ id: origin?.id || trunk.id, tag: origin?.text || "Run start" }, ...ds.map(d => ({ id: d.deviceMarkId || d.id, tag: tagOf(d) }))];
  const box = { background: "#0B1A33", border: `1px solid ${LINE}`, borderRadius: 12, padding: "10px 12px", marginBottom: 10 };
  const chipS = { minHeight: 32, padding: "0 10px", borderRadius: 16, border: `1px solid ${ct.color}80`, background: ct.color + "22", color: "#fff", fontSize: 12.5, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" };
  if (selected.type === "path") {
    return (
      <div style={box}>
        <div style={{ fontSize: 13, fontWeight: 800, marginBottom: 8, display: "flex", alignItems: "center", gap: 8 }}>
          <span style={{ width: 18, height: 4, borderRadius: 2, background: ct.color }} />Carries {devices.length} {ct.label} cable{devices.length === 1 ? "" : "s"} to the headend
        </div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
          {devices.map((d, i) => <button key={d.id + i} onClick={() => i > 0 && onPick(d.id)} style={{ ...chipS, cursor: i > 0 ? "pointer" : "default" }}>{d.tag}</button>)}
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button onClick={() => onAdd(trunk)} style={{ ...btn(GREEN), minHeight: 40, fontSize: 13.5, flex: 2 }}><PlusCircle size={16} />Add devices to this run</button>
          {onFlip && <button onClick={onFlip} title="Which end is the headend (square end)" style={{ ...btn("transparent", INK, LINE), minHeight: 40, fontSize: 13, flex: 1 }}>Flip headend end</button>}
        </div>
      </div>
    );
  }
  // a drop, or a device stamp that's on a run
  return (
    <div style={box}>
      <div style={{ fontSize: 13, fontWeight: 800, display: "flex", alignItems: "center", gap: 8 }}>
        <span style={{ width: 18, height: 4, borderRadius: 2, background: ct.color }} />{ct.label} back to the headend
      </div>
      <div style={{ fontSize: 12, color: FAINT, margin: "4px 0 8px" }}>Rides the {ct.label} pathway{trunk.text ? ` "${trunk.text}"` : ""} with {devices.length - 1} other cable{devices.length - 1 === 1 ? "" : "s"}. The highlighted route is this device's run.</div>
      <button onClick={() => onPick(trunk.id)} style={{ ...btn("transparent", INK, LINE), minHeight: 38, fontSize: 13, width: "100%" }}>Show the whole pathway</button>
    </div>
  );
}
