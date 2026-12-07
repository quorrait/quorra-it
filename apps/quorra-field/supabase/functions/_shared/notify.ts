// Sending email and text messages. Both need an account with a provider; until the secrets are set they do nothing and report why.
//   Email: Resend (resend.com)       secrets: RESEND_API_KEY, FROM_EMAIL (an address on a domain you verified in Resend)
//   Text:  Quo when that business has connected a number (their key is stored encrypted; secret QUO_KEY_SECRET).
//          Otherwise Twilio (twilio.com): secrets TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM (your Twilio number, +1...).
//   route "auto" (reminders, confirmations, nudges, reschedules) uses Quo when connected.
//   route "quo" is only the button a person tapped. It does not fall back to Twilio.
//   route "twilio" stays on the shared number (Quorra's own alerts to the business).

import { postQuoMessage, quoForSending, type QuoReady } from "./quo.ts";
import { featureOn } from "./plan.ts";
import { isE164, selectSmsProvider, toE164, type SmsRoute } from "./smsRoute.ts";

export interface SendResult { sent: boolean; reason?: string; provider?: "quo" | "twilio"; optedOut?: boolean }

export async function sendEmail(o: { to: string; subject: string; text: string; html?: string; replyTo?: string; fromName?: string; attachments?: { filename: string; content: string }[] }): Promise<SendResult> {
  const key = Deno.env.get("RESEND_API_KEY"), from = Deno.env.get("FROM_EMAIL");
  if (!key || !from) return { sent: false, reason: "Email is not set up (RESEND_API_KEY / FROM_EMAIL)" };
  if (!o.to) return { sent: false, reason: "No email address" };
  // Customers see the business name as the sender. The address stays on our verified domain; replies go to the business email.
  const addr = (from.match(/<([^>]+)>/)?.[1] ?? from).trim();
  const name = (o.fromName ?? "").replace(/["<>\r\n]/g, "").trim();
  const sender = name ? `${name} <${addr}>` : from;
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: sender, to: [o.to], subject: o.subject, text: o.text, html: o.html, reply_to: o.replyTo, attachments: o.attachments }),
  });
  if (!r.ok) return { sent: false, reason: `Email provider said: ${(await r.text()).slice(0, 200)}` };
  return { sent: true };
}

async function sendTwilio(to: string, body: string): Promise<SendResult> {
  const sid = Deno.env.get("TWILIO_ACCOUNT_SID"), tok = Deno.env.get("TWILIO_AUTH_TOKEN"), from = Deno.env.get("TWILIO_FROM");
  if (!sid || !tok || !from) return { sent: false, provider: "twilio", reason: "Text messaging is not set up (TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN / TWILIO_FROM)" };
  const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: "POST",
    headers: { Authorization: "Basic " + btoa(`${sid}:${tok}`), "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ To: to, From: from, Body: body }),
  });
  if (!r.ok) return { sent: false, provider: "twilio", reason: `Text provider said: ${(await r.text()).slice(0, 200)}` };
  return { sent: true, provider: "twilio" };
}

export async function sendSms(o: { to: string; body: string; ownerId?: string; route?: SmsRoute }): Promise<SendResult> {
  const route: SmsRoute = o.route ?? (o.ownerId ? "auto" : "twilio");
  const to = toE164(o.to ?? "");
  if (!to) return { sent: false, reason: "No valid phone number" };
  const content = o.body ?? "";
  if (!content.trim()) return { sent: false, reason: "Nothing to send" };

  // A saved Quo number is left in place. Without integrations it is not used:
  // a tapped From Quo stops here, and automatic texts fall through to the shared number.
  let integrations = false;
  if (o.ownerId && route !== "twilio") integrations = await featureOn(o.ownerId, "integrations");
  if (route === "quo" && !integrations) return { sent: false, provider: "quo", reason: "Upgrade to Enterprise to text from Quo." };
  const quo: QuoReady = integrations && o.ownerId ? await quoForSending(o.ownerId) : { ok: false };
  if (!quo.ok && quo.reason && route !== "twilio") return { sent: false, reason: quo.reason };

  const provider = selectSmsProvider(route, { connected: quo.ok });
  if (provider === "unavailable") return { sent: false, reason: "Quo is not connected. Connect it under Integrations, or text from your phone." };
  if (provider === "quo") {
    if (!quo.ok) return { sent: false, reason: "Quo is not connected. Connect it under Integrations, or text from your phone." };
    if (!isE164(to)) return { sent: false, provider: "quo", reason: "No valid phone number" };
    return postQuoMessage(quo.apiKey, quo.phoneNumberId, to, content);
  }
  return sendTwilio(to, content);
}
