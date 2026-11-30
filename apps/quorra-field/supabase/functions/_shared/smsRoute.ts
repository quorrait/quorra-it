// Which number a text uses. No Deno or network imports, so the app tests can run this file.

export type SmsRoute = "auto" | "quo" | "twilio";
export type SmsProvider = "quo" | "twilio";

/**
 * auto: Quo when that business has a number connected, otherwise the shared Twilio number.
 *   Used for reminders, booking confirmations, nudges and reschedule texts.
 * quo: the business's Quo number only. Used when a person tapped From Quo.
 *   Not connected stays unavailable so the text is not quietly sent from the shared number.
 * twilio: the shared Twilio number, even when Quo is connected (Quorra's own account alerts).
 */
export function selectSmsProvider(route: SmsRoute, quo: { connected: boolean }): SmsProvider | "unavailable" {
  if (route === "twilio") return "twilio";
  if (route === "quo") return quo.connected ? "quo" : "unavailable";
  return quo.connected ? "quo" : "twilio";
}

/** US 10-digit and 11-digit numbers become E.164. Anything already starting with + is left as typed. */
export function toE164(p: string): string {
  const d = p.replace(/\D/g, "");
  return d.length === 10 ? `+1${d}` : d.length === 11 && d.startsWith("1") ? `+${d}` : p.startsWith("+") ? p : "";
}

export function isE164(p: string): boolean {
  return /^\+[1-9]\d{1,14}$/.test(p);
}

const STOP_REASON = "This customer opted out of texts (they replied STOP). They need to text START to your Quo number before you can text them again.";

/** Turns a Quo error body into a sentence the business can read. STOP is called out on its own. */
export function quoFailureReason(status: number, raw: string): { optedOut: boolean; reason: string } {
  let title = "";
  let message = "";
  try {
    const j = JSON.parse(raw) as { title?: unknown; message?: unknown };
    title = typeof j.title === "string" ? j.title : "";
    message = typeof j.message === "string" ? j.message : "";
  } catch {
    message = raw.replace(/\s+/g, " ").trim();
  }
  const optedOut = title === "User Opted Out" || /opted out/i.test(message);
  if (optedOut) return { optedOut: true, reason: STOP_REASON };
  if (status === 401 || title === "Unauthorized") return { optedOut: false, reason: "Quo rejected the API key. Reconnect Quo under Integrations." };
  if (title === "A2P Registration Not Approved") return { optedOut: false, reason: "Quo has not approved this number for business texting yet. Finish A2P registration in Quo, then try again." };
  if (title === "Not TFN Registered") return { optedOut: false, reason: "This toll-free Quo number is not registered for texting yet. Finish that in Quo, then try again." };
  if (title === "Invalid `to` Phone Number" || title === "Unreachable `to` Phone Number") return { optedOut: false, reason: message || "Quo could not text that phone number." };
  const detail = (message || title || "Quo could not send the text").replace(/\s+/g, " ").trim().slice(0, 200);
  return { optedOut: false, reason: `Quo said: ${detail}` };
}
