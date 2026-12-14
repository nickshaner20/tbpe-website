// Core logic for the staff maintenance portal API (used by functions/staff-api.mjs).
const P = require("./portal.js");

const json = (status, body, headers = {}) => ({
  statusCode: status,
  headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers },
  body: JSON.stringify(body),
});
const STATUS_LABEL = { new: "New", assigned: "Assigned", scheduled: "Scheduled", in_progress: "In progress",
  waiting: "Waiting", completed: "Completed", cancelled: "Cancelled" };

function detailsText(r) {
  return [
    `Request #${r.id} (${r.priority.toUpperCase()})`,
    `Property: ${r.propertyAddress}${r.unit ? ", Unit " + r.unit : ""}`,
    `Issue: ${r.issueType}`,
    `Description: ${r.description}`,
    r.scheduledFor ? `Scheduled for: ${r.scheduledFor.replace("T", " ")}` : "",
    `Tenant: ${r.tenantName}${r.tenantPhone ? ", " + r.tenantPhone : ""}`,
    `Entry permission: ${r.permissionToEnter || "not specified"}`,
    r.pets ? `Pets: ${r.pets}` : "",
    r.bestTime ? `Best time: ${r.bestTime}` : "",
    r.photoUrl ? `Photo: ${r.photoUrl}` : "",
  ].filter(Boolean).join("\n");
}

async function handle(event) {
  try {
    const route = (event.path || "").replace(/^.*?\/(api\/portal|\.netlify\/functions\/[^/]+)\/?/, "");
    const parts = route.split("/").filter(Boolean);
    const method = event.httpMethod;
    const s = P.store(event);
    let body = {};
    if (event.body) { try { body = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, "base64").toString() : event.body); } catch { body = {}; } }

    // ---- public: login link + verify ----
    if (parts[0] === "login" && method === "POST") {
      const staff = P.findStaff(body.email);
      if (staff) {
        const link = `${P.siteUrl(event)}/api/portal/verify?t=${encodeURIComponent(P.loginToken(staff.email))}`;
        await P.sendMail({
          to: staff.email,
          subject: "Your TBPE maintenance portal sign-in link",
          text: `Hi ${staff.name},\n\nClick to sign in to the maintenance portal (link works for 30 minutes):\n${link}\n\nIf you didn't ask for this, ignore this email.`,
          html: `<p>Hi ${P.esc(staff.name)},</p><p><a href="${P.esc(link)}" style="background:#13b5a6;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:600">Sign in to the maintenance portal</a></p><p style="color:#888;font-size:13px">This link works for 30 minutes. If you didn't ask for it, ignore this email.</p>`,
        });
      }
      return json(200, { ok: true }); // same answer either way
    }
    if (parts[0] === "verify" && method === "GET") {
      const p = P.verify((event.queryStringParameters || {}).t, "login");
      const staff = p && P.findStaff(p.e);
      if (!staff) return { statusCode: 302, headers: { Location: "/portal/?expired=1" }, body: "" };
      return { statusCode: 302, headers: { Location: "/portal/", "Set-Cookie": P.sessionCookie(staff.email), "Cache-Control": "no-store" }, body: "" };
    }
    if (parts[0] === "logout") return json(200, { ok: true }, { "Set-Cookie": P.clearCookie() });

    // ---- everything else needs a signed-in staff member ----
    const user = P.sessionUser(event);
    if (!user) return json(401, { error: "Not signed in" });

    if (parts[0] === "me") return json(200, { user, staff: P.staffList().map((x) => x.name) });

    if (parts[0] === "vendors") {
      if (method === "GET") return json(200, await P.getVendors(s));
      if (method === "PUT") return json(200, await P.saveVendors(s, body.vendors));
    }

    if (parts[0] === "requests") {
      const id = parts[1];
      if (!id && method === "GET") {
        const list = await P.listRequests(s);
        list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        return json(200, list);
      }
      if (!id && method === "POST") {
        const rec = await P.createRequest(s, { ...body, source: body.source || "phone/manual" }, user.name);
        return json(201, rec);
      }
      if (id && !parts[2] && method === "GET") {
        const rec = await P.getRequest(s, id);
        return rec ? json(200, rec) : json(404, { error: "Not found" });
      }
      if (id && !parts[2] && method === "PATCH") {
        const rec = await P.updateRequest(s, id, body, user);
        return rec ? json(200, rec) : json(404, { error: "Not found" });
      }
      if (id && parts[2] === "notes" && method === "POST") {
        const rec = await P.addNote(s, id, body.text, user);
        return rec ? json(200, rec) : json(404, { error: "Not found" });
      }
      if (id && parts[2] === "email-vendor" && method === "POST") {
        const rec = await P.getRequest(s, id);
        if (!rec) return json(404, { error: "Not found" });
        const vendor = (await P.getVendors(s)).find((v) => v.id === rec.vendorId);
        if (!vendor || !vendor.email) return json(400, { error: "Assign a vendor with an email address first." });
        const lines = [body.message ? String(body.message).trim() + "\n" : "", detailsText(rec)];
        if (body.includeAccess && rec.accessInstructions) lines.push(`Access instructions: ${rec.accessInstructions}`);
        lines.push(`\nPlease reply to confirm. Thank you,\n${user.name}\nTampa Bay Property Experts`);
        await P.sendMail({
          to: vendor.email, replyTo: user.email,
          subject: `Work order #${rec.id}: ${rec.issueType} at ${rec.propertyAddress}`,
          text: lines.filter(Boolean).join("\n"),
        });
        return json(200, await P.logHistory(s, rec, user.name, `Work order emailed to ${vendor.name}${body.includeAccess ? " (with access info)" : ""}`));
      }
      if (id && parts[2] === "notify-tenant" && method === "POST") {
        const rec = await P.getRequest(s, id);
        if (!rec) return json(404, { error: "Not found" });
        if (!rec.tenantEmail) return json(400, { error: "This request has no tenant email." });
        const msg = String(body.message || "").trim();
        if (!msg) return json(400, { error: "Write a message first." });
        await P.sendMail({
          to: rec.tenantEmail, replyTo: user.email,
          subject: `Update on your maintenance request #${rec.id}`,
          text: `Hi ${rec.tenantName || "there"},\n\n${msg}\n\nRequest #${rec.id}: ${rec.issueType} at ${rec.propertyAddress}\n\n${user.name}\nTampa Bay Property Experts`,
        });
        return json(200, await P.logHistory(s, rec, user.name, `Tenant emailed: "${msg.slice(0, 120)}${msg.length > 120 ? "…" : ""}"`));
      }
    }
    if (parts[0] === "applications") {
      const A = require("./applications.js");
      const as = A.store(event);
      const id = parts[1], act = parts[2];
      if (!id && method === "GET") return json(200, { list: await A.listApplications(as), fee: A.cfg().fee });
      if (id && !act && method === "GET") {
        const rec = await A.getApplication(as, id);
        return rec ? json(200, rec) : json(404, { error: "Not found" });
      }
      if (id && !act && method === "PATCH") {
        const rec = await A.updateApplication(as, id, body, user);
        return rec ? json(200, rec) : json(404, { error: "Not found" });
      }
      if (id && !act && method === "DELETE") {
        return (await A.deleteApplication(as, id)) ? json(200, { ok: true }) : json(404, { error: "Not found" });
      }
      if (id && act === "notes" && method === "POST") {
        const rec = await A.addAppNote(as, id, body.text, user);
        return rec ? json(200, rec) : json(404, { error: "Not found" });
      }
      if (id && act === "reveal" && method === "POST") {
        try {
          const r = await A.revealSecure(as, id, user);
          if (!r) return json(404, { error: "Not found" });
          return json(200, { secure: r.secure, rec: await A.getApplication(as, id) });
        } catch (e) { return json(400, { error: e.message }); }
      }
      if (id && act === "delete-ssn" && method === "POST") {
        const rec = await A.deleteSecure(as, id, user);
        return rec ? json(200, rec) : json(404, { error: "Not found" });
      }
      if (id && act === "mark-paid" && method === "POST") {
        const rec = await A.markPaid(as, id, { method: body.method || "Other", ref: body.ref, amount: body.amount, verified: true }, user.name);
        return rec ? json(200, rec) : json(404, { error: "Not found" });
      }
      if (id && act === "doc" && method === "GET") {
        const r = await A.getEsaDoc(as, id, user);
        return r ? json(200, r) : json(404, { error: "Not found" });
      }
      if (id && act === "pay-link" && method === "GET") return json(200, { link: A.payLink(event, id) });
    }

    return json(404, { error: "Unknown route" });
  } catch (err) {
    console.error("Portal API error:", err);
    return json(500, { error: "Something went wrong. Please try again." });
  }
}
module.exports = { handle };
