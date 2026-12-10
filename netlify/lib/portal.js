// Shared engine for the TBPE maintenance portal: storage, staff auth, records, email.
const crypto = require("crypto");
const nodemailer = require("nodemailer");
const routing = require("../functions/form-routing.json");

// ---------- storage (Netlify Blobs) ----------
let storeOverride = null;
function setStoreForTests(s) { storeOverride = s; }
function store(event) {
  if (event && event.__store) return event.__store;
  if (storeOverride) return storeOverride;
  const { getStore, connectLambda } = require("@netlify/blobs");
  if (event && event.blobs && connectLambda) connectLambda(event);
  return getStore({ name: "maintenance" });
}

// ---------- people ----------
const me = () => (process.env.GMAIL_USER || "").trim();
function resolveEmail(x) {
  const v = String(x || "").trim();
  return v.toLowerCase() === "me" ? me() : v;
}
function normalizeEmail(e) {
  let [local, domain] = String(e || "").trim().toLowerCase().split("@");
  if (!domain) return "";
  if (domain === "gmail.com" || domain === "googlemail.com") {
    local = local.split("+")[0].replace(/\./g, "");
    domain = "gmail.com";
  }
  return `${local}@${domain}`;
}
function staffList() {
  return (routing.staff || []).map((s) => ({ name: s.name, email: resolveEmail(s.email) })).filter((s) => s.email);
}
function findStaff(email) {
  const n = normalizeEmail(email);
  return staffList().find((s) => normalizeEmail(s.email) === n) || null;
}
function recipients(key) {
  const list = routing[key] || routing.default || [];
  return [...new Set(list.map(resolveEmail).filter(Boolean))];
}

// ---------- tokens & cookies ----------
const COOKIE = "tbpe_portal";
function secret() {
  const base = process.env.PORTAL_SECRET || process.env.GMAIL_APP_PASSWORD;
  if (!base) throw new Error("No secret available for portal tokens");
  return crypto.createHash("sha256").update("tbpe-portal:" + base).digest();
}
const b64 = (s) => Buffer.from(s).toString("base64url");
function sign(payload) {
  const body = b64(JSON.stringify(payload));
  const mac = crypto.createHmac("sha256", secret()).update(body).digest("base64url");
  return `${body}.${mac}`;
}
function verify(token, type) {
  if (!token || typeof token !== "string" || !token.includes(".")) return null;
  const [body, mac] = token.split(".");
  const good = crypto.createHmac("sha256", secret()).update(body).digest("base64url");
  const a = Buffer.from(mac || ""), b = Buffer.from(good);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  let p;
  try { p = JSON.parse(Buffer.from(body, "base64url").toString()); } catch { return null; }
  if (p.t !== type || !p.exp || Date.now() > p.exp) return null;
  return p;
}
function parseCookies(header) {
  const out = {};
  String(header || "").split(";").forEach((c) => {
    const i = c.indexOf("=");
    if (i > 0) out[c.slice(0, i).trim()] = decodeURIComponent(c.slice(i + 1).trim());
  });
  return out;
}
function sessionUser(event) {
  const h = event.headers || {};
  const tok = parseCookies(h.cookie || h.Cookie)[COOKIE];
  const p = verify(tok, "session");
  if (!p) return null;
  return findStaff(p.e); // re-check they are still on the staff list
}
function sessionCookie(email) {
  const days = 30;
  const tok = sign({ t: "session", e: normalizeEmail(email), exp: Date.now() + days * 864e5 });
  return `${COOKIE}=${encodeURIComponent(tok)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${days * 86400}`;
}
const clearCookie = () => `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
function loginToken(email) {
  return sign({ t: "login", e: normalizeEmail(email), exp: Date.now() + 30 * 60e3 });
}

// ---------- records ----------
const STATUSES = ["new", "assigned", "scheduled", "in_progress", "waiting", "completed", "cancelled"];
const PRIORITIES = ["emergency", "urgent", "soon", "whenever"];
const DUE_DAYS = { emergency: 1, urgent: 2, soon: 7, whenever: 30 };
function priorityFromUrgency(u) {
  const s = String(u || "").toLowerCase();
  if (s.startsWith("emergency")) return "emergency";
  if (s.startsWith("urgent")) return "urgent";
  if (s.startsWith("soon")) return "soon";
  return "whenever";
}
function dueFrom(priority, fromIso) {
  const d = new Date(fromIso || Date.now());
  d.setDate(d.getDate() + (DUE_DAYS[priority] || 7));
  return d.toISOString().slice(0, 10);
}
const clean = (v, max = 4000) => (v == null ? "" : String(v).slice(0, max).trim());

// Request numbers: seconds since Jan 1 2026 (unique, sortable, no shared counter to get out of sync)
async function nextId(s) {
  let n = Math.floor((Date.now() - Date.UTC(2026, 0, 1)) / 1000);
  while (await s.get(`req/${n}`, { type: "json" })) n += 1;
  return String(n);
}

async function createRequest(s, d, by) {
  const now = new Date().toISOString();
  const priority = PRIORITIES.includes(d.priority) ? d.priority : priorityFromUrgency(d.urgency);
  const rec = {
    id: await nextId(s),
    createdAt: now,
    updatedAt: now,
    source: clean(d.source) || "website",
    status: "new",
    priority,
    tenantName: clean(d.name || d.tenantName, 200),
    tenantPhone: clean(d.phone || d.tenantPhone, 60),
    tenantEmail: clean(d.email || d.tenantEmail, 200),
    propertyAddress: clean(d["property-address"] || d.propertyAddress, 300),
    unit: clean(d.unit, 60),
    issueType: clean(d["issue-type"] || d.issueType, 120),
    description: clean(d.description),
    accessInstructions: clean(d["access-instructions"] || d.accessInstructions, 1000),
    permissionToEnter: clean(d["permission-to-enter"] || d.permissionToEnter, 120),
    pets: clean(d.pets, 120),
    bestTime: clean(d["best-time"] || d.bestTime, 200),
    photoUrl: clean(d.photo && typeof d.photo === "object" ? d.photo.url : d.photoUrl, 1000),
    assignedTo: "",
    vendorId: "",
    vendorName: "",
    scheduledFor: "",
    dueDate: dueFrom(priority, now),
    cost: "",
    completedAt: "",
    notes: [],
    history: [{ at: now, by: by || "Website", text: `Request created (${priority})` }],
  };
  await s.setJSON(`req/${rec.id}`, rec);
  return rec;
}

async function getRequest(s, id) {
  return s.get(`req/${String(id).replace(/[^0-9]/g, "")}`, { type: "json" });
}

async function listRequests(s) {
  const { blobs } = await s.list({ prefix: "req/" });
  const recs = await Promise.all(blobs.map((b) => s.get(b.key, { type: "json" })));
  return recs.filter(Boolean);
}

const EDITABLE = ["status", "priority", "assignedTo", "vendorId", "vendorName", "scheduledFor", "dueDate", "cost",
  "tenantName", "tenantPhone", "tenantEmail", "propertyAddress", "unit", "issueType", "description",
  "accessInstructions", "permissionToEnter", "bestTime", "pets"];
const LABELS = { status: "Status", priority: "Priority", assignedTo: "Assigned to", vendorName: "Vendor",
  scheduledFor: "Scheduled for", dueDate: "Due date", cost: "Cost", accessInstructions: "Access instructions" };

async function updateRequest(s, id, patch, user) {
  const rec = await getRequest(s, id);
  if (!rec) return null;
  const now = new Date().toISOString();
  const changes = [];
  for (const k of EDITABLE) {
    if (!(k in patch)) continue;
    let v = clean(patch[k], k === "description" ? 4000 : 1000);
    if (k === "status" && !STATUSES.includes(v)) continue;
    if (k === "priority" && !PRIORITIES.includes(v)) continue;
    if (v === (rec[k] || "")) continue;
    if (k !== "vendorId") changes.push(`${LABELS[k] || k}: ${rec[k] || "—"} → ${v || "—"}`);
    rec[k] = v;
  }
  if ("status" in patch) {
    if (rec.status === "completed" && !rec.completedAt) rec.completedAt = now;
    if (rec.status !== "completed") rec.completedAt = "";
  }
  if (rec.status === "new" && (rec.assignedTo || rec.vendorName) && !("status" in patch)) {
    rec.status = "assigned";
    changes.push("Status: new → assigned");
  }
  if (changes.length) {
    rec.updatedAt = now;
    rec.history.push({ at: now, by: user.name, text: changes.join("; ") });
    await s.setJSON(`req/${rec.id}`, rec);
  }
  return rec;
}

async function addNote(s, id, text, user) {
  const rec = await getRequest(s, id);
  if (!rec) return null;
  const t = clean(text, 4000);
  if (!t) return rec;
  const now = new Date().toISOString();
  rec.notes.push({ at: now, by: user.name, text: t });
  rec.updatedAt = now;
  await s.setJSON(`req/${rec.id}`, rec);
  return rec;
}

async function logHistory(s, rec, by, text) {
  const now = new Date().toISOString();
  rec.history.push({ at: now, by, text });
  rec.updatedAt = now;
  await s.setJSON(`req/${rec.id}`, rec);
  return rec;
}

async function getVendors(s) { return (await s.get("meta/vendors", { type: "json" })) || []; }
async function saveVendors(s, list) {
  const out = (Array.isArray(list) ? list : []).slice(0, 500).map((v) => ({
    id: clean(v.id, 40) || crypto.randomBytes(6).toString("hex"),
    name: clean(v.name, 160), trade: clean(v.trade, 120), phone: clean(v.phone, 60),
    email: clean(v.email, 200), notes: clean(v.notes, 1000),
  })).filter((v) => v.name);
  await s.setJSON("meta/vendors", out);
  return out;
}

// ---------- email ----------
let transportOverride = null;
function setTransportForTests(t) { transportOverride = t; }
function transport() {
  if (transportOverride) return transportOverride;
  return nodemailer.createTransport({ service: "gmail", auth: { user: me(), pass: process.env.GMAIL_APP_PASSWORD } });
}
async function sendMail({ to, subject, text, html, replyTo, priority }) {
  const list = (Array.isArray(to) ? to : [to]).filter(Boolean);
  if (!list.length) return;
  await transport().sendMail({
    from: `"${routing.fromName || "TBPE"}" <${me()}>`, to: list.join(", "), subject, text, html, replyTo, priority,
  });
}
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
function siteUrl(event) {
  const h = (event && event.headers) || {};
  const host = h["x-forwarded-host"] || h.host;
  return host ? `https://${host}` : (process.env.URL || "");
}

module.exports = {
  store, setStoreForTests, setTransportForTests, staffList, findStaff, normalizeEmail, recipients, resolveEmail,
  sign, verify, sessionUser, sessionCookie, clearCookie, loginToken, STATUSES, PRIORITIES,
  priorityFromUrgency, createRequest, getRequest, listRequests, updateRequest, addNote, logHistory,
  getVendors, saveVendors, sendMail, esc, siteUrl, me, routing,
};
