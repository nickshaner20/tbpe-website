// Runs automatically on every verified Netlify Forms submission.
// Routes each form to the right people and sends the email through Gmail.
// Recipients live in form-routing.json (editable at /admin → Form Email Routing).
// "me" in that list means the Gmail account in the GMAIL_USER setting.
const nodemailer = require("nodemailer");
const routing = require("./form-routing.json");

const HIDDEN = new Set(["form-name", "bot-field", "subject", "ip", "user_agent", "referrer"]);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const label = (k) => k.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
const valueOf = (v) => (v && typeof v === "object" ? v.url || JSON.stringify(v) : v == null ? "" : String(v));

function buildSubject(form, d, emergency) {
  const where = [d["property-address"], d.unit && `Unit ${d.unit}`].filter(Boolean).join(", ");
  if (emergency) return `🚨 EMERGENCY maintenance: ${d["issue-type"] || "Issue"} at ${where || "property"}`;
  if (form === "maintenance") return `Maintenance request (${d.urgency || "not set"}): ${where || d.name || ""}`;
  if (form === "rental-analysis") return `New owner lead: ${d["property-address"] || ""} (${[d["first-name"], d["last-name"]].filter(Boolean).join(" ")})`;
  if (form === "contact") return `Website message from ${d.name || "visitor"} (${d.topic || "general"})`;
  return `New ${form} submission`;
}

function recipientsFor(key, me) {
  const list = routing[key] || routing.default || [];
  return [...new Set(list.map((x) => (String(x).trim().toLowerCase() === "me" ? me : String(x).trim())).filter(Boolean))];
}

exports.handler = async (event) => {
  try {
    const { payload } = JSON.parse(event.body || "{}");
    if (!payload) return { statusCode: 200, body: "no payload" };
    const form = payload.form_name;
    const d = payload.data || {};
    const emergency = form === "maintenance" && String(d.urgency || "").toUpperCase().startsWith("EMERGENCY");

    const user = process.env.GMAIL_USER;
    const pass = process.env.GMAIL_APP_PASSWORD;
    if (!user || !pass) {
      console.error("Missing GMAIL_USER / GMAIL_APP_PASSWORD environment variables");
      return { statusCode: 500, body: "email not configured" };
    }

    const to = recipientsFor(emergency ? "emergency" : form, user);
    if (!to.length) return { statusCode: 200, body: "no recipients configured" };

    const rows = Object.entries(d).filter(([k]) => !HIDDEN.has(k));
    const text = (emergency ? "EMERGENCY maintenance request, please respond ASAP\n\n" : "") +
      rows.map(([k, v]) => `${label(k)}: ${valueOf(v)}`).join("\n");
    const html =
      (emergency
        ? `<div style="background:#c0392b;color:#fff;padding:14px 18px;border-radius:8px;font:600 18px Arial">🚨 EMERGENCY maintenance request: please respond ASAP</div>`
        : "") +
      `<table style="border-collapse:collapse;font:14px Arial;margin-top:12px">` +
      rows
        .map(([k, v]) => {
          const val = valueOf(v);
          const shown = /^https?:\/\//.test(val) ? `<a href="${esc(val)}">${esc(val)}</a>` : esc(val).replace(/\n/g, "<br>");
          return `<tr><td style="padding:6px 12px;background:#f4f8fa;font-weight:600;vertical-align:top">${esc(label(k))}</td><td style="padding:6px 12px">${shown}</td></tr>`;
        })
        .join("") +
      `</table><p style="font:12px Arial;color:#888;margin-top:14px">Sent from the ${esc(form)} form on the TBPE website. Reply to this email to reach the sender.</p>`;

    const transporter = nodemailer.createTransport({ service: "gmail", auth: { user, pass } });
    await transporter.sendMail({
      from: `"${routing.fromName || "Website"}" <${user}>`,
      to: to.join(", "),
      replyTo: d.email || undefined,
      subject: buildSubject(form, d, emergency),
      text,
      html,
      priority: emergency ? "high" : "normal",
    });
    return { statusCode: 200, body: `sent to ${to.length}` };
  } catch (err) {
    console.error("Form routing failed:", err);
    return { statusCode: 500, body: "error" };
  }
};
