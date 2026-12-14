// Rental applications: storage, SSN encryption, staff actions, email.
// SSN and ID number are encrypted (AES-256-GCM) in a separate record and are NEVER emailed or logged.
const crypto = require("crypto");
const P = require("./portal.js");

const cfg = () => Object.assign({ fee: 60, currency: "USD", paypalEmail: "", feeNote: "", zelleName: "Tampa Bay Property Experts", zelleHandle: "(813) 970-2899" }, P.routing.application || {});
// Standard PayPal "Buy Now" link (same kind as the old Wix button), tagged with the application number.
function paypalLink(event, id) {
  const c = cfg();
  if (!c.paypalEmail) return "";
  const q = new URLSearchParams({ cmd: "_xclick", business: c.paypalEmail, item_name: `Rental Application Fee #${id}`, item_number: String(id),
    amount: Number(c.fee).toFixed(2), currency_code: c.currency || "USD", no_shipping: "1", return: `${P.siteUrl(event)}/apply.html?paid=${id}`, cancel_return: `${P.siteUrl(event)}/apply.html` });
  return `https://www.paypal.com/cgi-bin/webscr?${q.toString()}`;
}

// ---------- storage ----------
let storeOverride = null;
function setStoreForTests(s) { storeOverride = s; }
function store(event) {
  if (event && event.__appStore) return event.__appStore;
  if (storeOverride) return storeOverride;
  const { getStore } = require("@netlify/blobs");
  return getStore({ name: "applications", consistency: "strong" });
}

// ---------- encryption ----------
function encKey() {
  const base = process.env.APP_ENCRYPTION_KEY || process.env.PORTAL_SECRET || process.env.GMAIL_APP_PASSWORD;
  if (!base) throw new Error("No encryption key configured");
  return crypto.createHash("sha256").update("tbpe-app-enc:" + base).digest();
}
const keyId = () => crypto.createHash("sha256").update(encKey()).digest("hex").slice(0, 8);
function encrypt(obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", encKey(), iv);
  const ct = Buffer.concat([c.update(JSON.stringify(obj), "utf8"), c.final()]);
  return { v: 1, k: keyId(), iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), ct: ct.toString("base64") };
}
function decrypt(box) {
  if (!box) return null;
  if (box.k !== keyId()) throw new Error("This SSN was encrypted with an older key and can't be read. Ask the applicant to re-send it.");
  const d = crypto.createDecipheriv("aes-256-gcm", encKey(), Buffer.from(box.iv, "base64"));
  d.setAuthTag(Buffer.from(box.tag, "base64"));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(box.ct, "base64")), d.final()]).toString("utf8"));
}

// ---------- helpers ----------
const clean = (v, max = 500) => (v == null ? "" : String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").slice(0, max).trim());
const digits = (v) => String(v || "").replace(/\D/g, "");
function cleanList(arr, keys) {
  return (Array.isArray(arr) ? arr : []).slice(0, 12).map((o) => {
    const out = {};
    for (const k of keys) out[k] = clean(o && o[k], 120);
    return out;
  }).filter((o) => Object.values(o).some(Boolean));
}
const STATUSES = ["new", "reviewing", "screening", "approved", "denied", "withdrawn"];

// Whitelisted applicant fields (name -> max length). Anything not listed is dropped.
const FIELDS = {
  property: 300, moveIn: 20, leaseTerm: 40, heardFrom: 120,
  firstName: 80, middleName: 80, noMiddleName: 5, lastName: 80, suffix: 20, otherNames: 200,
  dob: 20, phone: 40, email: 200, idType: 60, idState: 40, noSsn: 5,
  coApplicants: 600, adults: 5, minors: 5, minorDetails: 600,
  hasPets: 5, petDetails: 600, assistanceAnimal: 5,
  vehicles: 600,
  curStreet: 200, curUnit: 40, curCity: 100, curState: 40, curZip: 20, curSince: 20, curHousing: 40, curRent: 20,
  curLandlord: 120, curLandlordPhone: 40, curLandlordEmail: 200, curReason: 600,
  prevStreet: 200, prevUnit: 40, prevCity: 100, prevState: 40, prevZip: 20, prevFrom: 20, prevTo: 20, prevRent: 20,
  prevLandlord: 120, prevLandlordPhone: 40, prevReason: 600,
  empStatus: 60, employer: 160, position: 120, supervisor: 120, employerPhone: 40, employerAddress: 300, empSince: 20, income: 20,
  prevEmployer: 160, prevPosition: 120, prevSupervisor: 120, prevEmployerPhone: 40, prevEmpFrom: 20, prevEmpTo: 20,
  otherIncomeSource: 200, otherIncome: 20,
  ecName: 120, ecRelationship: 80, ecPhone: 40, ecEmail: 200, ecAddress: 300,
  qEviction: 5, qApplied: 5, qCrime: 5, qExplain: 1500,
  signature: 160, agree: 5, comments: 1500,
};
const REQUIRED = ["firstName", "lastName", "dob", "phone", "email", "moveIn", "curStreet", "curCity", "curState", "curZip",
  "empStatus", "income", "ecName", "ecRelationship", "ecPhone", "qEviction", "qApplied", "qCrime", "signature", "agree"];

function validate(d) {
  const errors = [];
  for (const k of REQUIRED) if (!clean(d[k])) errors.push(k);
  if (!clean(d.middleName) && d.noMiddleName !== "yes") errors.push("middleName");
  if (d.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.email)) errors.push("email");
  const ssn = digits(d.ssn);
  if (d.noSsn !== "yes" && ssn.length !== 9) errors.push("ssn");
  if (d.agree !== "yes") errors.push("agree");
  return errors;
}

async function nextId(s) {
  let n = Math.floor((Date.now() - Date.UTC(2026, 0, 1)) / 1000);
  while (await s.get(`app/${n}`, { type: "json" })) n += 1;
  return String(n);
}
const payToken = (id) => P.sign({ t: "apppay", id: String(id), exp: Date.now() + 30 * 864e5 });
const checkPayToken = (id, tok) => { const p = P.verify(tok, "apppay"); return !!(p && p.id === String(id)); };
function payLink(event, id) { return `${P.siteUrl(event)}/apply.html?pay=${id}&t=${encodeURIComponent(payToken(id))}`; }

async function createApplication(s, d, meta = {}) {
  const now = new Date().toISOString();
  const rec = { id: await nextId(s), createdAt: now, updatedAt: now, status: "new", assignedTo: "" };
  for (const [k, max] of Object.entries(FIELDS)) rec[k] = clean(d[k], max);
  const ssn = digits(d.ssn);
  const idNumber = clean(d.idNumber, 60);
  rec.occupants = cleanList(d.occupants, ["name", "dob", "rel"]);
  rec.petList = cleanList(d.petList, ["type", "breed", "weight", "age"]);
  rec.vehicleList = cleanList(d.vehicleList, ["make", "model", "year", "color", "plate"]);
  rec.hasPets = rec.petList.length ? "yes" : "no";
  rec.esaDoc = "";
  rec.ssnLast4 = ssn.length === 9 ? ssn.slice(-4) : "";
  rec.idLast4 = idNumber ? idNumber.slice(-4) : "";
  rec.hasSecure = !!(ssn || idNumber);
  rec.fee = { amount: cfg().fee, status: "unpaid", method: "", ref: "", paidAt: "", verified: false };
  rec.ip = clean(meta.ip, 60);
  rec.signedAt = now;
  rec.notes = [];
  rec.history = [{ at: now, by: "Applicant", text: "Application submitted online" }];
  if (rec.hasSecure) await s.setJSON(`sec/${rec.id}`, encrypt({ ssn, idNumber }));
  await s.setJSON(`app/${rec.id}`, rec);
  return rec;
}

const getApplication = (s, id) => s.get(`app/${String(id).replace(/[^0-9]/g, "")}`, { type: "json" });
async function saveApp(s, rec, by, text) {
  const now = new Date().toISOString();
  if (text) rec.history.push({ at: now, by, text });
  rec.updatedAt = now;
  await s.setJSON(`app/${rec.id}`, rec);
  return rec;
}
async function listApplications(s) {
  const { blobs } = await s.list({ prefix: "app/" });
  const recs = (await Promise.all(blobs.map((b) => s.get(b.key, { type: "json" })))).filter(Boolean);
  return recs.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

async function updateApplication(s, id, patch, user) {
  const rec = await getApplication(s, id);
  if (!rec) return null;
  const changes = [];
  if ("status" in patch && STATUSES.includes(patch.status) && patch.status !== rec.status) {
    changes.push(`Status: ${rec.status} → ${patch.status}`); rec.status = patch.status;
  }
  if ("assignedTo" in patch) {
    const v = clean(patch.assignedTo, 80);
    if (v !== rec.assignedTo) { changes.push(`Assigned: ${rec.assignedTo || "—"} → ${v || "—"}`); rec.assignedTo = v; }
  }
  return changes.length ? saveApp(s, rec, user.name, changes.join("; ")) : rec;
}
async function addAppNote(s, id, text, user) {
  const rec = await getApplication(s, id);
  if (!rec) return null;
  const t = clean(text, 4000);
  if (!t) return rec;
  rec.notes.push({ at: new Date().toISOString(), by: user.name, text: t });
  return saveApp(s, rec);
}
async function revealSecure(s, id, user) {
  const rec = await getApplication(s, id);
  if (!rec) return null;
  const box = await s.get(`sec/${rec.id}`, { type: "json" });
  if (!box) return { rec, secure: null };
  const secure = decrypt(box);
  await saveApp(s, rec, user.name, "Viewed SSN / ID number");
  return { rec, secure };
}
async function saveEsaDoc(s, id, doc) {
  const rec = await getApplication(s, id);
  if (!rec || !doc || !doc.data) return null;
  if (doc.data.length > 4.2e6) throw new Error("File too large");
  const name = clean(doc.name, 120) || "documentation";
  await s.setJSON(`doc/${rec.id}`, encrypt({ name, type: clean(doc.type, 80), data: String(doc.data) }));
  rec.esaDoc = name;
  return saveApp(s, rec, "Applicant", `Uploaded RSA/ESA documentation (${name})`);
}
async function getEsaDoc(s, id, user) {
  const rec = await getApplication(s, id);
  if (!rec) return null;
  const box = await s.get(`doc/${rec.id}`, { type: "json" });
  if (!box) return { doc: null };
  const doc = decrypt(box);
  await saveApp(s, rec, user.name, "Opened RSA/ESA documentation");
  return { doc };
}

async function deleteSecure(s, id, user) {
  const rec = await getApplication(s, id);
  if (!rec) return null;
  await s.delete(`sec/${rec.id}`);
  rec.hasSecure = false;
  return saveApp(s, rec, user.name, "Deleted SSN / ID number permanently");
}
async function deleteApplication(s, id) {
  const rec = await getApplication(s, id);
  if (!rec) return false;
  await s.delete(`sec/${rec.id}`);
  await s.delete(`doc/${rec.id}`);
  await s.delete(`app/${rec.id}`);
  return true;
}
async function markPaid(s, id, info, by) {
  const rec = await getApplication(s, id);
  if (!rec) return null;
  rec.fee = Object.assign(rec.fee || {}, {
    status: "paid", method: clean(info.method, 40), ref: clean(info.ref, 120), amount: info.amount != null ? clean(info.amount, 20) : rec.fee.amount,
    paidAt: new Date().toISOString(), verified: !!info.verified, payer: clean(info.payer, 200),
  });
  return saveApp(s, rec, by, `Fee paid: $${rec.fee.amount} via ${rec.fee.method}${rec.fee.ref ? " (" + rec.fee.ref + ")" : ""}${info.verified ? "" : info.method === "PayPal" ? ", not auto-verified, confirm in PayPal" : ""}`);
}

async function setFeeChoice(s, id, method) {
  const rec = await getApplication(s, id);
  if (!rec) return null;
  if (rec.fee.status === "paid" || rec.fee.choice === method) return rec;
  rec.fee.choice = method;
  return saveApp(s, rec, "Applicant", `Chose to pay the fee by ${method}`);
}

// Optional server-side check of a PayPal order (needs PAYPAL_SECRET env var). Returns {verified, amount, payer} or throws.
async function verifyPayPal(orderId, appId) {
  const id = cfg().paypalClientId, secret = process.env.PAYPAL_SECRET;
  if (!id || !secret) return { verified: false };
  const base = process.env.PAYPAL_ENV === "sandbox" ? "https://api-m.sandbox.paypal.com" : "https://api-m.paypal.com";
  const tok = await fetch(`${base}/v1/oauth2/token`, { method: "POST", body: "grant_type=client_credentials",
    headers: { Authorization: "Basic " + Buffer.from(`${id}:${secret}`).toString("base64"), "Content-Type": "application/x-www-form-urlencoded" } }).then((r) => r.json());
  const o = await fetch(`${base}/v2/checkout/orders/${encodeURIComponent(orderId)}`, { headers: { Authorization: `Bearer ${tok.access_token}` } }).then((r) => r.json());
  const pu = (o.purchase_units || [])[0] || {};
  const cap = (((pu.payments || {}).captures) || [])[0] || {};
  const amount = (cap.amount || pu.amount || {}).value;
  const ok = o.status === "COMPLETED" && pu.custom_id === String(appId) && Number(amount) >= Number(cfg().fee);
  if (!ok) throw new Error("PayPal payment could not be verified");
  return { verified: true, amount, payer: (o.payer || {}).email_address || "" };
}

// ---------- email (never includes SSN, ID number or date of birth) ----------
const fullName = (r) => [r.firstName, r.middleName, r.lastName, r.suffix].filter(Boolean).join(" ");
const money = (v) => (v ? "$" + String(v).replace(/^\$/, "") : "");
function summaryText(r) {
  return [
    `Applicant: ${fullName(r)}`,
    `Phone: ${r.phone}   Email: ${r.email}`,
    `Home applying for: ${r.property || "Not specified"}`,
    `Desired move-in: ${r.moveIn}`,
    `Other occupants: ${(r.occupants || []).length ? r.occupants.map((o) => o.name + (o.rel ? " (" + o.rel + ")" : "")).join("; ") : "None"}`,
    `Pets: ${(r.petList || []).length ? r.petList.map((p) => [p.type, p.breed, p.weight && p.weight + " lbs"].filter(Boolean).join(" ")).join("; ") : "None"}${r.assistanceAnimal === "yes" ? " · RSA/ESA: yes" + (r.esaDoc ? " (document uploaded)" : " (documentation needed)") : ""}`,
    `Vehicles: ${(r.vehicleList || []).length ? r.vehicleList.map((v) => [v.year, v.color, v.make, v.model].filter(Boolean).join(" ") + (v.plate ? " plate " + v.plate.toUpperCase() : "")).join("; ") : "None"}`,
    `Current: ${r.curStreet}${r.curUnit ? " " + r.curUnit : ""}, ${r.curCity}, ${r.curState} ${r.curZip} since ${r.curSince} · ${r.curHousing} ${money(r.curRent)}`,
    `Employment: ${r.empStatus}${r.employer ? " at " + r.employer : ""}${r.position ? " (" + r.position + ")" : ""} · Income ${money(r.income)}/mo${r.otherIncome ? " + " + money(r.otherIncome) + "/mo other" : ""}`,
    `Background answers: Eviction/owe landlord: ${r.qEviction} · Applied, didn't move in: ${r.qApplied} · Crime/adjudication: ${r.qCrime}`,
    r.qExplain ? `Explanation: ${r.qExplain}` : "",
    `SSN on file: ${r.ssnLast4 ? "yes (ends " + r.ssnLast4 + "), view in the portal" : r.noSsn === "yes" ? "applicant has no SSN" : "no"}`,
  ].filter(Boolean).join("\n");
}
async function emailNew(event, r) {
  const portal = `${P.siteUrl(event)}/portal/applications/#${r.id}`;
  await P.sendMail({
    to: P.recipients("applications"), replyTo: r.email,
    subject: `New rental application #${r.id}: ${fullName(r)}${r.property ? " · " + r.property : ""}`,
    text: `${summaryText(r)}\nFee: $${cfg().fee}, not paid yet. Applicant pays by PayPal or Zelle (Zelle memo = property address); mark it paid in the portal when it arrives.\n\nFull application (SSN, ID, history, references):\n${portal}`,
  });
  const pp = paypalLink(event, r.id);
  await P.sendMail({
    to: r.email,
    subject: `We received your rental application (#${r.id})`,
    text: `Hi ${r.firstName},\n\nThanks for applying with Tampa Bay Property Experts. Your application #${r.id} is in.\n\n` +
      `The $${cfg().fee} application fee can be paid two ways:\n` + (pp ? `- PayPal: ${pp}\n` : "") +
      `- Zelle: send $${cfg().fee} to ${cfg().zelleName}, ${cfg().zelleHandle}. Put ${r.property ? "the property address (" + r.property + ")" : "the address of the home you're applying for"} in the memo.\n\n` +
      `We start screening once the fee is received, and review applications in the order they're completed. Questions? Call 813.390.0893.\n\nTampa Bay Property Experts`,
  });
}
async function emailZelle(event, r) {
  await P.sendMail({
    to: P.recipients("applications"), replyTo: r.email,
    subject: `Text Zelle info: application #${r.id}, ${fullName(r)}`,
    text: `${fullName(r)} chose to pay the $${cfg().fee} application fee by Zelle.\n\nPlease text them our Zelle info: ${r.phone}\n(Email: ${r.email})\n\nAsk them to put #${r.id} in the Zelle memo. Mark it paid in the portal when it arrives:\n${P.siteUrl(event)}/portal/applications/#${r.id}`,
  });
}
async function emailPaid(event, r) {
  await P.sendMail({
    to: P.recipients("applications"),
    subject: `✅ Application fee paid #${r.id}: ${fullName(r)}`,
    text: `${fullName(r)} paid the $${r.fee.amount} application fee via ${r.fee.method}${r.fee.ref ? " (ref " + r.fee.ref + ")" : ""}.` +
      `${r.fee.verified ? "" : "\nNot auto-verified: confirm it in PayPal before screening."}\n\n${P.siteUrl(event)}/portal/applications/#${r.id}`,
  });
}

module.exports = {
  cfg, store, setStoreForTests, encrypt, decrypt, validate, createApplication, getApplication, listApplications,
  updateApplication, addAppNote, revealSecure, deleteSecure, deleteApplication, markPaid, verifyPayPal,
  payToken, checkPayToken, payLink, saveEsaDoc, getEsaDoc, paypalLink, setFeeChoice, emailNew, emailZelle, emailPaid, fullName, STATUSES, FIELDS,
};
