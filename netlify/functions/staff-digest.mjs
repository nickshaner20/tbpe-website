// Daily maintenance summary email (Netlify scheduled function, 12:00 UTC = 7am Eastern in winter).
import { getStore } from "@netlify/blobs";
import nodemailer from "nodemailer";
globalThis.__tbpeNodemailer = nodemailer;
import digest from "../lib/digest-core.js";

export default async () => {
  const r = await digest.run({ __store: getStore({ name: "maintenance", consistency: "strong" }) });
  return new Response(r.body, { status: r.statusCode });
};

export const config = { schedule: "0 12 * * *" };
