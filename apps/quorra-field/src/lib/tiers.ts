import type { Estimate, LineItem, Tier, TierId } from "./types";
import { invoiceTotals } from "./money";

export const TIER_IDS: TierId[] = ["good", "better", "best"];
export const TIER_LABEL: Record<TierId, string> = { good: "Good", better: "Better", best: "Best" };

const copy = (items: LineItem[]): LineItem[] => items.map((i) => ({ ...i }));

/** Three options that start as copies of the current price, to edit up or down. */
export function newTiers(items: LineItem[]): Tier[] {
  return TIER_IDS.map((id) => ({ id, summary: "", items: copy(items) }));
}

/** Tiers only count when all three are there, in order, each with at least one line. */
export function validTiers(x: unknown): Tier[] | null {
  if (!Array.isArray(x) || x.length !== 3) return null;
  const ok = x.every((t, i) => t && t.id === TIER_IDS[i] && Array.isArray(t.items) && t.items.length > 0);
  return ok ? (x as Tier[]) : null;
}

export const tierTotal = (t: Tier, taxRate: number) => invoiceTotals({ items: t.items, tax_rate: taxRate }).total;

/** Waiting for the customer to choose. */
export const needsChoice = (e: Pick<Estimate, "tiers" | "chosen_tier">) => !!validTiers(e.tiers) && !e.chosen_tier;

/** Picking an option makes it the estimate: everything downstream (invoice, job, PDF) reads `items`. */
export function withChoice<T extends Pick<Estimate, "tiers" | "items" | "chosen_tier">>(e: T, id: TierId): T {
  const t = validTiers(e.tiers)?.find((x) => x.id === id);
  if (!t) throw new Error("That option does not exist");
  return { ...e, items: copy(t.items), chosen_tier: id };
}
