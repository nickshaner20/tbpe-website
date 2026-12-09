// Runs automatically on every verified Netlify Forms submission.
// 1) Maintenance requests are saved to the staff maintenance portal.
// 2) Each form is emailed to the right people (form-routing.json, editable at /admin).
// 3) Tenants get a confirmation email with their request number.
const P = require("../lib/portal.js");

const HIDDEN = new Set(["form-name", "bot-field", "subject", "ip", "user_agent", "referrer"]);
const label = (k) => k.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
const valueOf = (v) => (v && typeof v === "object" ? v.url || JSON.stringify(v) : v == null ? "" : String(v));

function buildSubject(form, d, emergency, id) {
  const where = [d["property-address"], d.unit && `Unit ${d.unit}`].filter(Boolean).join(", ");
  const num = id ? ` #${id}` : "";
  if (emergency) return `🚨 EMERGENCY maintenance${num}: ${d["issue-type"] || "Issue"} at ${where || "property"}`;
  if (form === "maintenance") return `Maintenance request${num} (${d.urgency || "not set"}): ${where || d.name || ""}`;
  if (form === "rental-analysis") return `New owner lead: ${d["property-address"] || ""} (${[d["first-name"], d["last-name"]].filter(Boolean).join(" ")})`;
  if (form === "contact") return `Website message from ${d.name || "visitor"} (${d.topic || "general"})`;
  return `New ${form} submission`;
}

exports.handler = async (event) => {
  let payload;
  try { payload = JSON.parse(event.body || "{}").payload; } catch { payload = null; }
  if (!payload) return { statusCode: 200, body: "no payload" };
  const form = payload.form_name;
  const d = payload.data || {};
  const emergency = form === "maintenance" && String(d.urgency || "").toUpperCase().startsWith("EMERGENCY");

  if (!P.me() || !process.env.GMAIL_APP_PASSWORD) {
    console.error("Missing GMAIL_USER / GMAIL_APP_PASSWORD environment variables");
  }

  // 1) Save maintenance requests to the portal (never let a storage problem block the emails)
  let rec = null;
  if (form === "maintenance") {
    try { rec = await P.createRequest(P.store(event), d, "Website"); }
    catch (err) { console.error("Could not save request to portal:", err); }
  }

  // 2) Email the team
  try {
    const to = P.recipients(emergency ? "emergency" : form);
    const rows = Object.entries(d).filter(([k]) => !HIDDEN.has(k));
    const portalLink = rec ? `${P.siteUrl(event) || "https://tbpe-website.netlify.app"}/portal/#${rec.id}` : "";
    const text = (emergency ? "EMERGENCY maintenance request, please respond ASAP\n\n" : "") +
      rows.map(([k, v]) => `${label(k)}: ${valueOf(v)}`).join("\n") +
      (portalLink ? `\n\nOpen in maintenance portal: ${portalLink}` : "");
    const html =
      (emergency ? `<div style="background:#c0392b;color:#fff;padding:14px 18px;border-radius:8px;font:600 18px Arial">🚨 EMERGENCY maintenance request: please respond ASAP</div>` : "") +
      `<table style="border-collapse:collapse;font:14px Arial;margin-top:12px">` +
      rows.map(([k, v]) => {
        const val = valueOf(v);
        const shown = /^https?:\/\//.test(val) ? `<a href="${P.esc(val)}">${P.esc(val)}</a>` : P.esc(val).replace(/\n/g, "<br>");
        return `<tr><td style="padding:6px 12px;background:#f4f8fa;font-weight:600;vertical-align:top">${P.esc(label(k))}</td><td style="padding:6px 12px">${shown}</td></tr>`;
      }).join("") + `</table>` +
      (portalLink ? `<p style="margin-top:16px"><a href="${P.esc(portalLink)}" style="background:#13b5a6;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font:600 14px Arial">Open request #${rec.id} in the maintenance portal</a></p>` : "") +
      `<p style="font:12px Arial;color:#888;margin-top:14px">Sent from the ${P.esc(form)} form on the TBPE website. Reply to this email to reach the sender.</p>`;
    if (to.length) {
      await P.sendMail({ to, replyTo: d.email || undefined, subject: buildSubject(form, d, emergency, rec && rec.id), text, html, priority: emergency ? "high" : "normal" });
    }
  } catch (err) { console.error("Team email failed:", err); }

  // 3) Confirmation to the tenant
  if (form === "maintenance" && d.email && /@/.test(d.email)) {
    try {
      const num = rec ? ` #${rec.id}` : "";
      await P.sendMail({
        to: d.email, replyTo: P.me(),
        subject: `We received your maintenance request${num}`,
        text: `Hi ${d.name || "there"},\n\nThanks, we received your maintenance request${num} for ${d["property-address"] || "your home"}${d.unit ? ", Unit " + d.unit : ""}.\n\nIssue: ${d["issue-type"] || ""}\nUrgency: ${d.urgency || ""}\n\n` +
          (emergency ? "Because you marked this as an emergency, our whole team has been alerted. If anyone is in danger (fire, gas smell), call 911.\n\n" : "Our team will follow up to schedule the repair.\n\n") +
          `Please keep your request number${num} for reference.\n\nTampa Bay Property Experts`,
      });
    } catch (err) { console.error("Tenant confirmation failed:", err); }
  }

  return { statusCode: 200, body: "ok" };
};
