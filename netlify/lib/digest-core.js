// Core of the daily digest (used by functions/staff-digest.mjs): emails a summary of open & overdue maintenance requests.
const P = require("./portal.js");
const OPEN = (r) => r.status !== "completed" && r.status !== "cancelled";
const RANK = { emergency: 0, urgent: 1, soon: 2, whenever: 3 };

async function run(event) {
  try {
    const all = await P.listRequests(P.store(event));
    const open = all.filter(OPEN);
    if (!open.length) return { statusCode: 200, body: "nothing open" };
    const today = new Date().toISOString().slice(0, 10);
    const overdue = open.filter((r) => r.dueDate && r.dueDate < today);
    const unassigned = open.filter((r) => !r.assignedTo && !r.vendorName);
    open.sort((a, b) => (a.dueDate || "9").localeCompare(b.dueDate || "9") || RANK[a.priority] - RANK[b.priority]);
    const base = process.env.URL || "https://tbpe-website.netlify.app";
    const row = (r) => {
      const late = r.dueDate && r.dueDate < today;
      return `<tr style="border-top:1px solid #eee"><td style="padding:6px 8px"><a href="${base}/portal/#${r.id}">#${r.id}</a></td>` +
        `<td style="padding:6px 8px;font-weight:600;color:${r.priority === "emergency" ? "#c0392b" : "#15252f"}">${P.esc(r.priority)}</td>` +
        `<td style="padding:6px 8px">${P.esc(r.propertyAddress)}${r.unit ? ", " + P.esc(r.unit) : ""}</td>` +
        `<td style="padding:6px 8px">${P.esc(r.issueType)}</td><td style="padding:6px 8px">${P.esc(r.status.replace("_", " "))}</td>` +
        `<td style="padding:6px 8px">${P.esc(r.vendorName || r.assignedTo || "Unassigned")}</td>` +
        `<td style="padding:6px 8px;${late ? "color:#c0392b;font-weight:700" : ""}">${P.esc(r.dueDate || "")}${late ? " (overdue)" : ""}</td></tr>`;
    };
    const html = `<div style="font:14px Arial;color:#15252f"><h2 style="margin:0 0 6px">Maintenance: ${open.length} open</h2>` +
      `<p style="margin:0 0 14px">${overdue.length} overdue · ${unassigned.length} unassigned · ${open.filter((r) => r.priority === "emergency").length} emergency</p>` +
      `<table style="border-collapse:collapse;font-size:13px"><tr style="text-align:left;background:#f4f8fa"><th style="padding:6px 8px">#</th><th style="padding:6px 8px">Priority</th><th style="padding:6px 8px">Property</th><th style="padding:6px 8px">Issue</th><th style="padding:6px 8px">Status</th><th style="padding:6px 8px">Who</th><th style="padding:6px 8px">Due</th></tr>` +
      open.map(row).join("") + `</table><p style="margin-top:16px"><a href="${base}/portal/" style="background:#13b5a6;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:600">Open the maintenance portal</a></p></div>`;
    const text = `Maintenance: ${open.length} open, ${overdue.length} overdue, ${unassigned.length} unassigned\n\n` +
      open.map((r) => `#${r.id} [${r.priority}] ${r.propertyAddress} - ${r.issueType} - ${r.status} - due ${r.dueDate}${r.dueDate < today ? " (OVERDUE)" : ""}`).join("\n") + `\n\n${base}/portal/`;
    await P.sendMail({ to: P.recipients("digest"), subject: `Maintenance daily: ${open.length} open${overdue.length ? `, ${overdue.length} overdue` : ""}`, text, html });
    return { statusCode: 200, body: "sent" };
  } catch (err) {
    console.error("Digest failed:", err);
    return { statusCode: 500, body: "error" };
  }
}
module.exports = { run };
