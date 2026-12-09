// Public "Manage my plan" lookup. No Deno imports, so the app tests can run this file.
// A name or a street address is not a contact. Only an email or a US mobile number matches.

export interface PlanContact {
  email: string;
  phone: string;
}

export const MANAGE_PLAN_MESSAGE = "If we found a match, we sent a link to manage your plan. Check your email or texts.";
export const MANAGE_PLAN_IP_LIMIT = 15;
export const MANAGE_PLAN_CONTACT_LIMIT = 5;
export const MANAGE_PLAN_WINDOW_SECONDS = 60 * 60;
export const MANAGE_PLAN_MATCH_CAP = 3;

const LEAD_KEY = /^[a-zA-Z0-9]{16,64}$/;

export function validLeadKey(key: string): boolean {
  return LEAD_KEY.test(key);
}

/** Page a contractor can put on their site. Empty when the key is missing or not the public form key. */
export function managePlanPageUrl(appBase: string, leadKey: string | null | undefined): string {
  const key = String(leadKey ?? "").trim();
  if (!LEAD_KEY.test(key)) return "";
  return `${appBase.replace(/\/$/, "")}/manage.html?k=${encodeURIComponent(key)}`;
}

export function contactEmail(raw: string): string {
  const s = raw.trim().toLowerCase();
  if (s.length < 6 || s.length > 160) return "";
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s)) return "";
  return s;
}

/** True when an ILIKE of this email cannot turn `_` or `%` into a wildcard. */
export function emailIsExactIlike(email: string): boolean {
  return email.length > 0 && !/[_%\\]/.test(email);
}

/**
 * US mobile numbers become 10 digits. A leading 1 is dropped.
 * A trailing extension (ext 12, x12) is ignored. Anything else is not a phone.
 */
export function phoneDigits(raw: string): string {
  const withoutExt = raw.replace(/(?:ext\.?|extension|x)\s*\d+\s*$/i, "");
  const d = withoutExt.replace(/\D/g, "");
  if (d.length === 10) return d;
  if (d.length === 11 && d.startsWith("1")) return d.slice(1);
  return "";
}

/** One field. An @ is an email. Letters that are not a phone extension are a name or address, which do not match. */
export function parseContact(raw: string): PlanContact {
  const text = String(raw ?? "").trim().slice(0, 160);
  if (!text) return { email: "", phone: "" };
  if (text.includes("@")) return { email: contactEmail(text), phone: "" };
  const withoutExt = text.replace(/(?:ext\.?|extension|x)\s*\d+\s*$/i, "");
  if (/[a-z]/i.test(withoutExt)) return { email: "", phone: "" };
  return { email: "", phone: phoneDigits(text) };
}

export function contactLimitKey(contact: PlanContact): string {
  if (contact.email) return `e:${contact.email}`.slice(0, 80);
  if (contact.phone) return `p:${contact.phone}`.slice(0, 80);
  return "";
}

export function customerMatchesContact(
  customer: { email?: string | null; phone?: string | null },
  contact: PlanContact,
): boolean {
  if (contact.email) return String(customer.email ?? "").trim().toLowerCase() === contact.email;
  if (contact.phone) return phoneDigits(String(customer.phone ?? "")) === contact.phone && contact.phone.length === 10;
  return false;
}

/** The text or email body. It carries the existing portal link and no plan price. */
export function planLinkMessage(input: { first: string; business: string; portal: string }): string {
  const first = (input.first.trim().split(/\s+/)[0] || "there").replace(/[\r\n]/g, "").slice(0, 40);
  const business = (input.business.trim() || "Your contractor").replace(/[\r\n]/g, "").slice(0, 80);
  return `Hi ${first}, ${business} sent a private link to view your plan, update the card on file, or cancel. ${input.portal}`;
}

export function managePlanAgainSentence(url: string): string {
  if (!url) return "";
  return `To get this link again later, open Manage my plan and enter the email or mobile number on your account: ${url}`;
}
