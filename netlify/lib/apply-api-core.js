// Public rental-application API (used by functions/apply-api.mjs at /api/apply/*).
const A = require("./applications.js");

const json = (status, body) => ({ statusCode: status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }, body: JSON.stringify(body) });

async function handle(event) {
  try {
    const route = (event.path || "").replace(/^.*?\/(api\/apply|\.netlify\/functions\/[^/]+)\/?/, "");
    const parts = route.split("/").filter(Boolean);
    const method = event.httpMethod;
    const s = A.store(event);
    let body = {};
    if (event.body) { try { body = JSON.parse(event.body); } catch { return json(400, { error: "Bad request" }); } }
    const c = A.cfg();

    if (parts[0] === "config" && method === "GET") {
      return json(200, { fee: c.fee, currency: c.currency, feeNote: c.feeNote || "" });
    }

    if (parts[0] === "submit" && method === "POST") {
      if (body.website) return json(200, { ok: true, id: "0" }); // honeypot: pretend success
      if (JSON.stringify(body).length > 60000) return json(413, { error: "Application is too large" });
      const errors = A.validate(body);
      if (errors.length) return json(400, { error: "Please complete the required fields.", fields: errors });
      const h = event.headers || {};
      const rec = await A.createApplication(s, body, { ip: h["x-nf-client-connection-ip"] || h["x-forwarded-for"] || "" });
      try { await A.emailNew(event, rec); } catch (e) { console.error("Application email failed:", e.message); }
      return json(201, { ok: true, id: rec.id, payToken: A.payToken(rec.id), fee: c.fee, paypalUrl: A.paypalLink(event, rec.id) });
    }

    if (parts[0] === "status" && method === "GET") {
      const q = event.queryStringParameters || {};
      if (!A.checkPayToken(q.id, q.t)) return json(403, { error: "This payment link is invalid or expired. Call 813.390.0893." });
      const rec = await A.getApplication(s, q.id);
      if (!rec) return json(404, { error: "Application not found" });
      return json(200, { id: rec.id, firstName: rec.firstName, fee: rec.fee.amount, paid: rec.fee.status === "paid", paypalUrl: A.paypalLink(event, rec.id) });
    }

    if (parts[0] === "doc" && method === "POST") {
      if (!A.checkPayToken(body.id, body.token)) return json(403, { error: "Invalid session" });
      try {
        const rec = await A.saveEsaDoc(s, body.id, body.doc);
        return rec ? json(200, { ok: true }) : json(404, { error: "Not found" });
      } catch (e) { return json(413, { error: "That file is too large. Please send it to us by email instead." }); }
    }

    if (parts[0] === "choice" && method === "POST") {
      if (!A.checkPayToken(body.id, body.token)) return json(403, { error: "Invalid payment session" });
      const m = body.method === "Zelle" ? "Zelle" : body.method === "PayPal" ? "PayPal" : "";
      if (!m) return json(400, { error: "Unknown payment method" });
      const before = await A.getApplication(s, body.id);
      if (!before) return json(404, { error: "Application not found" });
      const rec = await A.setFeeChoice(s, body.id, m);
      if (m === "Zelle" && before.fee.choice !== "Zelle" && rec.fee.status !== "paid") {
        try { await A.emailZelle(event, rec); } catch (e) { console.error("Zelle email failed:", e.message); }
      }
      return json(200, { ok: true });
    }

    // Fee payments are confirmed by staff in the portal ("Mark paid"), so there is no public "paid" route.

    return json(404, { error: "Unknown route" });
  } catch (err) {
    console.error("Apply API error:", err && err.message); // never log the body (contains SSN)
    return json(500, { error: "Something went wrong saving your application. Please try again or call 813.390.0893." });
  }
}
module.exports = { handle };
