/** Membership plans a contractor can attach to an estimate. Empty means the quote does not offer a plan. */

export const MAX_OFFERED_PLANS = 8;

export function readOfferedPlanIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const value of raw) {
    const id = typeof value === "string" ? value.trim() : "";
    if (!id || id.length > 64 || out.includes(id)) continue;
    out.push(id);
    if (out.length >= MAX_OFFERED_PLANS) break;
  }
  return out;
}

export function offeredPlanPriceLabel(plan: { monthly_price_cents?: number | null; yearly_price_cents?: number | null }, money: (cents: number) => string): string {
  const bits: string[] = [];
  if (plan.monthly_price_cents != null) bits.push(`${money(plan.monthly_price_cents)}/mo`);
  if (plan.yearly_price_cents != null) bits.push(`${money(plan.yearly_price_cents)}/yr`);
  return bits.join(" · ");
}
