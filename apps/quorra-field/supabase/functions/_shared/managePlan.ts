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

export const PORTAL_SLUG_MIN = 3;
export const PORTAL_SLUG_MAX = 40;

/**
 * Short names that must not be a contractor's public link.
 * Keep this list in public/brand.js and in supabase/migrations/0072_portal_slug.sql.
 */
export const RESERVED_PORTAL_SLUGS = [
  "about", "account", "admin", "api", "app", "assets", "auth", "billing", "blog", "cdn",
  "contact", "customers", "dashboard", "demo", "dispatch", "email", "estimates", "favicon",
  "field", "field-test", "help", "hub", "index", "invoices", "jobs", "lead", "legal", "login",
  "logo", "mail", "manage", "media", "memberships", "null", "p", "plans", "portal", "pricing",
  "privacy", "public", "quote", "quorra", "quorra-dispatch", "robots", "security", "settings",
  "signup", "sitemap", "start", "static", "status", "stripe", "support", "team", "terms", "test",
  "webhook", "webhooks", "www",
] as const;

const RESERVED_SLUG = new Set<string>(RESERVED_PORTAL_SLUGS);
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Lowercase slug, or "" when it is the wrong shape, the wrong length, or reserved. */
export function validPortalSlug(raw: string | null | undefined): string {
  const slug = String(raw ?? "").trim().toLowerCase();
  if (slug.length < PORTAL_SLUG_MIN || slug.length > PORTAL_SLUG_MAX) return "";
  if (!SLUG_RE.test(slug) || RESERVED_SLUG.has(slug)) return "";
  return slug;
}

/** Why a typed slug cannot be saved. Empty when it is blank or valid. */
export function portalSlugError(raw: string): string {
  const slug = String(raw ?? "").trim().toLowerCase();
  if (!slug) return "";
  if (slug.length < PORTAL_SLUG_MIN || slug.length > PORTAL_SLUG_MAX) return `Use ${PORTAL_SLUG_MIN} to ${PORTAL_SLUG_MAX} characters.`;
  if (!SLUG_RE.test(slug)) return "Use lowercase letters, numbers, and hyphens. It cannot start or end with a hyphen.";
  if (RESERVED_SLUG.has(slug)) return "That name is reserved. Try another.";
  return "";
}

/** A starting point from the business name. The contractor can change it. Empty when the name does not make a valid slug. */
export function suggestPortalSlug(name: string): string {
  const base = String(name ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-(?:llc|inc|ltd|corp|company|incorporated)$/g, "")
    .replace(/^-+|-+$/g, "");
  let slug = base;
  if (slug.length > PORTAL_SLUG_MAX) {
    slug = slug.slice(0, PORTAL_SLUG_MAX).replace(/-[^-]*$/, "").replace(/-+$/g, "");
  }
  return validPortalSlug(slug);
}

/** https://quorradispatch.com/p/sierra-valley. Empty when the slug is not valid. */
export function friendlyManageUrl(siteOrigin: string, slug: string | null | undefined): string {
  const clean = validPortalSlug(slug);
  if (!clean) return "";
  const origin = String(siteOrigin ?? "").trim().replace(/\/$/, "");
  if (!/^https:\/\/[^/]+$/i.test(origin)) return "";
  return `${origin}/p/${clean}`;
}

/**
 * The link a contractor shares. A saved slug wins. Otherwise the long key link.
 * Old key links stay valid either way.
 */
export function customerManageUrl(
  siteOrigin: string,
  appBase: string,
  business: { lead_key?: string | null; portal_slug?: string | null },
): string {
  const friendly = friendlyManageUrl(siteOrigin, business.portal_slug);
  if (friendly) return friendly;
  return managePlanPageUrl(appBase, business.lead_key);
}

/** A manage link we are willing to turn into an href. Anything else is dropped. */
export function safeCustomerManageUrl(raw: string): string {
  let url: URL;
  try { url = new URL(String(raw ?? "").trim()); } catch { return ""; }
  if (url.protocol !== "https:" || url.username || url.password) return "";
  const host = url.hostname.toLowerCase();
  if (host !== "quorradispatch.com" && host !== "www.quorradispatch.com") return "";
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (path === "/app/manage.html" || path === "/app/manage") {
    const key = url.searchParams.get("k") ?? "";
    if (!validLeadKey(key)) return "";
    return `${url.origin}${path}?k=${encodeURIComponent(key)}`;
  }
  const match = /^\/p\/([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(path);
  const slug = match ? validPortalSlug(match[1]) : "";
  if (!slug || url.search) return "";
  return `${url.origin}/p/${slug}`;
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
