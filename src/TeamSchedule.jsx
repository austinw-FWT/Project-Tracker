/**
 * TeamSchedule.jsx — weekly crew grid (Team Schedule tab).
 *
 * Data shape is unchanged: schedule[dateIso][memberName] = [entry, ...]
 *   { type: "project", id }   — an app project
 *   { type: "note", text }    — a write-in (shop, PTO, service call…)
 * so Field Mode, Today and Project Planning keep reading it as before.
 *
 * What's new vs. the old native <select>:
 *   - Job picker popover: search, Active tab (grouped by board phase, recent
 *     jobs on top), Warranty tab, one-tap write-ins.
 *   - Copy last week (fills only empty slots, jobs only — PTO doesn't repeat).
 *   - » on a chip repeats it through the rest of the week for that person.
 *   - Weekend columns hidden unless toggled on or already booked.
 *   - "Open" row per day + "This week by job" crew-day summary.
 */
import { useState, useEffect, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { scheduleEntries } from "./db.js";
import { localIso } from "./projectSchedule.js";
import { projectWarranty } from "./warranty.js";

const QUICK_WRITE_INS = ["Shop", "PTO", "Sick", "Holiday", "Service call", "Training"];
const NO_REPEAT = new Set(["pto", "sick", "holiday"]); // never carried by Copy last week
const RECENT_DAYS = 21;

const C = {
  panel: "#0F2444", deep: "#0A192F", deeper: "#001528", line: "#1A3050",
  green: "#69BE28", greenSoft: "#82CC4A", amber: "#f0a93b", muted: "#64748b", dim: "#475569", text: "#e2e8f0",
};

const projLabel = p => `${p.jobNumber ? "#" + p.jobNumber + " " : ""}${p.name}`;
const sameEntry = (a, b) => a.type === b.type && (a.type === "project" ? a.id === b.id : (a.text || "").toLowerCase() === (b.text || "").toLowerCase());

function weekDates(offset) {
  const now = new Date(); const dow = now.getDay();
  const mon = new Date(now); mon.setDate(now.getDate() - (dow === 0 ? 6 : dow - 1) + offset * 7);
  return Array.from({ length: 7 }, (_, i) => { const x = new Date(mon); x.setDate(mon.getDate() + i); return localIso(x); });
}
const shiftIso = (iso, days) => { const d = new Date(iso + "T12:00:00"); d.setDate(d.getDate() + days); return localIso(d); };
const fmt = ds => new Date(ds + "T00:00:00").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });

export default function TeamSchedule({ schedule, teamRoster, projects, phases, onUpdate }) {
  const [wo, setWo] = useState(0);
  const [showWeekend, setShowWeekend] = useState(false);
  const [picker, setPicker] = useState(null); // { member, date, rect }

  const allDates = weekDates(wo);
  const today = localIso(new Date());
  const weekendBooked = allDates.slice(5).some(d => Object.values(schedule[d] || {}).some(r => scheduleEntries(r).length));
  const dates = showWeekend || weekendBooked ? allDates : allDates.slice(0, 5);

  const byId = useMemo(() => { const m = {}; (projects || []).forEach(p => { m[p.id] = p; }); return m; }, [projects]);

  /* Write one or more member-days. `edits`: [{ date, member, entries }] */
  function commit(edits) {
    const next = { ...schedule };
    const changed = new Set();
    edits.forEach(({ date, member, entries }) => {
      const day = { ...(next[date] || {}) };
      if (entries.length) day[member] = entries; else delete day[member];
      next[date] = day; changed.add(date);
    });
    if (changed.size) onUpdate(next, [...changed]);
  }
  const cell = (d, name) => scheduleEntries(schedule[d]?.[name]);

  function addEntry(member, date, entry) {
    const cur = cell(date, member);
    if (cur.some(e => sameEntry(e, entry))) return;
    commit([{ date, member, entries: [...cur, entry] }]);
  }
  function removeAt(member, date, i) { commit([{ date, member, entries: cell(date, member).filter((_, x) => x !== i) }]); }

  /* » — repeat an entry on this person's later days this week (visible columns only). */
  function fillRest(member, date, entry) {
    const edits = dates.filter(d => d > date).map(d => {
      const cur = cell(d, member);
      return cur.some(e => sameEntry(e, entry)) ? null : { date: d, member, entries: [...cur, entry] };
    }).filter(Boolean);
    commit(edits);
  }

  /* Copy last week: empty slots only, jobs only (skips removed + warranty-moved jobs and PTO-type notes). */
  function copyLastWeek() {
    const edits = [];
    allDates.forEach(d => {
      const prev = shiftIso(d, -7);
      teamRoster.forEach(m => {
        if (cell(d, m.name).length) return;
        const carry = cell(prev, m.name).filter(e =>
          e.type === "project" ? byId[e.id] && !byId[e.id].movedToWarranty : !NO_REPEAT.has((e.text || "").trim().toLowerCase()));
        if (carry.length) edits.push({ date: d, member: m.name, entries: carry });
      });
    });
    if (!edits.length) { alert("Nothing to copy — last week was empty, or every slot this week is already filled."); return; }
    if (!confirm(`Copy last week into ${edits.length} empty slot${edits.length === 1 ? "" : "s"} this week?\n\nFilled slots are left alone. PTO, sick, holiday and warranty-moved jobs don't carry over.`)) return;
    commit(edits);
  }
  function clearWeek() {
    const edits = [];
    allDates.forEach(d => teamRoster.forEach(m => { if (cell(d, m.name).length) edits.push({ date: d, member: m.name, entries: [] }); }));
    if (!edits.length) return;
    if (!confirm(`Clear all ${edits.length} assignments for ${fmt(allDates[0])} – ${fmt(allDates[6])}?`)) return;
    commit(edits);
  }

  /* Jobs this team worked recently (relative to the week on screen) — float to the top of the picker. */
  const recentIds = useMemo(() => {
    const from = shiftIso(allDates[0], -RECENT_DAYS), to = allDates[6];
    const count = {};
    Object.entries(schedule || {}).forEach(([d, day]) => {
      if (d < from || d > to) return;
      Object.values(day || {}).forEach(raw => scheduleEntries(raw).forEach(e => { if (e.type === "project") count[e.id] = (count[e.id] || 0) + 1; }));
    });
    return Object.keys(count).filter(id => byId[id] && !byId[id].movedToWarranty).sort((a, b) => count[b] - count[a]).slice(0, 6);
  }, [schedule, allDates[0], byId]);

  /* Weekly summary */
  const summary = useMemo(() => {
    const jobs = {}; const open = {};
    dates.forEach(d => {
      open[d] = teamRoster.filter(m => !cell(d, m.name).length).length;
      teamRoster.forEach(m => cell(d, m.name).forEach(e => {
        if (e.type !== "project") return;
        const j = jobs[e.id] || (jobs[e.id] = { id: e.id, days: 0, crew: new Set() });
        j.days++; j.crew.add(m.name);
      }));
    });
    return { jobs: Object.values(jobs).sort((a, b) => b.days - a.days), open };
  }, [schedule, dates.join(), teamRoster]);

  const btn = (on) => ({ padding: "6px 12px", borderRadius: 8, border: `1px solid ${C.line}`, background: on ? C.green : C.panel, color: on ? "#fff" : "#94a3b8", fontSize: 12, fontWeight: 600, cursor: "pointer", fontFamily: "inherit" });

  return (<div style={{ padding: "20px 24px" }}>
    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16, gap: 12, flexWrap: "wrap" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <button onClick={() => setWo(w => w - 1)} style={btn(false)}>←</button>
        <span style={{ fontSize: 15, fontWeight: 700, color: "#fff", fontFamily: "'Outfit',sans-serif" }}>{fmt(allDates[0])} — {fmt(allDates[6])}</span>
        <button onClick={() => setWo(w => w + 1)} style={btn(false)}>→</button>
        <button onClick={() => setWo(0)} style={btn(wo === 0)}>This Week</button>
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <button onClick={copyLastWeek} title="Fill empty slots with last week's jobs" style={btn(false)}>⧉ Copy last week</button>
        <button onClick={() => setShowWeekend(s => !s)} disabled={weekendBooked} title={weekendBooked ? "Weekend has bookings, so it stays visible" : ""} style={{ ...btn(showWeekend || weekendBooked), opacity: weekendBooked ? 0.6 : 1 }}>{showWeekend || weekendBooked ? "Hide weekend" : "Show weekend"}</button>
        <button onClick={clearWeek} style={{ ...btn(false), color: "#f87171" }}>Clear week</button>
      </div>
    </div>

    {teamRoster.length === 0 ? <div style={{ textAlign: "center", padding: 48, color: "#334155" }}>Add team members first.</div> : (<>
      <div style={{ overflowX: "auto" }}>
        <div style={{ display: "grid", gridTemplateColumns: `160px repeat(${dates.length}, minmax(130px, 1fr))`, gap: 1, minWidth: 160 + dates.length * 130 }}>
          <div style={{ padding: "10px 12px", background: C.panel, fontSize: 11, fontWeight: 700, color: C.muted, textTransform: "uppercase" }}>Team Member</div>
          {dates.map(d => <div key={d} style={{ padding: "10px 8px", background: d === today ? "#69BE2822" : C.panel, textAlign: "center", fontSize: 11, fontWeight: 600, color: d === today ? C.greenSoft : "#94a3b8" }}>{fmt(d)}</div>)}

          {teamRoster.map(member => [
            <div key={`n-${member.id}`} style={{ padding: "10px 12px", background: C.deeper, display: "flex", flexDirection: "column", justifyContent: "center", borderBottom: `1px solid ${C.line}` }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: C.text }}>{member.name}</div>
              {member.role && <div style={{ fontSize: 10, color: C.dim }}>{member.role}</div>}
            </div>,
            ...dates.map(d => (
              <div key={`${member.id}-${d}`} style={{ padding: "5px 4px", background: d === today ? "#69BE2808" : C.deep, borderBottom: `1px solid ${C.line}` }}>
                <Cell entries={cell(d, member.name)} byId={byId} canFill={dates.some(x => x > d)}
                  onRemove={i => removeAt(member.name, d, i)}
                  onFill={e => fillRest(member.name, d, e)}
                  onOpenPicker={rect => setPicker({ member: member.name, date: d, rect })} />
              </div>
            )),
          ])}

          <div style={{ padding: "8px 12px", background: C.panel, fontSize: 11, fontWeight: 700, color: C.muted, textTransform: "uppercase" }}>Open</div>
          {dates.map(d => { const n = summary.open[d]; const wkd = new Date(d + "T12:00:00").getDay() % 6 !== 0;
            return <div key={`o-${d}`} style={{ padding: "8px", background: C.panel, textAlign: "center", fontSize: 11.5, fontWeight: 700, color: n && wkd ? C.amber : C.dim }}>{n ? `${n} unassigned` : "All set ✓"}</div>; })}
        </div>
      </div>

      {summary.jobs.length > 0 && (
        <div style={{ marginTop: 18, background: C.panel, border: `1px solid ${C.line}`, borderRadius: 10, padding: "12px 14px" }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: C.muted, textTransform: "uppercase", marginBottom: 8 }}>This week by job</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
            {summary.jobs.map(j => { const p = byId[j.id];
              return <div key={j.id} style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 12 }}>
                <span style={{ minWidth: 70, fontWeight: 800, color: C.greenSoft }}>{j.days} crew-day{j.days === 1 ? "" : "s"}</span>
                <span style={{ color: C.text, fontWeight: 600 }}>{p ? projLabel(p) : "(removed project)"}</span>
                {p?.movedToWarranty && <WtyTag />}
                <span style={{ color: C.dim, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>— {[...j.crew].join(", ")}</span>
              </div>; })}
          </div>
        </div>
      )}
    </>)}

    {picker && createPortal(
      <JobPicker anchor={picker.rect} projects={projects || []} phases={phases || []} recentIds={recentIds}
        taken={cell(picker.date, picker.member)}
        title={`${picker.member} · ${fmt(picker.date)}`}
        onPick={entry => addEntry(picker.member, picker.date, entry)}
        onClose={() => setPicker(null)} />, document.body)}
  </div>);
}

function WtyTag() {
  return <span style={{ fontSize: 8.5, fontWeight: 800, padding: "1px 4px", borderRadius: 4, background: "#3b82f622", color: "#60a5fa", letterSpacing: "0.04em", flexShrink: 0 }}>WTY</span>;
}

/** One member-day: assignment chips + "+ Assign" button. */
function Cell({ entries, byId, canFill, onRemove, onFill, onOpenPicker }) {
  const [hover, setHover] = useState(-1);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
      {entries.map((e, i) => {
        const p = e.type === "project" ? byId[e.id] : null;
        const isNote = e.type === "note";
        const label = isNote ? e.text : p ? projLabel(p) : "(removed project)";
        return (
          <div key={i} title={label} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(-1)}
            style={{ display: "flex", alignItems: "center", gap: 4, padding: "3px 6px", borderRadius: 6, background: isNote ? "#f59e0b14" : "#69BE2814", border: `1px solid ${isNote ? "#f59e0b33" : "#69BE2833"}` }}>
            <span style={{ flex: 1, fontSize: 10.5, fontWeight: 600, color: isNote ? C.amber : C.greenSoft, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontStyle: isNote ? "italic" : "normal" }}>{isNote ? "✏ " : ""}{label}</span>
            {p?.movedToWarranty && <WtyTag />}
            {canFill && hover === i && <button title="Repeat through the rest of the week" onClick={() => onFill(e)} style={{ background: "none", border: "none", color: C.greenSoft, cursor: "pointer", fontSize: 12, padding: 0, lineHeight: 1, fontWeight: 800 }}>»</button>}
            <button title="Remove" onClick={() => onRemove(i)} style={{ background: "none", border: "none", color: C.dim, cursor: "pointer", fontSize: 11, padding: 0, lineHeight: 1 }}>×</button>
          </div>
        );
      })}
      <button onClick={ev => onOpenPicker(ev.currentTarget.getBoundingClientRect())}
        style={{ width: "100%", padding: "4px 6px", borderRadius: 6, border: `1px dashed ${C.line}`, background: "transparent", color: C.dim, fontSize: 10.5, fontFamily: "'DM Sans',sans-serif", cursor: "pointer", textAlign: "left" }}>
        {entries.length ? "+ add" : "— Off — "}<span style={{ float: "right", opacity: 0.6 }}>＋</span>
      </button>
    </div>
  );
}

/**
 * Popover job picker. Active jobs by default, grouped Recent → board phases.
 * Warranty jobs live behind their own tab; a search looks in both.
 */
function JobPicker({ anchor, projects, phases, recentIds, taken, title, onPick, onClose }) {
  const [tab, setTab] = useState("active");
  const [q, setQ] = useState("");
  const [cursor, setCursor] = useState(0);
  const [writeIn, setWriteIn] = useState(false);
  const boxRef = useRef(null);
  const inputRef = useRef(null);

  useEffect(() => { inputRef.current?.focus(); }, [writeIn]);
  useEffect(() => {
    const down = e => { if (boxRef.current && !boxRef.current.contains(e.target)) onClose(); };
    const scroll = e => { if (boxRef.current && !boxRef.current.contains(e.target)) onClose(); };
    document.addEventListener("mousedown", down);
    window.addEventListener("scroll", scroll, true);
    return () => { document.removeEventListener("mousedown", down); window.removeEventListener("scroll", scroll, true); };
  }, [onClose]);
  useEffect(() => { setCursor(0); }, [q, tab]);

  const takenIds = new Set(taken.filter(e => e.type === "project").map(e => e.id));
  const avail = projects.filter(p => !takenIds.has(p.id));
  const active = avail.filter(p => !p.movedToWarranty);
  const warranty = avail.filter(p => p.movedToWarranty).map(p => ({ p, w: projectWarranty(p) }))
    .sort((a, b) => (a.w.status === "expired") - (b.w.status === "expired") || a.p.name.localeCompare(b.p.name));
  const byName = (a, b) => (a.jobNumber || "").localeCompare(b.jobNumber || "") || a.name.localeCompare(b.name);

  const needle = q.trim().toLowerCase();
  const match = p => !needle || [p.name, p.customer, p.jobNumber, p.siteAddress].some(v => (v || "").toLowerCase().includes(needle));

  // Build groups: [{ label, color?, items: [{ p, expired? }] }]
  let groups = [];
  if (needle) {
    const a = active.filter(match).sort(byName);
    const w = warranty.filter(x => match(x.p));
    if (a.length) groups.push({ label: "Active", items: a.map(p => ({ p })) });
    if (w.length) groups.push({ label: "Warranty", items: w.map(x => ({ p: x.p, expired: x.w.status === "expired" })) });
  } else if (tab === "active") {
    const recent = recentIds.map(id => active.find(p => p.id === id)).filter(Boolean);
    if (recent.length) groups.push({ label: "Recent on this team", items: recent.map(p => ({ p })) });
    const phaseIds = new Set(phases.map(ph => ph.id));
    phases.forEach(ph => { const pp = active.filter(p => p.phaseId === ph.id).sort(byName); if (pp.length) groups.push({ label: ph.name, color: ph.color, items: pp.map(p => ({ p })) }); });
    const orphan = active.filter(p => !phaseIds.has(p.phaseId)).sort(byName);
    if (orphan.length) groups.push({ label: "No phase", items: orphan.map(p => ({ p })) });
  } else {
    if (warranty.length) groups.push({ label: "Warranty", items: warranty.map(x => ({ p: x.p, expired: x.w.status === "expired" })) });
  }
  const flat = groups.flatMap(g => g.items);
  const writeInOption = needle && !flat.length;

  function pickProject(p) { onPick({ type: "project", id: p.id }); onClose(); }
  function pickNote(text) { const t = text.trim(); if (t) onPick({ type: "note", text: t }); onClose(); }
  function onKey(e) {
    if (e.key === "Escape") { onClose(); return; }
    if (writeIn) { if (e.key === "Enter") pickNote(q); return; }
    if (e.key === "ArrowDown") { e.preventDefault(); setCursor(c => Math.min(c + 1, Math.max(flat.length - 1, 0))); }
    if (e.key === "ArrowUp") { e.preventDefault(); setCursor(c => Math.max(c - 1, 0)); }
    if (e.key === "Enter") { if (flat[cursor]) pickProject(flat[cursor].p); else if (writeInOption) pickNote(q); }
  }

  // Position under the button, flipped up / pulled left if it would run off-screen.
  const W = 320, H = 420;
  const left = Math.max(8, Math.min(anchor.left, window.innerWidth - W - 8));
  const below = anchor.bottom + 4 + H < window.innerHeight;
  const top = below ? anchor.bottom + 4 : Math.max(8, anchor.top - H - 4);

  const tabBtn = id => ({ flex: 1, padding: "7px 0", border: "none", borderBottom: `2px solid ${tab === id && !needle ? C.green : "transparent"}`, background: "transparent", color: tab === id && !needle ? "#fff" : C.muted, fontSize: 12, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" });
  let idx = -1;

  return (
    <div ref={boxRef} onKeyDown={onKey} style={{ position: "fixed", left, top, width: W, maxHeight: H, zIndex: 1000, display: "flex", flexDirection: "column", background: C.panel, border: `1px solid #2a4a75`, borderRadius: 12, boxShadow: "0 12px 32px rgba(0,0,0,0.5)", fontFamily: "'DM Sans',sans-serif", overflow: "hidden" }}>
      <div style={{ padding: "10px 12px 6px", fontSize: 11, color: C.muted, fontWeight: 700 }}>{title}</div>
      <div style={{ padding: "0 12px 8px" }}>
        <input ref={inputRef} value={q} onChange={e => setQ(e.target.value)}
          placeholder={writeIn ? "Write-in: service call, site walk, PTO…" : "Search job #, name, customer…"}
          style={{ width: "100%", boxSizing: "border-box", padding: "8px 10px", borderRadius: 8, border: `1px solid ${writeIn ? "#f59e0b" : C.line}`, background: C.deep, color: writeIn ? C.amber : C.text, fontSize: 13, outline: "none", fontFamily: "inherit" }} />
      </div>

      {writeIn ? (
        <div style={{ padding: "0 12px 12px", display: "flex", gap: 8 }}>
          <button onClick={() => pickNote(q)} style={{ flex: 1, padding: "8px", borderRadius: 8, border: "none", background: "#f59e0b", color: "#1a1206", fontWeight: 800, fontSize: 12, cursor: "pointer", fontFamily: "inherit" }}>Add write-in</button>
          <button onClick={() => { setWriteIn(false); setQ(""); }} style={{ padding: "8px 12px", borderRadius: 8, border: `1px solid ${C.line}`, background: "transparent", color: C.muted, fontSize: 12, cursor: "pointer", fontFamily: "inherit" }}>Back</button>
        </div>
      ) : (<>
        <div style={{ display: "flex", borderBottom: `1px solid ${C.line}`, padding: "0 6px" }}>
          <button onClick={() => { setTab("active"); setQ(""); }} style={tabBtn("active")}>Active ({active.length})</button>
          <button onClick={() => { setTab("warranty"); setQ(""); }} style={tabBtn("warranty")}>Warranty ({warranty.length})</button>
        </div>

        <div style={{ flex: 1, overflowY: "auto", padding: "4px 0" }}>
          {groups.map(g => (
            <div key={g.label}>
              <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "8px 12px 3px", fontSize: 10, fontWeight: 800, color: C.muted, textTransform: "uppercase", letterSpacing: "0.05em" }}>
                {g.color && <span style={{ width: 7, height: 7, borderRadius: "50%", background: g.color }} />}{g.label}
              </div>
              {g.items.map(({ p, expired }) => { idx++; const on = idx === cursor; const myIdx = idx;
                return (
                  <button key={g.label + p.id} onMouseEnter={() => setCursor(myIdx)} onClick={() => pickProject(p)}
                    style={{ display: "flex", alignItems: "baseline", gap: 8, width: "100%", padding: "6px 12px", border: "none", background: on ? "#69BE2822" : "transparent", cursor: "pointer", textAlign: "left", fontFamily: "inherit", opacity: expired ? 0.55 : 1 }}>
                    {p.jobNumber && <span style={{ fontSize: 11, fontWeight: 800, color: C.greenSoft, flexShrink: 0 }}>#{p.jobNumber}</span>}
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <span style={{ display: "block", fontSize: 12.5, color: C.text, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.name}</span>
                      {p.customer && p.customer !== p.name && <span style={{ display: "block", fontSize: 10.5, color: C.dim, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.customer}</span>}
                    </span>
                    {expired && <span style={{ fontSize: 9.5, color: C.muted, fontWeight: 700 }}>ENDED</span>}
                  </button>
                ); })}
            </div>
          ))}
          {writeInOption && (
            <button onClick={() => pickNote(q)} style={{ display: "block", width: "100%", padding: "10px 12px", border: "none", background: "#f59e0b14", color: C.amber, fontSize: 12.5, fontWeight: 700, cursor: "pointer", textAlign: "left", fontFamily: "inherit" }}>
              ✏ No job matches — write in “{q.trim()}” <span style={{ opacity: 0.6, fontWeight: 500 }}>(Enter)</span>
            </button>
          )}
          {!groups.length && !writeInOption && <div style={{ padding: 18, textAlign: "center", fontSize: 12, color: C.dim }}>{tab === "warranty" ? "No warranty jobs." : "No active jobs."}</div>}
        </div>

        <div style={{ borderTop: `1px solid ${C.line}`, padding: "8px 10px", display: "flex", flexWrap: "wrap", gap: 5 }}>
          {QUICK_WRITE_INS.filter(t => !taken.some(e => e.type === "note" && e.text.toLowerCase() === t.toLowerCase())).map(t => (
            <button key={t} onClick={() => pickNote(t)} style={{ padding: "4px 9px", borderRadius: 12, border: "1px solid #f59e0b44", background: "#f59e0b10", color: C.amber, fontSize: 11, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" }}>{t}</button>
          ))}
          <button onClick={() => { setWriteIn(true); setQ(""); }} style={{ padding: "4px 9px", borderRadius: 12, border: `1px dashed #f59e0b66`, background: "transparent", color: C.amber, fontSize: 11, fontWeight: 700, cursor: "pointer", fontFamily: "inherit" }}>✏ Custom…</button>
        </div>
      </>)}
    </div>
  );
}
