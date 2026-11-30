// Quo API (2026-03-30). Docs: POST /messages and GET /phone-numbers on https://api.quo.com.
// Authorization is the API key itself. Quo-Api-Version is required.
// `from` is a phone number id (PN...), not an E.164 number.
import { admin, HttpError } from "./util.ts";
import { isE164, quoFailureReason } from "./smsRoute.ts";
import { decryptApiKey as decryptPacked, encryptApiKey as encryptPacked } from "./quoCrypto.ts";

export const QUO_API = "https://api.quo.com";
export const QUO_VERSION = "2026-03-30";

export interface QuoNumber {
  id: string;
  name: string;
  phoneNumber: string;
  formattedNumber: string | null;
}

export interface QuoSendResult {
  sent: boolean;
  reason?: string;
  provider: "quo";
  optedOut?: boolean;
}

export type QuoReady =
  | { ok: false; reason?: string }
  | { ok: true; apiKey: string; phoneNumberId: string; phoneNumber: string };

export function cleanQuoKey(raw: unknown): string {
  const key = String(raw ?? "").trim().replace(/^Bearer\s+/i, "").trim();
  if (key.length < 8 || key.length > 400 || /[\s]/.test(key)) throw new HttpError(400, "Paste the API key from Quo.");
  return key;
}

export function quoHeaders(apiKey: string): HeadersInit {
  return { Authorization: apiKey, "Quo-Api-Version": QUO_VERSION, "Content-Type": "application/json" };
}

function keySecret(): string {
  const secret = Deno.env.get("QUO_KEY_SECRET") ?? "";
  if (secret.length < 16) throw new HttpError(500, "Quo key storage is not set up (QUO_KEY_SECRET).");
  return secret;
}

export function encryptApiKey(plain: string, secret = keySecret()): Promise<string> {
  return encryptPacked(plain, secret);
}

export function decryptApiKey(packed: string, secret = keySecret()): Promise<string> {
  return decryptPacked(packed, secret);
}

/** A saved Quo number, ready to send. A row that cannot be decrypted does not fall back quietly. A missing table does. */
export async function quoForSending(ownerId: string): Promise<QuoReady> {
  const db = admin();
  const { data, error } = await db.from("business_quo").select("api_key_enc, phone_number_id, phone_number, connected_at").eq("owner_id", ownerId).maybeSingle();
  if (error || !data) {
    if (error) console.error("quo lookup", error);
    return { ok: false };
  }
  if (!data.connected_at || !data.phone_number_id || !data.phone_number || !data.api_key_enc) return { ok: false };
  let secret = "";
  try { secret = keySecret(); } catch {
    return { ok: false, reason: "Quo key storage is not set up (QUO_KEY_SECRET)." };
  }
  try {
    return { ok: true, apiKey: await decryptApiKey(String(data.api_key_enc), secret), phoneNumberId: String(data.phone_number_id), phoneNumber: String(data.phone_number) };
  } catch {
    return { ok: false, reason: "The saved Quo key could not be read. Disconnect Quo and connect it again." };
  }
}

export async function listQuoNumbers(apiKey: string): Promise<QuoNumber[]> {
  const out: QuoNumber[] = [];
  let after: string | null = null;
  for (let page = 0; page < 10; page++) {
    const url = new URL("/phone-numbers", QUO_API);
    url.searchParams.set("limit", "50");
    if (after) url.searchParams.set("after", after);
    const r = await fetch(url, { headers: quoHeaders(apiKey) });
    const text = await r.text();
    if (r.status === 401 || r.status === 403) throw new HttpError(400, "That API key was not accepted by Quo. Check the key and try again.");
    if (!r.ok) throw new HttpError(502, quoFailureReason(r.status, text).reason);
    let body: { data?: unknown; nextCursor?: unknown };
    try { body = JSON.parse(text); } catch { throw new HttpError(502, "Quo returned an unexpected response."); }
    const rows = Array.isArray(body.data) ? body.data : [];
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const n = row as { id?: unknown; name?: unknown; phoneNumber?: unknown; formattedNumber?: unknown };
      if (typeof n.id !== "string" || !n.id.startsWith("PN")) continue;
      if (typeof n.phoneNumber !== "string" || !isE164(n.phoneNumber)) continue;
      out.push({
        id: n.id,
        name: typeof n.name === "string" ? n.name : "",
        phoneNumber: n.phoneNumber,
        formattedNumber: typeof n.formattedNumber === "string" ? n.formattedNumber : null,
      });
    }
    after = typeof body.nextCursor === "string" && body.nextCursor ? body.nextCursor : null;
    if (!after) break;
  }
  return out;
}

export async function postQuoMessage(apiKey: string, from: string, to: string, content: string): Promise<QuoSendResult> {
  if (!from.startsWith("PN")) return { sent: false, provider: "quo", reason: "Quo is not connected. Connect it under Integrations, or text from your phone." };
  if (!isE164(to)) return { sent: false, provider: "quo", reason: "No valid phone number" };
  if (content.length < 1 || content.length > 1600) return { sent: false, provider: "quo", reason: "That text is too long for Quo (1,600 characters)." };
  let r: Response;
  try {
    r = await fetch(new URL("/messages", QUO_API), {
      method: "POST",
      headers: quoHeaders(apiKey),
      body: JSON.stringify({ content, from, to: [to] }),
    });
  } catch (e) {
    console.error("quo send", e);
    return { sent: false, provider: "quo", reason: "Could not reach Quo. Try again." };
  }
  const text = await r.text();
  if (r.status === 202) return { sent: true, provider: "quo" };
  const err = quoFailureReason(r.status, text);
  return { sent: false, provider: "quo", reason: err.reason, optedOut: err.optedOut || undefined };
}
