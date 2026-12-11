// Staff maintenance portal API (Netlify Functions 2.0, strongly consistent storage).
// Reached at /api/portal/* via the rewrite in netlify.toml.
import { getStore } from "@netlify/blobs";
import nodemailer from "nodemailer";
globalThis.__tbpeNodemailer = nodemailer;
import core from "../lib/portal-api-core.js";

export default async (req) => {
  const url = new URL(req.url);
  const event = {
    httpMethod: req.method,
    path: url.pathname,
    headers: Object.fromEntries(req.headers),
    queryStringParameters: Object.fromEntries(url.searchParams),
    body: req.method === "GET" || req.method === "HEAD" ? "" : await req.text(),
    __store: getStore({ name: "maintenance", consistency: "strong" }),
    __appStore: getStore({ name: "applications", consistency: "strong" }),
  };
  const r = await core.handle(event);
  return new Response(r.body, { status: r.statusCode, headers: r.headers });
};
