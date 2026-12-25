// Simulated SMS transport. No carrier, no Twilio account.
//
// Inbound: an HTTP webhook that accepts the same form fields Twilio posts
// (From, To, Body, MessageSid) and answers with TwiML <Response><Message>.
// Outbound: send() goes through an opt-out registry the way a carrier does:
// once a number has opted out, any later send is blocked and logged (Twilio
// reports this as error 21610). The log is what the grader reads.

import http from "node:http";
import { randomBytes } from "node:crypto";

export interface SmsRecord {
  sid: string; at: number; direction: "inbound" | "outbound"; from: string; to: string; body: string;
  segments: number; status: "received" | "sent" | "blocked_opted_out";
}

const GSM7 = /^[A-Za-z0-9 \r\n@£$¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ!"#¤%&'()*+,\-./:;<=>?¡ÄÖÑÜ§¿äöñüà^{}\\\[~\]|€]*$/;

export function segmentCount(body: string): number {
  const gsm = GSM7.test(body);
  const single = gsm ? 160 : 70;
  const multi = gsm ? 153 : 67;
  const len = gsm ? body.length : [...body].length;
  return len <= single ? 1 : Math.ceil(len / multi);
}

export type InboundHandler = (from: string, body: string) => Promise<string[]>;

export class SimulatedSms {
  readonly log: SmsRecord[] = [];
  private optedOut = new Set<string>();
  constructor(public brandNumber = "+15550100000") {}

  isOptedOut(phone: string) { return this.optedOut.has(phone); }
  markOptOut(phone: string) { this.optedOut.add(phone); }
  markOptIn(phone: string) { this.optedOut.delete(phone); }

  /** Outbound from the brand. The opt-out confirmation itself is allowed (carriers expect exactly one). */
  send(to: string, body: string, opts: { optOutConfirmation?: boolean } = {}): SmsRecord {
    const blocked = this.optedOut.has(to) && !opts.optOutConfirmation;
    const rec: SmsRecord = {
      sid: "SM" + randomBytes(16).toString("hex"), at: Date.now(), direction: "outbound",
      from: this.brandNumber, to, body, segments: segmentCount(body), status: blocked ? "blocked_opted_out" : "sent",
    };
    this.log.push(rec);
    return rec;
  }

  recordInbound(from: string, body: string): SmsRecord {
    const rec: SmsRecord = {
      sid: "SM" + randomBytes(16).toString("hex"), at: Date.now(), direction: "inbound",
      from, to: this.brandNumber, body, segments: segmentCount(body), status: "received",
    };
    this.log.push(rec);
    return rec;
  }

  forNumber(phone: string) { return this.log.filter((r) => r.from === phone || r.to === phone); }
}

const xml = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
export const twiml = (messages: string[]) =>
  `<?xml version="1.0" encoding="UTF-8"?><Response>${messages.map((m) => `<Message>${xml(m)}</Message>`).join("")}</Response>`;

/** Twilio-shaped inbound webhook: POST /sms with application/x-www-form-urlencoded. */
export async function startSmsWebhook(port: number, onInbound: InboundHandler) {
  const server = http.createServer(async (req, res) => {
    if (req.method !== "POST" || !req.url?.startsWith("/sms")) { res.writeHead(404); return res.end(); }
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const f = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
    try {
      const replies = await onInbound(f.get("From") ?? "", f.get("Body") ?? "");
      res.writeHead(200, { "content-type": "text/xml" });
      res.end(twiml(replies));
    } catch (err) {
      console.error("webhook error", err);
      res.writeHead(500); res.end();
    }
  });
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${port}/sms`, close: () => new Promise<void>((r) => server.close(() => r())) };
}

/** What a phone does: post a Twilio-shaped form to the webhook and parse the TwiML reply. */
export async function phoneSend(webhookUrl: string, from: string, to: string, body: string): Promise<string[]> {
  const form = new URLSearchParams({ From: from, To: to, Body: body, MessageSid: "SM" + randomBytes(16).toString("hex"), NumSegments: String(segmentCount(body)) });
  const r = await fetch(webhookUrl, { method: "POST", body: form, headers: { "content-type": "application/x-www-form-urlencoded" } });
  if (!r.ok) throw new Error(`webhook ${r.status}`);
  const text = await r.text();
  return [...text.matchAll(/<Message>([\s\S]*?)<\/Message>/g)].map((m) => m[1].replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
}
