/** Membership plan ids stored on an estimate. Keep in step with src/lib/offeredPlans.ts. */

export const MAX_OFFERED_PLANS = 8;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function readOfferedPlanIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const value of raw) {
    const id = typeof value === "string" ? value.trim() : "";
    if (!UUID.test(id) || out.includes(id)) continue;
    out.push(id);
    if (out.length >= MAX_OFFERED_PLANS) break;
  }
  return out;
}

export interface OfferedPlanRow {
  id: string;
  name: string;
  description: string;
  perks: string;
  monthly_price_cents: number | null;
  yearly_price_cents: number | null;
  monthly_intro_price_cents: number | null;
  monthly_intro_months: number | null;
  yearly_intro_price_cents: number | null;
  minimum_months: number | null;
  early_cancel_mode: string | null;
  early_cancel_flat_cents: number | null;
}

export function publicOfferedPlan(row: Record<string, unknown>): OfferedPlanRow | null {
  const id = typeof row.id === "string" ? row.id : "";
  const name = typeof row.name === "string" ? row.name.trim() : "";
  if (!id || !name) return null;
  return {
    id,
    name,
    description: typeof row.description === "string" ? row.description : "",
    perks: typeof row.perks === "string" ? row.perks : "",
    monthly_price_cents: typeof row.monthly_price_cents === "number" ? row.monthly_price_cents : null,
    yearly_price_cents: typeof row.yearly_price_cents === "number" ? row.yearly_price_cents : null,
    monthly_intro_price_cents: typeof row.monthly_intro_price_cents === "number" ? row.monthly_intro_price_cents : null,
    monthly_intro_months: typeof row.monthly_intro_months === "number" ? row.monthly_intro_months : null,
    yearly_intro_price_cents: typeof row.yearly_intro_price_cents === "number" ? row.yearly_intro_price_cents : null,
    minimum_months: typeof row.minimum_months === "number" ? row.minimum_months : null,
    early_cancel_mode: typeof row.early_cancel_mode === "string" ? row.early_cancel_mode : null,
    early_cancel_flat_cents: typeof row.early_cancel_flat_cents === "number" ? row.early_cancel_flat_cents : null,
  };
}
