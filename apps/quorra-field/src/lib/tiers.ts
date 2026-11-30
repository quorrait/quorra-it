import type { Estimate, LineItem, PriceItem, Tier, TierId } from "./types";
import { invoiceTotals, lineTotal, taxCents } from "./money";
import { matchRefs } from "./priceGuide";

export const TIER_IDS: TierId[] = ["good", "better", "best"];
export const TIER_LABEL: Record<TierId, string> = { good: "Good", better: "Better", best: "Best" };
export const TIER_SUMMARY: Record<TierId, string> = {
  good: "Get it working",
  better: "Recommended",
  best: "Top of the line",
};

/** Fallback only. A real price-book price is used whenever one exists. */
export const PREMIUM_MARKUP_PCT = 15;

/** Marks a line the office should check. These prices are not from a matched part. */
export const REVIEW_PREFIX = "Review: ";

const copy = (items: LineItem[]): LineItem[] => items.map((i) => ({ ...i }));

export function tierLabel(t: Pick<Tier, "id" | "name">): string {
  const name = t.name?.trim();
  return name || TIER_LABEL[t.id];
}

/** Three options that start as copies of the current price, to edit up or down. */
export function newTiers(items: LineItem[]): Tier[] {
  return TIER_IDS.map((id) => ({ id, name: TIER_LABEL[id], summary: TIER_SUMMARY[id], items: copy(items) }));
}

/** Tiers only count when all three are there, in order, each with at least one line. */
export function validTiers(x: unknown): Tier[] | null {
  if (!Array.isArray(x) || x.length !== 3) return null;
  const ok = x.every((t, i) => t && t.id === TIER_IDS[i] && Array.isArray(t.items) && t.items.length > 0);
  return ok ? (x as Tier[]) : null;
}

export const tierTotal = (t: Tier, taxRate: number) => invoiceTotals({ items: t.items, tax_rate: taxRate }).total;

/** The office has not locked which option to send yet. The customer never sees this choice. */
export const needsChoice = (e: Pick<Estimate, "tiers" | "chosen_tier">) => !!validTiers(e.tiers) && !e.chosen_tier;

/** The tech's pick becomes the estimate. Everything the customer sees reads `items`. */
export function withChoice<T extends Pick<Estimate, "tiers" | "items" | "chosen_tier">>(e: T, id: TierId): T {
  const t = validTiers(e.tiers)?.find((x) => x.id === id);
  if (!t) throw new Error("That option does not exist");
  return { ...e, items: copy(t.items), chosen_tier: id };
}

/**
 * One price for the customer. Other options stay on the estimate for the office.
 * A locked option wins. Older quotes that were never locked keep the items already stored.
 */
export function customerQuote(e: Pick<Estimate, "items" | "tiers" | "chosen_tier">): { items: LineItem[]; tiers: null } {
  const tiers = validTiers(e.tiers);
  const chosen = e.chosen_tier ? tiers?.find((t) => t.id === e.chosen_tier) : undefined;
  return { items: copy(chosen ? chosen.items : e.items), tiers: null };
}

export interface SuggestTiersInput {
  items: LineItem[];
  priceBook?: readonly PriceItem[];
  /** Estimate title and notes, so a vague line can still match the job. */
  jobText?: string;
  /**
   * Percent for the labeled premium fallback when the price book has no higher
   * part and no warranty or maintenance plan. Defaults to PREMIUM_MARKUP_PCT.
   */
  premiumMarkupPct?: number;
}

const ADDON_RE = /\b(add-?ons?|extended warranty|warrant(?:y|ies)|maintenance plan|service plan|protection plan|service agreement)\b/i;
const ACCESSORY_RE = /\b(kit|venting|permit|disposal|haul-?away)\b/i;
const LABOR_RE = /\b(labor|labour|hourly|per hour|service call|trip charge|diagnostic)\b/i;
const GENERIC_LINE_RE = /\b(equipment|unit|system|replacement|install(?:ation)?|repair|replace)\b/i;

const GRADE = new Set([
  "standard", "premium", "basic", "deluxe", "economy", "good", "better", "best",
  "tankless", "hybrid", "gas", "electric", "propane", "repair", "repairs",
  "replace", "replacement", "install", "installation", "installed", "upgrade",
  "upgraded", "kit", "venting", "unit", "system", "dual", "run",
]);

function norm(s: string): string {
  return s.toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();
}

function words(s: string): string[] {
  return norm(s).split(" ").filter((w) => w && w !== "the" && w !== "and" && w !== "for" && w !== "with" && w !== "per");
}

/** Words that identify the product, with size and grade taken off. */
function headTokens(s: string): string[] {
  return words(s).filter((w) => w.length >= 4 && !GRADE.has(w) && !/^\d/.test(w));
}

function isAddonText(s: string): boolean {
  return ADDON_RE.test(s);
}

function isAccessoryText(s: string): boolean {
  return ACCESSORY_RE.test(s) || isAddonText(s);
}

function isLaborText(s: string): boolean {
  return LABOR_RE.test(s);
}

function isLaborItem(p: PriceItem): boolean {
  return p.category === "Labor" || isLaborText(`${p.name} ${p.description}`);
}

/** 40-gal, 50-gal and tankless water heaters share one family. Other guide entries stand alone. */
function guideFamily(text: string): string | null {
  const id = matchRefs(text, 4)[0]?.id;
  if (!id) return null;
  if (id === "water-heater" || id.startsWith("wh-")) return "water-heater";
  return id;
}

function groupKey(p: PriceItem): string {
  return (p.tier_group ?? "").trim().toLowerCase();
}

function rankOf(p: PriceItem): number | null {
  return p.tier_rank === 1 || p.tier_rank === 2 || p.tier_rank === 3 ? p.tier_rank : null;
}

function sameNameFamily(a: PriceItem, b: PriceItem): boolean {
  if (a.category !== b.category) return false;
  if (isLaborItem(a) || isLaborItem(b) || isAccessoryText(a.name) || isAccessoryText(b.name)) return false;
  const ga = guideFamily(`${a.name} ${a.description}`);
  const gb = guideFamily(`${b.name} ${b.description}`);
  if (ga || gb) return ga === gb && ga !== null;
  const ha = headTokens(a.name);
  const hb = headTokens(b.name);
  if (!ha.length || !hb.length || ha[ha.length - 1] !== hb[hb.length - 1]) return false;
  const shared = ha.filter((t) => hb.includes(t));
  return shared.length >= 2 || ha[ha.length - 1].length >= 5;
}

function scoreMatch(line: LineItem, item: PriceItem): number {
  const ld = norm(line.description);
  const name = norm(item.name);
  if (!ld || !name) return 0;
  let score = 0;
  if (ld === name) score += 120;
  else if (ld.includes(name) || (name.includes(ld) && ld.length >= 4)) score += 80;
  const shared = headTokens(line.description).filter((t) => headTokens(`${item.name} ${item.description}`).includes(t));
  score += shared.length * 20;
  if (line.unit_cents > 0 && line.unit_cents === item.unit_cents) score += 30;
  const lf = guideFamily(line.description);
  const inf = guideFamily(`${item.name} ${item.description}`);
  if (lf && lf === inf) score += 25;
  return score;
}

function pickMatch(line: LineItem, book: readonly PriceItem[]): PriceItem | null {
  let best: PriceItem | null = null;
  let bestScore = 0;
  for (const item of book) {
    const score = scoreMatch(line, item);
    if (score < 50) continue;
    if (!best || score > bestScore) {
      best = item;
      bestScore = score;
      continue;
    }
    if (score < bestScore) continue;
    const da = Math.abs(item.unit_cents - line.unit_cents);
    const db = Math.abs(best.unit_cents - line.unit_cents);
    if (da < db || (da === db && item.name.localeCompare(best.name) < 0)) best = item;
  }
  return best;
}

function poolFor(line: LineItem, matched: PriceItem | null, book: readonly PriceItem[], familyId: string | null): PriceItem[] {
  if (matched) {
    const key = groupKey(matched);
    if (key) {
      const grouped = book.filter((p) => groupKey(p) === key);
      if (grouped.length >= 2) return [...grouped];
    }
  }
  if (isLaborText(line.description) || (matched && isLaborItem(matched) && !groupKey(matched))) return [];
  if (isAccessoryText(line.description) || (matched && isAccessoryText(`${matched.name} ${matched.description}`))) return [];
  const mates = book.filter((p) => {
    if (isLaborItem(p) || isAccessoryText(`${p.name} ${p.description}`)) return false;
    if (matched && p.id === matched.id) return true;
    if (familyId && guideFamily(`${p.name} ${p.description}`) === familyId) return true;
    if (matched && sameNameFamily(matched, p)) return true;
    return false;
  });
  return mates.length >= 2 ? mates : [];
}

function lineFromBook(line: LineItem, item: PriceItem): LineItem {
  return { description: item.name, qty: line.qty, unit_cents: item.unit_cents };
}

function pickEnds(line: LineItem, pool: readonly PriceItem[], matched: PriceItem | null): { good?: PriceItem; best?: PriceItem } {
  const candidates = pool.filter((p) => p.id !== matched?.id && norm(p.name) !== norm(line.description));
  if (!candidates.length) return {};
  const selectedRank = matched ? rankOf(matched) : null;
  if (selectedRank != null && candidates.some((p) => rankOf(p) != null)) {
    const lower = candidates.filter((p) => (rankOf(p) ?? 99) < selectedRank).sort((a, b) => (rankOf(a) ?? 99) - (rankOf(b) ?? 99) || a.unit_cents - b.unit_cents);
    const higher = candidates.filter((p) => (rankOf(p) ?? 0) > selectedRank).sort((a, b) => (rankOf(b) ?? 0) - (rankOf(a) ?? 0) || b.unit_cents - a.unit_cents);
    return { good: lower[0], best: higher[0] };
  }
  const cheaper = candidates.filter((p) => p.unit_cents < line.unit_cents).sort((a, b) => a.unit_cents - b.unit_cents || a.name.localeCompare(b.name));
  const pricier = candidates.filter((p) => p.unit_cents > line.unit_cents).sort((a, b) => b.unit_cents - a.unit_cents || a.name.localeCompare(b.name));
  return { good: cheaper[0], best: pricier[0] };
}

function sameItems(a: LineItem[], b: LineItem[]): boolean {
  return a.length === b.length && a.every((x, i) => x.description === b[i].description && x.qty === b[i].qty && x.unit_cents === b[i].unit_cents);
}

function reviewLine(description: string, unit_cents: number): LineItem {
  const text = description.startsWith(REVIEW_PREFIX) ? description : `${REVIEW_PREFIX}${description}`;
  return { description: text, qty: 1, unit_cents };
}

function relevantAddon(item: PriceItem, context: string): boolean {
  if (!isAddonText(`${item.name} ${item.description}`)) return false;
  const fam = guideFamily(`${item.name} ${item.description}`);
  const job = guideFamily(context);
  if (fam && job) return fam === job;
  if (fam && !job) return false;
  const specific = headTokens(`${item.name} ${item.description}`).filter((t) => !["warranty", "warranties", "maintenance", "service", "protection", "extended", "plan", "addon", "agreement"].includes(t));
  if (!specific.length) return true;
  const ctx = new Set(headTokens(context));
  return specific.some((t) => ctx.has(t));
}

/**
 * Good / Better / Best from the lines on the estimate.
 *
 * Matching, in order:
 * 1. A line matches a price book item when the names agree, or the product words and price do.
 * 2. Other choices come from the same Option group (Level 1/2/3 wins over price), or the same
 *    price-guide family (40-gal, 50-gal, tankless), or the same product name (standard / premium,
 *    repair / replace).
 * 3. Good is the lowest of those, Better is the line already on the estimate, Best is the highest.
 * 4. Labor, permits, kits and anything without a match are copied onto all three.
 * 5. With no other choice, Good drops add-on lines and Best adds a price-book warranty or
 *    maintenance plan. If the book has none, Best adds one line at PREMIUM_MARKUP_PCT,
 *    labeled Review so the price is not a silent guess.
 * The area price guide only names the family. It never supplies a dollar amount.
 * Totals use the estimate tax rate, same as a normal estimate.
 */
export function suggestTiers(input: SuggestTiersInput): Tier[] {
  const items = input.items.map((i) => ({ ...i }));
  const book = input.priceBook ?? [];
  const context = `${input.jobText ?? ""} ${items.map((i) => i.description).join(" ")}`.trim();
  const jobFamily = guideFamily(input.jobText ?? "");
  let jobLine = -1;
  if (jobFamily) {
    let bestCents = -1;
    items.forEach((line, i) => {
      if (isLaborText(line.description) || isAccessoryText(line.description) || guideFamily(line.description)) return;
      if (!GENERIC_LINE_RE.test(norm(line.description)) && !headTokens(input.jobText ?? "").some((t) => headTokens(line.description).includes(t))) return;
      const cents = Math.abs(lineTotal(line));
      if (cents >= bestCents) {
        bestCents = cents;
        jobLine = i;
      }
    });
  }

  const good: LineItem[] = [];
  const better: LineItem[] = [];
  const best: LineItem[] = [];
  items.forEach((line, i) => {
    const matched = pickMatch(line, book);
    const familyId = guideFamily(line.description)
      || (matched ? guideFamily(`${matched.name} ${matched.description}`) : null)
      || (i === jobLine ? jobFamily : null);
    const pool = poolFor(line, matched, book, familyId);
    const ends = pool.length >= 2 ? pickEnds(line, pool, matched) : {};
    better.push({ ...line });
    good.push(ends.good ? lineFromBook(line, ends.good) : { ...line });
    best.push(ends.best ? lineFromBook(line, ends.best) : { ...line });
  });

  let goodItems = good;
  if (sameItems(goodItems, better) && better.some((line) => isAddonText(line.description))) {
    const kept = better.filter((line) => !isAddonText(line.description));
    if (kept.length) goodItems = kept.map((line) => ({ ...line }));
  }

  let bestItems = best;
  if (sameItems(bestItems, better)) {
    const have = better.map((line) => norm(line.description));
    const addons = book
      .filter((p) => relevantAddon(p, context) && !have.some((h) => h.includes(norm(p.name))))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (addons.length) {
      bestItems = [...bestItems, ...addons.map((p) => reviewLine(p.name, p.unit_cents))];
    } else if (!better.some((line) => isAddonText(line.description))) {
      const pct = input.premiumMarkupPct ?? PREMIUM_MARKUP_PCT;
      const base = better.reduce((s, line) => s + lineTotal(line), 0);
      const extra = pct > 0 ? taxCents(base, pct) : 0;
      if (extra > 0) {
        bestItems = [...bestItems, reviewLine(`Premium parts / extended warranty (${pct}% of this option — edit or remove)`, extra)];
      }
    }
  }

  const lists: Record<TierId, LineItem[]> = { good: goodItems, better, best: bestItems };
  return TIER_IDS.map((id) => ({ id, name: TIER_LABEL[id], summary: TIER_SUMMARY[id], items: lists[id] }));
}
