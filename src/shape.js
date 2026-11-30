/**
 * shape.js — pure data shaping shared by the app and the daily email job
 * (api/daily-digest.js). No Firebase or browser imports: everything here must
 * run in Node too.
 */
export function genId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export const MONEY_KEYS = ["bidAmount", "contractAmount", "invoices", "invoicing", "billingPlan"];

const blank = v => v === undefined || v === null || v === "";

/** Project fields → { pub: crew-visible part, money: money part }. Lines in
    materials / changeOrders get ids so their costs can be matched back. */
export function splitProjectMoney(updates) {
  const pub = { ...updates };
  const money = {};
  MONEY_KEYS.forEach(k => { if (k in pub) { money[k] = pub[k] === "" ? null : pub[k]; delete pub[k]; } });
  // Deep paths ("billingPlan/items/x") go with their top-level key
  Object.keys(pub).forEach(k => { if (k.includes("/") && MONEY_KEYS.includes(k.split("/")[0])) { money[k] = pub[k]; delete pub[k]; } });
  if (Array.isArray(pub.materials)) {
    const costs = {};
    pub.materials = pub.materials.map(m => {
      if (!m || typeof m !== "object") return m;
      const { cost, ...rest } = m;
      const id = m.id || genId();
      if (!blank(cost)) costs[id] = cost;
      return { ...rest, id };
    });
    money.materialCost = Object.keys(costs).length ? costs : null;
  }
  if (Array.isArray(pub.changeOrders)) {
    const amts = {};
    pub.changeOrders = pub.changeOrders.map(c => {
      if (!c || typeof c !== "object") return c;
      const { amount, ...rest } = c;
      const id = c.id || genId();
      if (!blank(amount)) amts[id] = amount;
      return { ...rest, id };
    });
    money.coAmount = Object.keys(amts).length ? amts : null;
  }
  return { pub, money };
}

/** Put a job's money back onto the project object the screens use. */
export function mergeProjectMoney(p, m) {
  if (!p || !m) return p;
  const out = { ...p };
  MONEY_KEYS.forEach(k => { if (m[k] !== undefined && m[k] !== null) out[k] = m[k]; });
  if (Array.isArray(out.materials) && m.materialCost) {
    out.materials = out.materials.map(x => (x && x.id && m.materialCost[x.id] !== undefined ? { ...x, cost: m.materialCost[x.id] } : x));
  }
  if (Array.isArray(out.changeOrders) && m.coAmount) {
    out.changeOrders = out.changeOrders.map(x => (x && x.id && m.coAmount[x.id] !== undefined ? { ...x, amount: m.coAmount[x.id] } : x));
  }
  return out;
}

/** dailyLogs object → array, newest first. Tolerates legacy array form. */
export function normalizeLogs(raw) {
  if (!raw) return [];
  const arr = Array.isArray(raw) ? raw.filter(Boolean) : Object.values(raw);
  return arr.sort((a, b) => (b.createdAt || b.date || "").localeCompare(a.createdAt || a.date || ""));
}

/** project record → UI project (logs as array). */
export function normalizeProject(p) {
  if (!p) return p;
  return { ...p, dailyLogs: normalizeLogs(p.dailyLogs) };
}

/**
 * Full tracker tree → UI data object.
 * - projects: keyed object (or legacy array) → array sorted by createdAt
 * - guarantees every project has an id matching its key
 */
export function normalizeTracker(remote, defaults) {
  const d = { ...defaults, ...(remote || {}) };
  let projects = d.projects || {};
  if (Array.isArray(projects)) {
    // Legacy array form — readable, but path-level writes would corrupt it,
    // so the app shows the migration gate until this is converted.
    d.legacyFormat = true;
    projects = projects.filter(Boolean);
  } else {
    projects = Object.entries(projects).map(([key, p]) => ({ ...p, id: p.id || key }));
  }
  d.projects = projects
    .map(normalizeProject)
    .sort((a, b) => (a.createdAt || "").localeCompare(b.createdAt || ""));
  return d;
}

/**
 * All the mirrored branches → the one data object the screens use.
 * The new locations win; the old ones are read only until the admin runs
 * the data move (so nothing disappears in between).
 *   tracker     /tracker (everyone)
 *   money       /money (admins + foremen), merged into each project
 *   estimating  /estimating (admins) → catalog, assemblies, estimatingDefaults
 *   privateMine /private/{uid} → memberPrivate[uid]
 *   privateAll  /private (admins only, for the team timesheet view)
 */
export function normalizeAll({ tracker, money, estimating, privateMine, privateAll, uid }, defaults) {
  const d = normalizeTracker(tracker, defaults);
  if (estimating) ["catalog", "assemblies", "estimatingDefaults"].forEach(k => { if (estimating[k] !== undefined) d[k] = estimating[k]; });
  // Layered over the old record (per top-level key) until the move removes
  // it — a task handed to me early must not hide the rest of my board.
  // Admins mirror everyone's (team timesheet view); same layering per person
  if (privateAll) {
    const mp = { ...(d.memberPrivate || {}) };
    Object.entries(privateAll).forEach(([k, v]) => { if (v && typeof v === "object") mp[k] = { ...(mp[k] || {}), ...v }; });
    d.memberPrivate = mp;
  }
  if (uid && privateMine && !privateAll) d.memberPrivate = { ...(d.memberPrivate || {}), [uid]: { ...((d.memberPrivate || {})[uid] || {}), ...privateMine } };
  if (money) d.projects = d.projects.map(p => mergeProjectMoney(p, money[p.id]));
  return d;
}
