import type { LineItem, PriceCategory } from "./types";
import { lineTotal, money } from "./money";
import { introDiscount, renewalTerms as introRenewalTerms } from "../../supabase/functions/_shared/membershipIntro";

export { introDiscount, planIntroSummary, serializePlanIntro, validatePlanIntro, clearOrphanIntro, compactDollars, introPriceLabel, introEndsAt, introStillOpen, activeIntroPriceCents, billedPriceCents, introAlreadyUsed } from "../../supabase/functions/_shared/membershipIntro";

export type MemberInterval = "month" | "year";
export type MembershipStatus = "incomplete" | "active" | "past_due" | "canceled";

/** Shown at signup and repeated in the acknowledgment. Keep the portal copy in step with this. */
export const MEMBERSHIP_TERMS_VERSION = "ca-auto-renew-2026";

export interface MemberRule {
  id?: string;
  plan_id: string;
  kind: "item" | "category";
  price_item_id?: string | null;
  category?: string | null;
  member_price_cents?: number | null;
  percent_off?: number | string | null;
}

export interface PriceBookRef {
  id: string;
  name: string;
  category: PriceCategory;
  unit_cents: number;
}

/** A line the estimate and invoice editors can reprice. */
export interface PriceRow {
  description: string;
  qty: string;
  price: string;
  price_item_id?: string;
  category?: PriceCategory;
  list_cents?: number;
  member_label?: string;
  /** The office typed a price. Member rules leave this line alone. */
  price_override?: boolean;
}

export function dollars(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

export function renewalTerms(input: { planName: string; priceCents: number; interval: MemberInterval; minimumMonths?: number | null; earlyCancelMode?: string | null; earlyCancelFlatCents?: number | null; introPriceCents?: number | null; introMonths?: number | null }): string {
  return introRenewalTerms(
    input.planName,
    input.priceCents,
    input.interval,
    input.minimumMonths,
    { mode: input.earlyCancelMode, flatCents: input.earlyCancelFlatCents },
    { priceCents: input.introPriceCents, months: input.introMonths },
  );
}

export function formatPercent(n: number): string {
  const rounded = Math.round(n * 100) / 100;
  return String(rounded);
}

/** List price after a percent-off rule. Half away from zero, same rounding idea as tax. */
export function percentOffCents(listCents: number, percentOff: number): number {
  const pct = Math.min(100, Math.max(0, percentOff));
  const [whole, frac = ""] = pct.toFixed(2).split(".");
  const rate = BigInt(whole + frac);
  const neg = listCents < 0;
  const list = BigInt(Math.trunc(Math.abs(listCents)));
  const off = (list * rate + 5000n) / 10000n;
  const unit = list - off;
  const n = Number(unit > 0n ? unit : 0n);
  return neg ? -n : n;
}

function rulePercent(rule: MemberRule): number {
  const n = typeof rule.percent_off === "number" ? rule.percent_off : Number(rule.percent_off);
  return Number.isFinite(n) ? n : 0;
}

function centsOf(price: string): number {
  return Math.round((parseFloat(price) || 0) * 100);
}

/**
 * Apply one plan's rules to a line.
 * A fixed price for that price-book item wins over a percent off its category.
 * Inactive members are put back on the list price when a member price had been applied.
 */
export function priceRow(row: PriceRow, rules: readonly MemberRule[], active: boolean, priceItems?: readonly PriceBookRef[]): PriceRow {
  if (row.price_override) return row;
  let next = row;
  if (!next.price_item_id && priceItems && next.description.trim()) {
    const hit = priceItems.find((p) => p.name.trim().toLowerCase() === next.description.trim().toLowerCase());
    if (hit && centsOf(next.price) === hit.unit_cents) {
      next = { ...next, price_item_id: hit.id, category: hit.category, list_cents: next.list_cents ?? hit.unit_cents };
    }
  }
  if (!next.price_item_id && !next.category) return next;
  const list = next.list_cents ?? centsOf(next.price);
  if (!active) {
    if (next.member_label && next.list_cents != null) {
      return { ...next, price: (next.list_cents / 100).toFixed(2), member_label: undefined };
    }
    return next;
  }
  const item = next.price_item_id
    ? rules.find((r) => r.kind === "item" && r.price_item_id === next.price_item_id && r.member_price_cents != null)
    : undefined;
  if (item && item.member_price_cents != null) {
    const member = item.member_price_cents;
    return {
      ...next,
      list_cents: list,
      price: (member / 100).toFixed(2),
      member_label: member !== list ? "Member price" : undefined,
    };
  }
  const cat = next.category ? rules.find((r) => r.kind === "category" && r.category === next.category) : undefined;
  const pct = cat ? rulePercent(cat) : 0;
  if (cat && pct > 0) {
    const member = percentOffCents(list, pct);
    return {
      ...next,
      list_cents: list,
      price: (member / 100).toFixed(2),
      member_label: member < list ? `${formatPercent(pct)}% member discount` : undefined,
    };
  }
  if (next.member_label && next.list_cents != null) {
    return { ...next, price: (next.list_cents / 100).toFixed(2), member_label: undefined };
  }
  return { ...next, list_cents: list, member_label: undefined };
}

export function priceRows(rows: PriceRow[], rules: readonly MemberRule[], active: boolean, priceItems?: readonly PriceBookRef[]): PriceRow[] {
  return rows.map((r) => priceRow(r, rules, active, priceItems));
}

/** Totals label. The amount is already in the line prices, so it is not subtracted again. */
export const MEMBER_SAVINGS_LABEL = "Member savings";

/** Regular unit price to strike through, when member pricing lowered this line. */
export function memberWasCents(li: { unit_cents: number; list_unit_cents?: number | null; member_label?: string | null }): number | null {
  if (!li.member_label || li.list_unit_cents == null || li.list_unit_cents <= li.unit_cents) return null;
  return li.list_unit_cents;
}

export function memberLineText(li: Pick<LineItem, "unit_cents" | "member_label" | "list_unit_cents">): string | null {
  if (!li.member_label) return null;
  const was = memberWasCents(li);
  if (was != null) return `${li.member_label} · was ${money(was)}`;
  return li.member_label;
}

/** How much member pricing took off, in cents. Already reflected in the line prices. */
export function memberSavingsCents(items: readonly Pick<LineItem, "qty" | "unit_cents" | "list_unit_cents" | "member_label">[]): number {
  return items.reduce((sum, li) => {
    const was = memberWasCents(li);
    if (was == null) return sum;
    return sum + lineTotal({ qty: li.qty, unit_cents: was - li.unit_cents });
  }, 0);
}

/**
 * Display string for a savings amount, e.g. "−$110.00".
 * Display only: subtotal, tax, and total stay on the member line prices.
 */
export function memberSavingsAmount(cents: number): string {
  return `\u2212${money(Math.abs(cents))}`;
}

export function documentHasMemberPrice(items: readonly { member_label?: string | null }[]): boolean {
  return items.some((li) => Boolean(li.member_label));
}

export function openMembership<T extends { customer_id: string; status: string }>(customerId: string, memberships: readonly T[]): T | undefined {
  return memberships.find((m) => m.customer_id === customerId && (m.status === "active" || m.status === "past_due" || m.status === "incomplete"));
}

export function activeMember<T extends { customer_id: string; status: string }>(customerId: string, memberships: readonly T[]): T | undefined {
  return memberships.find((m) => m.customer_id === customerId && m.status === "active");
}

export function rulesForPlan(planId: string | undefined, rules: readonly MemberRule[]): MemberRule[] {
  if (!planId) return [];
  return rules.filter((r) => r.plan_id === planId);
}

/** "Cancels Jan 9", or with the year when the period ends in another year. */
export function cancelWhenLabel(periodEnd?: string | null, now = new Date()): string {
  if (!periodEnd) return "Cancels at period end";
  const d = new Date(periodEnd);
  if (Number.isNaN(d.getTime())) return "Cancels at period end";
  const endYear = new Intl.DateTimeFormat("en-US", { year: "numeric", timeZone: "America/Los_Angeles" }).format(d);
  const nowYear = new Intl.DateTimeFormat("en-US", { year: "numeric", timeZone: "America/Los_Angeles" }).format(now);
  const text = d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "America/Los_Angeles",
    ...(endYear !== nowYear ? { year: "numeric" as const } : {}),
  });
  return `Cancels ${text}`;
}

export function statusLabel(status: string, cancelAtPeriodEnd?: boolean, periodEnd?: string | null): string {
  if (status !== "canceled" && cancelAtPeriodEnd) {
    const when = cancelWhenLabel(periodEnd);
    return status === "past_due" ? `Past due · ${when}` : when;
  }
  if (status === "active") return "Active";
  if (status === "past_due") return "Past due";
  if (status === "canceled") return "Canceled";
  if (status === "incomplete") return "Waiting for payment";
  return status;
}

/** Badge tone for a membership row. A scheduled cancel is never the green Active badge. */
export function membershipBadgeTone(status: string, cancelAtPeriodEnd?: boolean): "good" | "warn" | "gray" {
  if (status !== "canceled" && cancelAtPeriodEnd) return "warn";
  if (status === "active") return "good";
  if (status === "past_due") return "warn";
  return "gray";
}

/** Open keeps the list the way it was: every membership that is not canceled. */
export type MembershipListFilter = "open" | "active" | "past_due" | "incomplete" | "canceled" | "all";

export function membershipInFilter(status: string, filter: MembershipListFilter): boolean {
  if (filter === "all") return true;
  if (filter === "open") return status !== "canceled";
  return status === filter;
}

/** Pieces the members search matches: name, email, phone (as typed and as digits), and plan. */
export function membershipSearchParts(input: { name?: string | null; email?: string | null; phone?: string | null; plan?: string | null; status?: string | null }): (string | undefined)[] {
  const phone = input.phone ?? "";
  const digits = phone.replace(/\D/g, "");
  return [input.name ?? undefined, input.email ?? undefined, phone || undefined, digits && !phone.includes(digits) ? digits : undefined, input.plan ?? undefined, input.status ?? undefined];
}

/** Text body for a membership signup link. Quo accepts up to 1,600 characters. */
export function membershipSignupText(input: { customerName: string; businessName: string; planName: string; priceCents: number; interval: MemberInterval; url: string; introPriceCents?: number | null; introMonths?: number | null }): string {
  const first = input.customerName.trim().split(/\s+/)[0] || "there";
  const brand = input.businessName.trim() || "Your contractor";
  const every = input.interval === "year" ? "year" : "month";
  const intro = introDiscount({
    monthly_price_cents: input.interval === "month" ? input.priceCents : null,
    yearly_price_cents: input.interval === "year" ? input.priceCents : null,
    monthly_intro_price_cents: input.interval === "month" ? input.introPriceCents : null,
    yearly_intro_price_cents: input.interval === "year" ? input.introPriceCents : null,
    monthly_intro_months: input.introMonths,
  }, input.interval);
  const priceBit = intro.active && intro.introPriceCents != null
    ? input.interval === "year"
      ? `${dollars(intro.introPriceCents)} first year, then ${dollars(input.priceCents)} / year`
      : `${dollars(intro.introPriceCents)} / month for ${intro.introMonths} months, then ${dollars(input.priceCents)} / month`
    : `${dollars(input.priceCents)} / ${every}`;
  return `Hi ${first}, ${brand} invited you to join the ${input.planName} membership (${priceBit}). It renews automatically until you cancel. Sign up and enter your card: ${input.url}`;
}
