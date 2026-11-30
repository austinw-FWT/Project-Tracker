/**
 * api/daily-digest.js — the morning "Today" email.
 *
 * Runs on Vercel. vercel.json schedules it for weekdays at 15:00 UTC
 * (7 a.m. Pacific in winter, 8 a.m. in summer). It reads the job data with a
 * Firebase service account, builds each subscriber's Today list with the same
 * code as the app (src/today.js), and sends it through Resend.
 *
 * Who gets it: admins who ticked "Email me this list each weekday morning" on
 * the Today screen (stored at /private/{uid}/digest). Mornings with nothing
 * on the list are skipped.
 *
 * Environment variables (Vercel → Project → Settings → Environment Variables):
 *   FIREBASE_SERVICE_ACCOUNT  the whole JSON key file from Firebase, pasted in
 *   RESEND_API_KEY            from resend.com → API Keys
 *   DIGEST_FROM               e.g. "FWT Workspaces <workspaces@farwesttechnologies.com>"
 *   CRON_SECRET               any long random string (Vercel sends it with the scheduled call)
 *   APP_URL                   optional, the app's address for the "Open Today" button
 *
 * Calls:
 *   scheduled:  GET /api/daily-digest          Authorization: Bearer <CRON_SECRET>
 *   test:       GET /api/daily-digest?test=1   Authorization: Bearer <Firebase ID token>
 *               → sends the caller's list to the caller only, even if empty
 */
import { initializeApp, cert, getApps } from "firebase-admin/app";
import { getDatabase } from "firebase-admin/database";
import { getAuth } from "firebase-admin/auth";
import { normalizeAll } from "../src/shape.js";
import { buildToday } from "../src/today.js";

const DB_URL = process.env.FIREBASE_DB_URL || "https://fwt-lv-tracker-default-rtdb.firebaseio.com";
const TZ = "America/Los_Angeles";

function adminApp() {
  if (getApps().length) return getApps()[0];
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) throw setupError("FIREBASE_SERVICE_ACCOUNT isn't set in Vercel yet.");
  let creds;
  try { creds = JSON.parse(raw); } catch { throw setupError("FIREBASE_SERVICE_ACCOUNT isn't valid JSON — paste the whole key file, braces included."); }
  return initializeApp({ credential: cert(creds), databaseURL: DB_URL });
}
const setupError = m => Object.assign(new Error(m), { setup: true });
const localToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const esc = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const money = n => "$" + Math.round(n || 0).toLocaleString("en-US");

export async function loadAll(db) {
  const [tracker, moneyTree, priv, users] = await Promise.all(["/tracker", "/money", "/private", "/users"].map(p => db.ref(p).get().then(s => s.val())));
  const data = normalizeAll({ tracker, money: moneyTree }, { projects: [], phases: [], schedule: {}, teamRoster: [] });
  return { data, priv: priv || {}, users: users || {} };
}

/** Who should get an email, and as whom. */
export function recipients({ data, priv, users }, onlyUid) {
  const roster = data.teamRoster || [];
  return Object.entries(users).filter(([uid, u]) => {
    if (onlyUid) return uid === onlyUid;
    const d = priv[uid] && priv[uid].digest;
    return u && u.status === "approved" && (u.role === "admin" || u.jobRole === "admin") && d && d.enabled;
  }).map(([uid, u]) => {
    const r = roster.find(m => m && m.uid === uid);
    const d = (priv[uid] && priv[uid].digest) || {};
    return { uid, name: (r && r.name) || u.displayName || u.name || "", email: d.email || u.email, snoozes: (priv[uid] && priv[uid].snoozes) || {} };
  }).filter(r => r.email);
}

export function renderEmail(t, { name, today, appUrl }) {
  const first = String(name || "").split(" ")[0];
  const day = new Date(today + "T12:00:00").toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
  const rows = t.actions.map((a, i) => `
    <tr><td style="padding:12px 14px;border-left:4px solid ${a.tone === "bad" ? "#dc2626" : "#d97706"};background:#ffffff;border-bottom:1px solid #e5e7eb">
      <div style="font-size:15px;font-weight:700;color:#0F1E3C">${i + 1}. ${esc(a.title)}</div>
      <div style="font-size:13px;color:#475569;margin-top:2px">${a.job ? esc(a.job) + " · " : ""}<span style="color:${a.tone === "bad" ? "#b91c1c" : "#b45309"}">${esc(a.detail)}</span></div>
    </td></tr>`).join("");
  const subject = t.actions.length
    ? `Today: ${t.actions.length} thing${t.actions.length > 1 ? "s" : ""}${t.ready.total ? ` · ${money(t.ready.total)} ready to invoice` : ""}`
    : "Today: you're clear";
  const html = `<!doctype html><html><body style="margin:0;background:#ECEEF2;font-family:Arial,Helvetica,sans-serif">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#ECEEF2;padding:20px 0"><tr><td align="center">
  <table width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%">
    <tr><td style="background:#0F1E3C;color:#ffffff;padding:16px 18px;border-radius:10px 10px 0 0">
      <div style="font-size:12px;letter-spacing:1px;color:#4BA53C;font-weight:700">FAR WEST TECHNOLOGIES · WORKSPACES</div>
      <div style="font-size:20px;font-weight:700;margin-top:4px">Good morning${first ? ", " + esc(first) : ""}</div>
      <div style="font-size:13px;color:#cbd5e1">${esc(day)}</div>
    </td></tr>
    ${t.ready.total ? `<tr><td style="background:#FEF3C7;color:#92400E;padding:10px 18px;font-size:14px;font-weight:700">${money(t.ready.total)} ready to invoice across ${t.ready.jobs} job${t.ready.jobs > 1 ? "s" : ""}</td></tr>` : ""}
    ${rows || `<tr><td style="background:#fff;padding:18px;font-size:14px;color:#1A5C14">Nothing late and nothing to bill. You're clear for today.</td></tr>`}
    ${t.more ? `<tr><td style="background:#fff;padding:10px 14px;font-size:12.5px;color:#64748b">+ ${t.more} more in the PM Center</td></tr>` : ""}
    ${appUrl ? `<tr><td style="background:#fff;padding:16px 14px;border-radius:0 0 10px 10px"><a href="${esc(appUrl)}" style="display:inline-block;background:#4BA53C;color:#fff;text-decoration:none;font-weight:700;font-size:14px;padding:10px 18px;border-radius:8px">Open Today</a></td></tr>` : ""}
    <tr><td style="padding:12px 4px;font-size:11px;color:#64748b">You get this because "Email me this list" is on in Workspaces → Today. Untick it there to stop.</td></tr>
  </table></td></tr></table></body></html>`;
  return { subject, html };
}

async function send({ to, subject, html }) {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw setupError("RESEND_API_KEY isn't set in Vercel yet.");
  const from = process.env.DIGEST_FROM || "FWT Workspaces <onboarding@resend.dev>";
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to: [to], subject, html }),
  });
  if (!r.ok) {
    const body = await r.text().catch(() => "");
    throw setupError(`Resend refused the email (${r.status}): ${body.slice(0, 200)}${/domain/i.test(body) ? " — verify your domain in Resend, or send only to your Resend account email for now." : ""}`);
  }
}

export default async function handler(req, res) {
  const url = new URL(req.url, "http://x");
  const test = url.searchParams.get("test") === "1";
  const auth = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  try {
    const app = adminApp();
    let onlyUid = null;
    if (test) {
      if (!auth) return res.status(401).json({ ok: false, message: "Sign in first." });
      try { onlyUid = (await getAuth(app).verifyIdToken(auth)).uid; }
      catch { return res.status(401).json({ ok: false, message: "Couldn't verify your sign-in — reload the app and try again." }); }
    } else {
      if (!process.env.CRON_SECRET) throw setupError("CRON_SECRET isn't set in Vercel yet.");
      if (auth !== process.env.CRON_SECRET) return res.status(401).json({ ok: false, message: "Not authorized." });
    }
    const today = localToday();
    const all = await loadAll(getDatabase(app));
    const people = recipients(all, onlyUid);
    if (test && !people.length) return res.status(400).json({ ok: false, message: "Your account has no email address on file." });
    const sent = [], skipped = [];
    for (const p of people) {
      const t = buildToday(all.data.projects, { phases: all.data.phases || [], schedule: all.data.schedule || {}, today, myName: p.name, money: true, snoozes: p.snoozes });
      if (!t.actions.length && !test) { skipped.push(p.email); continue; }
      await send({ to: p.email, ...renderEmail(t, { name: p.name, today, appUrl: process.env.APP_URL || "" }) });
      sent.push(p.email);
    }
    return res.status(200).json({ ok: true, sent, skipped, message: test ? `Sent to ${sent[0]} — check your inbox (and spam the first time).` : `Sent ${sent.length}, skipped ${skipped.length}.` });
  } catch (e) {
    return res.status(e.setup ? 503 : 500).json({ ok: false, message: e.setup ? `Email isn't set up yet: ${e.message}` : `Something went wrong: ${e.message}` });
  }
}
