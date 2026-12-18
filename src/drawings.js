/**
 * drawings.js — project drawing sets and field redlines.
 *
 * THE IDEA
 * The office uploads the system drawing PDF once at project start. The
 * browser that uploads it (a desktop) turns every page into a sheet image,
 * so phones and tablets never open the PDF itself — they load one image per
 * sheet, which is fast on one bar and light on Firebase Storage.
 *
 * Techs redline in Field Mode. Redlines are a separate layer of small vector
 * marks in the database; the original PDF is never changed. The office
 * accepts or rejects each mark and exports the accepted ones onto the
 * original PDF (vector, via pdf-lib) for as-builts.
 *
 * WHERE THINGS LIVE
 *   /tracker/projects/{pid}/drawings
 *     sets/{setId}     { id, name, rev, status: current|superseded, uploadedAt,
 *                        uploadedBy, fileName, fileSize, pdfUrl, pageCount,
 *                        supersedes, sheets/{sheetId} }
 *       sheet          { id, index, label, title, w, h (hi image px),
 *                        pw, ph (PDF points), tf (pdf.js page transform),
 *                        rot, thumbUrl, viewUrl, hiUrl }
 *     marks/{sheetId}/{markId}   one redline (see markShapes for types)
 *
 *   Storage: projects/{pid}/drawings/{setId}/original.pdf
 *            projects/{pid}/drawings/{setId}/{sheetId}_{t|v|h}.webp
 *            projects/{pid}/drawings/photos/{markId}.jpg
 *
 * Living under the project means no new database rules: every approved user
 * can already write nested paths on a job (checklist, workflow use the same
 * door). Guests don't see drawings — guestProjectView doesn't copy them.
 *
 * COORDINATES
 * Mark points are stored normalized: x = px / width, y = px / height of the
 * sheet. Sizes are relative to sheet width. markShapes(mark, w, h) turns a
 * mark into drawing primitives for any target size, so the screen and the
 * exported PDF draw exactly the same thing.
 */

import { useSyncExternalStore } from "react";
import { auth, storage, storageRef, uploadBytes, getDownloadURL } from "./firebase.js";
import { compressImage } from "./photoUtils.js";

export function genId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

/* ════════════════ VOCABULARY ════════════════ */

export const CABLE_TYPES = [
  { id: "cat6",      label: "Cat6",       color: "#2563EB" },
  { id: "composite", label: "Composite",  color: "#7C3AED" },
  { id: "fiber",     label: "Fiber",      color: "#EA580C" },
  { id: "coax",      label: "Coax",       color: "#92400E" },
  { id: "power",     label: "18/2 Power", color: "#DC2626" },
  { id: "conduit",   label: "Conduit",    color: "#475569", dash: true },
  { id: "other",     label: "Other",      color: "#0F766E" },
];
export const CABLE = Object.fromEntries(CABLE_TYPES.map(c => [c.id, c]));

export const DEVICES = [
  { id: "cam",  code: "CAM", label: "Camera" },
  { id: "cr",   code: "CR",  label: "Card reader" },
  { id: "rex",  code: "REX", label: "REX" },
  { id: "dc",   code: "DC",  label: "Door contact" },
  { id: "lk",   code: "LK",  label: "Lock / strike" },
  { id: "int",  code: "INT", label: "Intercom" },
  { id: "kp",   code: "KP",  label: "Keypad" },
  { id: "pir",  code: "PIR", label: "Motion" },
  { id: "wap",  code: "WAP", label: "Wireless AP" },
  { id: "data", code: "D",   label: "Data drop" },
  { id: "jb",   code: "JB",  label: "J-box" },
  { id: "idf",  code: "IDF", label: "IDF / panel" },
];
export const DEVICE = Object.fromEntries(DEVICES.map(d => [d.id, d]));

export const ACTIONS = [
  { id: "add",      label: "New",      color: "#16A34A" },
  { id: "remove",   label: "Remove",   color: "#DC2626" },
  { id: "existing", label: "Existing", color: "#2563EB" },
];
export const ACTION = Object.fromEntries(ACTIONS.map(a => [a.id, a]));
export const RELOCATE_COLOR = "#EA580C";

export const PEN_COLORS = ["#DC2626", "#2563EB", "#16A34A", "#EA580C", "#111827"];

export const MARK_LABEL = {
  path: "Cable pathway", drop: "Device drop", pen: "Freehand", stamp: "Device", move: "Relocation",
  cloud: "Cloud", text: "Note", photo: "Photo pin",
};

export const STATUS = {
  pending:  { label: "Pending review", color: "#D97706" },
  accepted: { label: "Accepted",       color: "#16A34A" },
  rejected: { label: "Rejected",       color: "#DC2626" },
};

/* ════════════════ READING THE PROJECT ════════════════ */

const byIndex = (a, b) => (a.index ?? 0) - (b.index ?? 0);

export function allSets(project) {
  return Object.values(project?.drawings?.sets || {}).filter(s => s && s.id)
    .sort((a, b) => (b.uploadedAt || "").localeCompare(a.uploadedAt || ""));
}
export const currentSets = project => allSets(project).filter(s => s.status !== "superseded");
export const sheetsOf = set => Object.values(set?.sheets || {}).filter(Boolean).sort(byIndex);

/** One sheet's marks from the project, with this device's unsent changes laid over. */
export function marksForSheet(project, sheetId, outbox) {
  const saved = { ...((project?.drawings?.marks || {})[sheetId] || {}) };
  (outbox || []).forEach(it => {
    if (it.pid !== project?.id) return;
    const m = /^marks\/([^/]+)\/([^/]+)$/.exec(it.path);
    if (!m || m[1] !== sheetId) return;
    if (it.value == null) delete saved[m[2]];
    else saved[m[2]] = { ...it.value, _unsent: true };
  });
  return Object.values(saved).filter(x => x && x.id).sort((a, b) => (a.at || "").localeCompare(b.at || ""));
}

export function markCounts(project, sheetIds, outbox) {
  const out = { total: 0, pending: 0, accepted: 0, rejected: 0 };
  sheetIds.forEach(id => marksForSheet(project, id, outbox).forEach(m => {
    out.total++; out[m.status || "pending"] = (out[m.status || "pending"] || 0) + 1;
  }));
  return out;
}

export function whoAmI(myName) {
  return { name: myName || auth.currentUser?.displayName || auth.currentUser?.email || "Someone", uid: auth.currentUser?.uid || "" };
}

export function canDeleteMark(mark, me, canReview) {
  if (canReview) return true;
  const mine = (mark.byUid && mark.byUid === me.uid) || (!mark.byUid && mark.by === me.name);
  return mine && (mark.status || "pending") === "pending";
}

/* ════════════════ GEOMETRY ════════════════ */

const r5 = v => Math.round(v * 100000) / 100000;
export const roundPt = ([x, y]) => [r5(x), r5(y)];

/** Ramer–Douglas–Peucker: drop points that don't change the line's shape. */
export function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const sq = tol * tol;
  const segDist = (p, a, b) => {
    let x = a[0], y = a[1], dx = b[0] - x, dy = b[1] - y;
    if (dx || dy) {
      const t = ((p[0] - x) * dx + (p[1] - y) * dy) / (dx * dx + dy * dy);
      if (t > 1) { x = b[0]; y = b[1]; } else if (t > 0) { x += dx * t; y += dy * t; }
    }
    dx = p[0] - x; dy = p[1] - y; return dx * dx + dy * dy;
  };
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [f, l] = stack.pop();
    let max = 0, idx = 0;
    for (let i = f + 1; i < l; i++) { const d = segDist(pts[i], pts[f], pts[l]); if (d > max) { max = d; idx = i; } }
    if (max > sq) { keep[idx] = 1; stack.push([f, idx], [idx, l]); }
  }
  return pts.filter((_, i) => keep[i]);
}

/** Scalloped revision cloud around a rectangle, as a closed polyline (px). */
function cloudPolyline(x1, y1, x2, y2, bump) {
  const L = Math.min(x1, x2), R = Math.max(x1, x2), T = Math.min(y1, y2), B = Math.max(y1, y2);
  const corners = [[L, T], [R, T], [R, B], [L, B]];
  const out = [];
  for (let e = 0; e < 4; e++) {
    const a = corners[e], b = corners[(e + 1) % 4];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.round(len / (bump * 2)));
    const ux = (b[0] - a[0]) / len || 0, uy = (b[1] - a[1]) / len || 0;
    const nx = uy, ny = -ux;                      // outward normal (clockwise rect)
    const seg = len / n, rad = seg / 2;
    for (let i = 0; i < n; i++) {
      const cx = a[0] + ux * (seg * i + rad), cy = a[1] + uy * (seg * i + rad);
      for (let k = 0; k <= 8; k++) {
        const t = Math.PI - (Math.PI * k) / 8;     // half circle from start to end of the segment
        out.push([cx + ux * Math.cos(t) * rad + nx * Math.sin(t) * rad * 0.9, cy + uy * Math.cos(t) * rad + ny * Math.sin(t) * rad * 0.9]);
      }
    }
  }
  return out;
}

function arrowHead(from, to, size) {
  const ang = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const a1 = ang + Math.PI * 0.85, a2 = ang - Math.PI * 0.85;
  return [to, [to[0] + Math.cos(a1) * size, to[1] + Math.sin(a1) * size], [to[0] + Math.cos(a2) * size, to[1] + Math.sin(a2) * size]];
}

/** Approximate text width without a font (screen); export measures properly. */
export const approxTextWidth = (text, size, bold) => String(text || "").length * size * (bold ? 0.6 : 0.54);

/**
 * A mark → primitives in a w×h pixel space.
 *   { k: "poly", pts, closed, stroke, fill, width, dash }
 *   { k: "circle", c, r, stroke, fill, width, dash }
 *   { k: "text", at, text, size, color, bold, anchor: "middle"|"start", bg, bgStroke }
 */
export function markShapes(m, w, h, ctx = {}) {
  const P = ([x, y]) => [x * w, y * h];
  const u = w / 1000;                              // one "unit" = 0.1% of sheet width
  const out = [];
  const stamp = (c, deviceId, color, { ghost = false, label = "" } = {}) => {
    const r = 10.5 * u;
    const dev = DEVICE[deviceId] || { code: "?" };
    const fs = (dev.code.length > 2 ? 6.4 : dev.code.length > 1 ? 7.8 : 9) * u;
    out.push({ k: "circle", c, r, stroke: color, fill: ghost ? null : "#FFFFFF", width: 1.8 * u, dash: ghost ? [3 * u, 2 * u] : null });
    out.push({ k: "text", at: [c[0], c[1] + fs * 0.36], text: dev.code, size: fs, color: ghost ? "#64748B" : color, bold: true, anchor: "middle" });
    if (label) out.push({ k: "text", at: [c[0], c[1] + r + 9.5 * u], text: label, size: 7.6 * u, color, bold: true, anchor: "middle", bg: "#FFFFFF" });
    return r;
  };
  switch (m.type) {
    case "path": {
      const ct = CABLE[m.cable] || CABLE.other;
      const pts = (m.pts || []).map(P);
      out.push({ k: "poly", pts, stroke: ct.color, width: 2.6 * u, dash: ct.dash ? [9 * u, 5 * u] : null });
      const headIdx = m.head === 0 ? 0 : pts.length - 1;
      pts.forEach((p, i) => {
        if (i !== 0 && i !== pts.length - 1) return;
        if (m.head != null && i === headIdx && pts.length > 1) {
          // headend end: a square cap so you can see which way the run goes home
          const q = 4.2 * u;
          out.push({ k: "poly", pts: [[p[0] - q, p[1] - q], [p[0] + q, p[1] - q], [p[0] + q, p[1] + q], [p[0] - q, p[1] + q]], closed: true, fill: ct.color, stroke: "#FFFFFF", width: 0.8 * u });
        } else out.push({ k: "circle", c: p, r: 2.6 * u, fill: ct.color, stroke: null, width: 0 });
      });
      if (pts.length > 1) {
        // label at the middle of the longest leg
        let best = 0, bi = 0;
        for (let i = 0; i < pts.length - 1; i++) { const d = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]); if (d > best) { best = d; bi = i; } }
        const mid = [(pts[bi][0] + pts[bi + 1][0]) / 2, (pts[bi][1] + pts[bi + 1][1]) / 2];
        const n = ctx.drops?.[m.id] || 0;
        const txt = [n ? `${ct.label} ×${n + 1}` : ct.label, m.text].filter(Boolean).join(" · ");
        out.push({ k: "text", at: [mid[0], mid[1] - 4 * u], text: txt, size: 7.4 * u, color: ct.color, bold: true, anchor: "middle", bg: "#FFFFFF" });
      }
      break;
    }
    case "drop": {
      // one device's cable from the device to where it joins a trunk pathway
      const ct = CABLE[m.cable] || CABLE.other;
      const [dev, j] = [P(m.pts[0]), P(m.pts[1] || m.pts[0])];
      out.push({ k: "poly", pts: [dev, j], stroke: ct.color, width: 2 * u, dash: ct.dash ? [7 * u, 4 * u] : null });
      out.push({ k: "circle", c: j, r: 2.4 * u, fill: "#FFFFFF", stroke: ct.color, width: 1.4 * u });
      if (!m.deviceMarkId) {
        out.push({ k: "circle", c: dev, r: 3.4 * u, fill: ct.color, stroke: "#FFFFFF", width: 0.8 * u });
        if (m.text) out.push({ k: "text", at: [dev[0], dev[1] - 6.5 * u], text: m.text, size: 7.2 * u, color: ct.color, bold: true, anchor: "middle", bg: "#FFFFFF" });
      }
      break;
    }
    case "pen":
      out.push({ k: "poly", pts: (m.pts || []).map(P), stroke: m.color || PEN_COLORS[0], width: (m.size || 2.4) * u });
      break;
    case "stamp": {
      const c = P(m.pts[0]);
      const color = (ACTION[m.action] || ACTION.add).color;
      const r = stamp(c, m.device, color, { label: m.text });
      if (m.action === "remove") {
        const d = r * 1.25;
        out.push({ k: "poly", pts: [[c[0] - d, c[1] - d], [c[0] + d, c[1] + d]], stroke: color, width: 2.2 * u });
        out.push({ k: "poly", pts: [[c[0] + d, c[1] - d], [c[0] - d, c[1] + d]], stroke: color, width: 2.2 * u });
      }
      break;
    }
    case "move": {
      const a = P(m.pts[0]), b = P(m.pts[1] || m.pts[0]);
      const r = 10.5 * u;
      stamp(a, m.device, "#64748B", { ghost: true });
      const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const ux = (b[0] - a[0]) / d, uy = (b[1] - a[1]) / d;
      const s = [a[0] + ux * r * 1.15, a[1] + uy * r * 1.15], e = [b[0] - ux * r * 1.25, b[1] - uy * r * 1.25];
      if (d > r * 2.6) {
        out.push({ k: "poly", pts: [s, e], stroke: RELOCATE_COLOR, width: 2.2 * u, dash: [6 * u, 3.5 * u] });
        out.push({ k: "poly", pts: arrowHead(s, e, 7 * u), closed: true, fill: RELOCATE_COLOR, stroke: null, width: 0 });
      }
      stamp(b, m.device, RELOCATE_COLOR, { label: m.text });
      break;
    }
    case "cloud": {
      const [p1, p2] = [P(m.pts[0]), P(m.pts[1] || m.pts[0])];
      out.push({ k: "poly", pts: cloudPolyline(p1[0], p1[1], p2[0], p2[1], 7 * u), closed: true, stroke: m.color || PEN_COLORS[0], width: 2 * u });
      if (m.text) out.push({ k: "text", at: [Math.min(p1[0], p2[0]), Math.min(p1[1], p2[1]) - 10 * u], text: m.text, size: 8 * u, color: m.color || PEN_COLORS[0], bold: true, anchor: "start", bg: "#FFFFFF" });
      break;
    }
    case "text": {
      const c = P(m.pts[0]);
      const lines = String(m.text || "").split("\n").slice(0, 6);
      lines.forEach((ln, i) => out.push({ k: "text", at: [c[0], c[1] + i * 11 * u], text: ln, size: 8.6 * u, color: m.color || PEN_COLORS[0], bold: true, anchor: "start", bg: "#FFFDE7", bgStroke: m.color || PEN_COLORS[0] }));
      break;
    }
    case "photo": {
      const c = P(m.pts[0]);
      const r = 8.5 * u;
      out.push({ k: "circle", c, r, stroke: "#0F1E3C", fill: "#4BA53C", width: 1.6 * u });
      // little camera glyph
      out.push({ k: "poly", pts: [[c[0] - 4.2 * u, c[1] - 2.2 * u], [c[0] + 4.2 * u, c[1] - 2.2 * u], [c[0] + 4.2 * u, c[1] + 3.4 * u], [c[0] - 4.2 * u, c[1] + 3.4 * u]], closed: true, fill: "#FFFFFF", stroke: null, width: 0 });
      out.push({ k: "circle", c: [c[0], c[1] + 0.6 * u], r: 1.7 * u, fill: "#4BA53C", stroke: null, width: 0 });
      if (m.text) out.push({ k: "text", at: [c[0], c[1] + r + 9 * u], text: m.text, size: 7.4 * u, color: "#0F1E3C", bold: true, anchor: "middle", bg: "#FFFFFF" });
      break;
    }
    default: break;
  }
  return out;
}

/** Distance (px) from a screen-space point to a mark, for tap-to-select. */
export function markDistance(m, w, h, p) {
  let best = Infinity;
  const segD = (q, a, b) => {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const t = dx || dy ? Math.max(0, Math.min(1, ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / (dx * dx + dy * dy))) : 0;
    return Math.hypot(q[0] - (a[0] + dx * t), q[1] - (a[1] + dy * t));
  };
  markShapes(m, w, h).forEach(s => {
    if (s.k === "circle") best = Math.min(best, Math.max(0, Math.hypot(p[0] - s.c[0], p[1] - s.c[1]) - s.r));
    else if (s.k === "poly") for (let i = 0; i < s.pts.length - 1; i++) best = Math.min(best, segD(p, s.pts[i], s.pts[i + 1]));
    else if (s.k === "text") {
      const tw = approxTextWidth(s.text, s.size, s.bold);
      const x0 = s.anchor === "middle" ? s.at[0] - tw / 2 : s.at[0], y0 = s.at[1] - s.size;
      const dx = Math.max(x0 - p[0], 0, p[0] - (x0 + tw)), dy = Math.max(y0 - p[1], 0, p[1] - s.at[1]);
      best = Math.min(best, Math.hypot(dx, dy));
    }
  });
  return best;
}

/** Normalized center of a mark (for "show me this mark"). */
export function markCenter(m) {
  const pts = m.pts || [];
  if (!pts.length) return [0.5, 0.5];
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
}

/* ── trunk lines ──────────────────────────────────────────────
   A pathway can carry several devices. The first device sits at the far
   end; each extra device is a "drop" mark: a short line from the device to
   the nearest point on the trunk. A device's run home = its drop + the
   trunk from the join point to the headend end (m.head: 0 first, 1 last). */

/** Nearest point on a polyline (any units). → { pt, seg } */
export function nearestOnPolyline(pts, p) {
  let best = { d: Infinity, pt: pts[0], seg: 0 };
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1], dx = b[0] - a[0], dy = b[1] - a[1];
    const t = dx || dy ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy))) : 0;
    const q = [a[0] + dx * t, a[1] + dy * t];
    const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
    if (d < best.d) best = { d, pt: q, seg: i };
  }
  return best;
}

/** Normalized polyline of one device's whole run back to the headend. */
export function runPolyline(mark, marks) {
  if (mark.type === "path") return mark.pts || [];
  const drop = mark.type === "drop" ? mark : marks.find(x => x.type === "drop" && x.deviceMarkId === mark.id);
  if (!drop) {
    const trunk = mark.type === "stamp" && marks.find(x => x.type === "path" && x.originMarkId === mark.id);
    return trunk ? trunk.pts || [] : null;
  }
  const trunk = marks.find(x => x.id === drop.trunkId);
  if (!trunk) return drop.pts;
  const tp = trunk.pts || [];
  const seg = Math.max(0, Math.min(tp.length - 2, drop.seg || 0));
  const home = trunk.head === 0 ? tp.slice(0, seg + 1).reverse() : tp.slice(seg + 1);
  return [drop.pts[0], drop.pts[1], ...home];
}

/** { trunkId: number of drops } for a sheet's marks. */
export function dropCounts(marks) {
  const out = {};
  marks.forEach(m => { if (m.type === "drop" && m.trunkId) out[m.trunkId] = (out[m.trunkId] || 0) + 1; });
  return out;
}

/** "CAM-12" → "CAM-13"; leaves tags without a trailing number alone. */
export function nextTag(tag) {
  const m = /^(.*?)(\d+)(\D*)$/.exec(String(tag || ""));
  if (!m) return tag;
  const n = String(parseInt(m[2], 10) + 1).padStart(m[2].length, "0");
  return m[1] + n + m[3];
}

/* ════════════════ OUTBOX (offline-safe writes) ════════════════
   Every drawing write is queued on the phone first, then sent. A tech in an
   IDF room with no signal keeps redlining; the marks show (flagged unsent)
   and go up when the phone reconnects. App registers the writer. */

const OUTBOX_KEY = "fwt-drawings-outbox";
let outbox = (() => { try { return JSON.parse(localStorage.getItem(OUTBOX_KEY) || "[]"); } catch { return []; } })();
const subs = new Set();
let writer = null;
let flushing = false;
let retryTimer = null;

function saveOutbox() {
  try { localStorage.setItem(OUTBOX_KEY, JSON.stringify(outbox)); } catch { /* storage full / private mode — still in memory */ }
  subs.forEach(fn => fn());
}

export function registerDrawingWriter(fn) {
  const first = !writer;
  writer = fn;
  if (first && outbox.length) setTimeout(flushOutbox, 1500);
}

/** Queue a write of `value` at drawings/{path} on project pid, then try to send it. */
export function writeDrawing(pid, path, value) {
  const at = new Date().toISOString() + Math.random().toString(36).slice(2, 5);
  const key = `${pid}|${path}`;
  outbox = [...outbox.filter(x => x.key !== key), { key, pid, path, value: value === undefined ? null : value, at }];
  saveOutbox();
  return flushOutbox();
}

export async function flushOutbox() {
  if (flushing || !writer || !outbox.length) return;
  flushing = true;
  try {
    // Keep draining: writes queued while this loop runs are sent too.
    while (outbox.length) {
      const item = outbox[0];
      try {
        await writer(item.pid, item.path, item.value);
        outbox = outbox.filter(x => !(x.key === item.key && x.at === item.at));
        saveOutbox();
      } catch {
        clearTimeout(retryTimer);
        retryTimer = setTimeout(flushOutbox, 20000);
        break;                                   // offline: try again later, in order
      }
    }
  } finally { flushing = false; }
}

if (typeof window !== "undefined") {
  window.addEventListener("online", () => setTimeout(flushOutbox, 800));
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") flushOutbox(); });
}

const getOutbox = () => outbox;
const subscribe = fn => { subs.add(fn); return () => subs.delete(fn); };
export function useDrawingOutbox() { return useSyncExternalStore(subscribe, getOutbox, getOutbox); }

/* ════════════════ STORAGE ════════════════ */

const IMMUTABLE = "public, max-age=31536000, immutable";

async function upload(path, blob, contentType, cacheControl) {
  const ref = storageRef(storage, path);
  await uploadBytes(ref, blob, { contentType, ...(cacheControl ? { cacheControl } : {}) });
  return getDownloadURL(ref);
}

export async function deleteSetFiles(pid, set) {
  try {
    const { deleteObject } = await import("firebase/storage");
    const paths = [`projects/${pid}/drawings/${set.id}/original.pdf`];
    sheetsOf(set).forEach(s => ["t", "v", "h"].forEach(k => paths.push(`projects/${pid}/drawings/${set.id}/${s.id}_${k}.webp`)));
    await Promise.all(paths.map(p => deleteObject(storageRef(storage, p)).catch(() => {})));
  } catch { /* storage rules may not allow deletes — the files are just orphaned */ }
}

/** Compress and upload a photo for a photo pin. */
export async function uploadPinPhoto(pid, markId, file) {
  const blob = await compressImage(file);
  return upload(`projects/${pid}/drawings/photos/${markId}.jpg`, blob, "image/jpeg", IMMUTABLE);
}

/* ════════════════ PDF → SHEETS (desktop, at upload) ════════════════ */

const HI_EDGE = 4800, HI_PIXELS = 16e6, VIEW_EDGE = 2000, THUMB_EDGE = 420;

async function loadPdfjs() {
  if (!Promise.withResolvers) {
    Promise.withResolvers = function () { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
  }
  const pdfjs = await import("pdfjs-dist");
  const workerUrl = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  return pdfjs;
}

function canvasBlob(canvas, quality = 0.84) {
  return new Promise(res => canvas.toBlob(b => {
    if (b && b.type === "image/webp") res(b);
    else canvas.toBlob(j => res(j), "image/jpeg", 0.88);   // browsers that can't write WebP
  }, "image/webp", quality));
}

function scaledCopy(src, edge) {
  const s = Math.min(1, edge / Math.max(src.width, src.height));
  const c = document.createElement("canvas");
  c.width = Math.round(src.width * s); c.height = Math.round(src.height * s);
  const ctx = c.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

const SHEET_NO = /^[A-Z]{1,4}[-.]?\d{1,4}(?:\.\d{1,3})?[A-Z]?$/;

/** Best guess at the sheet number from the title block (bottom-right). */
export function guessSheetLabel(items, vw, vh) {
  let best = null;
  items.forEach(it => {
    const txt = String(it.str || "").trim().toUpperCase();
    if (!SHEET_NO.test(txt) || !/\d/.test(txt)) return;
    const inBlock = (it.x > vw * 0.62 && it.y > vh * 0.6) || it.x > vw * 0.84;
    if (!inBlock) return;
    const score = it.size * (it.x / vw + it.y / vh);
    if (!best || score > best.score) best = { txt, score };
  });
  return best?.txt || "";
}

/**
 * Render every page of a drawing PDF to sheet images and upload them.
 * Runs in the uploading browser (desktop). onProgress({ step, page, pages }).
 * Returns { pageCount, sheets: { [id]: sheet } } — upload the original separately.
 */
export async function processDrawingPdf(file, { pid, setId, onProgress }) {
  const pdfjs = await loadPdfjs();
  const data = new Uint8Array(await file.arrayBuffer());
  const doc = await pdfjs.getDocument({ data, isEvalSupported: false }).promise;
  const pages = doc.numPages;
  let labels = null;
  try { labels = await doc.getPageLabels(); } catch { /* none */ }
  const usefulLabels = labels && labels.some(l => l && !/^\d+$/.test(l)) ? labels : null;
  const sheets = {};
  for (let i = 1; i <= pages; i++) {
    onProgress?.({ step: "render", page: i, pages });
    const page = await doc.getPage(i);
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(HI_EDGE / Math.max(base.width, base.height), Math.sqrt(HI_PIXELS / (base.width * base.height)));
    const vp = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(vp.width); canvas.height = Math.floor(vp.height);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#FFFFFF"; ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp, background: "#FFFFFF" }).promise;

    let label = usefulLabels?.[i - 1] || "";
    if (!label) {
      try {
        const tc = await page.getTextContent();
        const items = tc.items.map(it => {
          const t = pdfjs.Util.transform(base.transform, it.transform);
          return { str: it.str, x: t[4], y: t[5], size: Math.hypot(t[2], t[3]) };
        });
        label = guessSheetLabel(items, base.width, base.height);
      } catch { /* scanned sheet: no text */ }
    }

    const id = genId();
    onProgress?.({ step: "upload", page: i, pages });
    const hiBlob = await canvasBlob(canvas, 0.8);
    const viewBlob = await canvasBlob(scaledCopy(canvas, VIEW_EDGE), 0.84);
    const thumbBlob = await canvasBlob(scaledCopy(canvas, THUMB_EDGE), 0.8);
    const dir = `projects/${pid}/drawings/${setId}`;
    const [hiUrl, viewUrl, thumbUrl] = await Promise.all([
      upload(`${dir}/${id}_h.webp`, hiBlob, hiBlob.type, IMMUTABLE),
      upload(`${dir}/${id}_v.webp`, viewBlob, viewBlob.type, IMMUTABLE),
      upload(`${dir}/${id}_t.webp`, thumbBlob, thumbBlob.type, IMMUTABLE),
    ]);
    sheets[id] = {
      id, index: i - 1, label: label || `Sheet ${i}`, title: "",
      w: canvas.width, h: canvas.height,
      pw: r5(base.width), ph: r5(base.height),
      tf: base.transform.map(r5), rot: page.rotate || 0,
      hiUrl, viewUrl, thumbUrl,
    };
    canvas.width = canvas.height = 0;            // release the big bitmap now
    page.cleanup();
  }
  await doc.destroy();
  return { pageCount: pages, sheets };
}

/** Upload the original PDF (kept for vector export). Failure is survivable. */
export async function uploadOriginalPdf(pid, setId, file) {
  return upload(`projects/${pid}/drawings/${setId}/original.pdf`, file, "application/pdf");
}

/* ════════════════ REVISIONS ════════════════ */

/**
 * Bring redlines from a superseded set onto a new revision, matching sheets
 * by label (falling back to page position). Rejected marks stay behind.
 * Returns { [newSheetId]: { [markId]: mark } } and how many carried.
 */
export function carryForward(project, oldSet, newSheets) {
  const oldSheets = sheetsOf(oldSet);
  const byLabel = new Map(newSheets.map(s => [String(s.label || "").toUpperCase(), s]));
  const byIdx = new Map(newSheets.map(s => [s.index, s]));
  const out = {}; let count = 0;
  oldSheets.forEach(os => {
    const target = byLabel.get(String(os.label || "").toUpperCase()) || byIdx.get(os.index);
    if (!target) return;
    const keep = marksForSheet(project, os.id, []).filter(m => m.status !== "rejected");
    const newId = new Map(keep.map(m => [m.id, genId()]));
    keep.forEach(m => {
      const id = newId.get(m.id);
      const { _unsent, ...clean } = m;
      const links = {};
      if (clean.trunkId) links.trunkId = newId.get(clean.trunkId) || null;
      if (clean.deviceMarkId) links.deviceMarkId = newId.get(clean.deviceMarkId) || null;
      if (clean.originMarkId) links.originMarkId = newId.get(clean.originMarkId) || null;
      (out[target.id] = out[target.id] || {})[id] = { ...clean, ...links, id, sheetId: target.id, carriedFrom: `${oldSet.rev || oldSet.name}:${os.label}` };
      count++;
    });
  });
  return { marks: out, count };
}

/* ════════════════ EXPORT (office) ════════════════ */

const hex = c => {
  const v = String(c || "#000").replace("#", "");
  const n = parseInt(v.length === 3 ? v.split("").map(x => x + x).join("") : v, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};
const winAnsi = s => String(s || "").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, "-").replace(/·/g, "-").replace(/×/g, "x").replace(/[^\x20-\x7E]/g, "");

function invert(tf) {
  const [a, b, c, d, e, f] = tf;
  const det = a * d - b * c;
  return (vx, vy) => [(d * (vx - e) - c * (vy - f)) / det, (-b * (vx - e) + a * (vy - f)) / det];
}

/** Fetch the stored original PDF. Throws when the browser can't (no CORS on the bucket). */
export async function fetchOriginalPdf(set) {
  if (!set.pdfUrl) throw new Error("no original");
  const r = await fetch(set.pdfUrl);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}

/**
 * Draw the chosen redlines onto the original PDF.
 * @param pdfBytes   original PDF bytes
 * @param set        drawing set
 * @param marksBySheet { sheetId: [mark] } already filtered
 * @param stamp      header text for marked pages
 * @returns Uint8Array of the new PDF
 */
export async function exportRedlinePdf(pdfBytes, set, marksBySheet, stamp) {
  const { PDFDocument, StandardFonts, rgb, degrees } = await import("pdf-lib");
  const pdf = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const pages = pdf.getPages();
  const C = c => rgb(...hex(c));
  let drawn = 0;

  sheetsOf(set).forEach(sheet => {
    const marks = marksBySheet[sheet.id] || [];
    const page = pages[sheet.index];
    if (!marks.length || !page) return;
    const w = sheet.pw, h = sheet.ph;
    const toPdf = invert(sheet.tf);
    const o = toPdf(0, 0), xa = toPdf(1, 0);
    const ang = Math.atan2(xa[1] - o[1], xa[0] - o[0]) * 180 / Math.PI;   // text direction on this page
    const pathOf = (pts, closed) => pts.map((p, i) => { const q = toPdf(p[0], p[1]); return `${i ? "L" : "M"}${q[0].toFixed(2)} ${(-q[1]).toFixed(2)}`; }).join(" ") + (closed ? " Z" : "");
    const text = (s, at, size, color, isBold, anchor, bg, bgStroke) => {
      const f = isBold ? bold : font;
      const t = winAnsi(s);
      if (!t) return;
      const tw = f.widthOfTextAtSize(t, size);
      const x0 = anchor === "middle" ? at[0] - tw / 2 : at[0];
      if (bg) {
        const pad = size * 0.25;
        const box = [[x0 - pad, at[1] - size * 0.92], [x0 + tw + pad, at[1] - size * 0.92], [x0 + tw + pad, at[1] + size * 0.3], [x0 - pad, at[1] + size * 0.3]];
        page.drawSvgPath(pathOf(box, true), { x: 0, y: 0, color: C(bg), ...(bgStroke ? { borderColor: C(bgStroke), borderWidth: size * 0.08 } : {}) });
      }
      const q = toPdf(x0, at[1]);
      page.drawText(t, { x: q[0], y: q[1], size, font: f, color: C(color), rotate: degrees(ang) });
    };

    const ctx = { drops: dropCounts(marks) };
    marks.forEach(m => {
      markShapes(m, w, h, ctx).forEach(s => {
        if (s.k === "poly") {
          if (s.pts.length < 2) return;
          page.drawSvgPath(pathOf(s.pts, s.closed), {
            x: 0, y: 0,
            ...(s.fill ? { color: C(s.fill) } : {}),
            ...(s.stroke ? { borderColor: C(s.stroke), borderWidth: s.width } : {}),
            ...(s.dash ? { borderDashArray: s.dash } : {}),
          });
        } else if (s.k === "circle") {
          const q = toPdf(s.c[0], s.c[1]);
          page.drawCircle({
            x: q[0], y: q[1], size: s.r,
            ...(s.fill ? { color: C(s.fill) } : {}),
            ...(s.stroke ? { borderColor: C(s.stroke), borderWidth: s.width } : {}),
            ...(s.dash ? { borderDashArray: s.dash } : {}),
          });
        } else if (s.k === "text") {
          text(s.text, s.at, s.size, s.color, s.bold, s.anchor, s.bg, s.bgStroke);
        }
      });
      drawn++;
    });
    if (stamp) {
      const u = w / 1000;
      text(stamp, [12 * u, 18 * u], 9 * u, "#DC2626", true, "start", "#FFFFFF", "#DC2626");
    }
  });
  pdf.setTitle(`${set.name || "Drawings"} ${set.rev || ""} redlines`.trim());
  pdf.setProducer("FWT Workspaces");
  const bytes = await pdf.save();
  return { bytes, drawn };
}

/** Preload every sheet image so the set opens with no signal. */
export function cacheSetForOffline(sets, onProgress) {
  const urls = [];
  sets.forEach(s => sheetsOf(s).forEach(sh => { [sh.thumbUrl, sh.viewUrl, sh.hiUrl].forEach(u => u && urls.push(u)); }));
  let done = 0;
  return Promise.all(urls.map(u => new Promise(res => {
    const img = new Image();
    img.onload = img.onerror = () => { done++; onProgress?.(done, urls.length); res(); };
    img.src = u;
  }))).then(() => urls.length);
}

export function fmtWhen(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d)) return "";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" }) + " " + d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}
