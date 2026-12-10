/** Fields that decide what a contractor's Stripe Checkout, portal, and invoices show. */
export interface BrandingBusiness {
  logo?: string | null;
  doc_settings?: unknown;
  email_templates?: unknown;
  lead_form?: unknown;
}

/** A #RRGGBB color. Shorthand #RGB is expanded. Anything else is ignored. */
export function cssHex(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  const long = /^#?([0-9a-f]{6})$/i.exec(text);
  if (long) return `#${long[1].toUpperCase()}`;
  const short = /^#?([0-9a-f]{3})$/i.exec(text);
  if (!short) return null;
  const [r, g, b] = short[1].toUpperCase().split("");
  return `#${r}${r}${g}${g}${b}${b}`;
}

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/**
 * Accent saved on the business. Document color wins, then the email look, then the lead form.
 * Missing and invalid values are skipped. The on-screen defaults are not treated as a choice.
 */
export function explicitAccent(row: BrandingBusiness): string | null {
  const doc = cssHex(record(row.doc_settings)?.accent);
  if (doc) return doc;
  const style = record(record(row.email_templates)?._style);
  const email = cssHex(style?.accent);
  if (email) return email;
  return cssHex(record(row.lead_form)?.accent);
}

export function brandingChanged(before: BrandingBusiness, after: BrandingBusiness): boolean {
  return (before.logo ?? "").trim() !== (after.logo ?? "").trim() || explicitAccent(before) !== explicitAccent(after);
}

const PUBLIC_LOGO_MAX = 1_500_000;
const PUBLIC_HTTPS_LOGO = /^https:\/\/\S+$/i;
const PUBLIC_DATA_LOGO = /^data:image\/(png|jpeg|jpg|gif|webp);base64,[a-z0-9+/=\s]+$/i;

/** A logo safe to put on a public page. Other values, including the product mark, are dropped. */
export function publicLogo(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text || text.length > PUBLIC_LOGO_MAX) return null;
  if (PUBLIC_HTTPS_LOGO.test(text)) return text;
  if (PUBLIC_DATA_LOGO.test(text)) return text.replace(/\s/g, "");
  return null;
}

/** Name, logo, and accent only. Callers must not spread the business row onto a public response. */
export function publicBrand(row: BrandingBusiness & { name?: unknown }): { name: string; logo: string | null; accent: string | null } {
  const name = typeof row.name === "string" ? row.name.replace(/\s+/g, " ").trim().slice(0, 120) : "";
  return { name, logo: publicLogo(row.logo), accent: explicitAccent(row) };
}

/** A phone the customer can tap. Anything that is not a phone number is dropped. */
export function publicPhone(value: unknown): string {
  if (typeof value !== "string") return "";
  const text = value.replace(/[\r\n]/g, " ").trim().slice(0, 40);
  const digits = text.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return "";
  return text;
}

/** A public email address. Anything else is dropped. */
export function publicEmail(value: unknown): string {
  if (typeof value !== "string") return "";
  const text = value.trim().slice(0, 120);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(text)) return "";
  return text;
}
