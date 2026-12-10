import type { LineItem, PriceItem, Tier, TierId, TierTemplate } from "./types";
import { TIER_IDS, TIER_LABEL, TIER_SUMMARY } from "./tiers";
import { localize, matchRefs, type PriceRef } from "./priceGuide";
import { regionLabel, resolveRegion, type RegionHit } from "./region";

/**
 * Prefill Good / Better / Best for one job.
 *
 * 1. Price book option group (Level Good / Better / Best) or grade names
 *    (standard, premium, and the like) for this job type.
 * 2. A saved template for this job type. Its lines stay, and a line whose name
 *    matches the price book uses the book price.
 * 3. The area price guide's published low, typical, and high for the customer's
 *    state, when both the job type and the region are in the guide.
 * 4. Otherwise nothing is filled in. No percent markup and no guessed price.
 */

const GRADE = new Set([
  "standard", "premium", "basic", "deluxe", "economy", "good", "better", "best",
  "tankless", "hybrid", "gas", "electric", "propane", "repair", "repairs",
  "replace", "replacement", "install", "installation", "installed", "upgrade",
  "upgraded", "kit", "venting", "unit", "system", "dual", "run",
]);
const GENERIC = new Set(["repair", "repairs", "replace", "replacement", "install", "installation", "service", "upgrade", "maintenance", "job", "quote", "estimate"]);
const TRADE = new Set(["electrical", "plumbing", "hvac", "heating", "cooling", "residential", "commercial"]);
const GOOD_GRADE = new Set(["economy", "basic", "standard", "good"]);
const BETTER_GRADE = new Set(["better"]);
const BEST_GRADE = new Set(["premium", "deluxe", "best"]);
const EXTRA_RE = /\b(add-?ons?|extended warranty|warrant(?:y|ies)|maintenance plan|service plan|protection plan|service agreement|kit|venting|permit|disposal|haul-?away|labor|labour|hourly|per hour|service call|trip charge|diagnostic)\b/i;

export interface JobTierSuggestion {
  tiers: Tier[];
  source: "pricebook" | "template" | "guide" | "none";
  message: string;
  state: string | null;
}

export interface SuggestJobInput {
  jobText?: string;
  address?: string | null;
  priceBook?: readonly PriceItem[];
  templates?: readonly TierTemplate[];
}

const norm = (s: string) => s.toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").replace(/\s+/g, " ").trim();

function words(s: string): string[] {
  return norm(s).split(" ").filter((w) => w && w !== "the" && w !== "and" && w !== "for" && w !== "with" && w !== "per");
}

function headTokens(s: string): string[] {
  return words(s).filter((w) => w.length >= 4 && !GRADE.has(w) && !/^\d/.test(w));
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasWord(text: string, word: string): boolean {
  return new RegExp(`(?:^| )${escapeRe(word)}(?: |$)`).test(text);
}

function groupMatchesJob(group: string, job: string): boolean {
  const g = norm(group);
  const j = norm(job);
  if (g.length < 4 || !j) return false;
  if (j === g || hasWord(j, g) || new RegExp(`(?:^| )${escapeRe(g)}(?: |$)`).test(j)) return true;
  const specific = g.split(" ").filter((w) => w.length >= 4 && !GRADE.has(w) && !GENERIC.has(w));
  return specific.length > 0 && specific.every((w) => hasWord(j, w));
}

function guideFamily(text: string): string | null {
  const id = matchRefs(text, 4)[0]?.id;
  if (!id) return null;
  if (id === "water-heater" || id.startsWith("wh-")) return "water-heater";
  return id;
}

function rankOf(p: PriceItem): 1 | 2 | 3 | null {
  return p.tier_rank === 1 || p.tier_rank === 2 || p.tier_rank === 3 ? p.tier_rank : null;
}

function isExtra(p: PriceItem): boolean {
  return p.category === "Labor" || EXTRA_RE.test(`${p.name} ${p.description}`);
}

function gradeTier(name: string): TierId | null {
  const hit = words(name).find((w) => GOOD_GRADE.has(w) || BETTER_GRADE.has(w) || BEST_GRADE.has(w));
  if (!hit) return null;
  if (GOOD_GRADE.has(hit)) return "good";
  if (BETTER_GRADE.has(hit)) return "better";
  return "best";
}

function bookLine(item: PriceItem, qty = 1): LineItem {
  return {
    description: item.name,
    qty,
    unit_cents: item.unit_cents,
    price_item_id: item.id,
    category: item.category,
    list_unit_cents: item.unit_cents,
  };
}

function itemMatchesJob(p: PriceItem, jobText: string): boolean {
  const group = (p.tier_group ?? "").trim();
  if (group && groupMatchesJob(group, jobText)) return true;
  const jobFam = guideFamily(jobText);
  const itemFam = guideFamily(`${p.name} ${p.description}`);
  if (jobFam && itemFam && jobFam === itemFam) return true;
  const shared = headTokens(jobText).filter((t) => !TRADE.has(t) && headTokens(`${p.name} ${p.description}`).includes(t));
  return shared.some((t) => t.length >= 5);
}

function emptyTiers(): Tier[] {
  return TIER_IDS.map((id) => ({ id, name: TIER_LABEL[id], summary: "", items: [] }));
}

function missingSentence(ids: TierId[]): string {
  if (!ids.length) return "";
  const names = ids.map((id) => TIER_LABEL[id]);
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  const verb = names.length === 1 ? "has" : "have";
  return `${list} ${verb} no price from this source, so add ${names.length === 1 ? "it" : "them"} before you send.`;
}

function tiersFromBuckets(buckets: Record<TierId, PriceItem[]>, shared: PriceItem[]): Tier[] | null {
  const filled = TIER_IDS.filter((id) => buckets[id].length > 0);
  if (filled.length < 2) return null;
  return TIER_IDS.map((id) => ({
    id,
    name: TIER_LABEL[id],
    summary: TIER_SUMMARY[id],
    items: buckets[id].length ? [...buckets[id], ...shared].map((p) => bookLine(p)) : [],
  }));
}

function fromRankedGroup(jobText: string, book: readonly PriceItem[]): { tiers: Tier[]; label: string } | null {
  const groups = new Map<string, PriceItem[]>();
  for (const item of book) {
    const group = (item.tier_group ?? "").trim();
    if (!group || !groupMatchesJob(group, jobText)) continue;
    const key = group.toLowerCase();
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  let best: { tiers: Tier[]; label: string; score: number } | null = null;
  for (const items of groups.values()) {
    const buckets: Record<TierId, PriceItem[]> = { good: [], better: [], best: [] };
    const shared: PriceItem[] = [];
    for (const item of items) {
      const rank = rankOf(item);
      if (rank === 1) buckets.good.push(item);
      else if (rank === 2) buckets.better.push(item);
      else if (rank === 3) buckets.best.push(item);
      else if (isExtra(item)) shared.push(item);
    }
    const tiers = tiersFromBuckets(buckets, shared);
    if (!tiers) continue;
    const ranked = items.filter((p) => rankOf(p) != null).length;
    const score = ranked * 10 + norm(items[0].tier_group ?? "").length;
    if (!best || score > best.score) best = { tiers, label: (items[0].tier_group ?? "").trim(), score };
  }
  return best ? { tiers: best.tiers, label: best.label } : null;
}

function fromGradeNames(jobText: string, book: readonly PriceItem[]): { tiers: Tier[]; label: string } | null {
  const matched = book.filter((p) => itemMatchesJob(p, jobText));
  const graded = matched.filter((p) => !isExtra(p) && gradeTier(p.name));
  if (graded.length < 2) return null;
  const buckets: Record<TierId, PriceItem[]> = { good: [], better: [], best: [] };
  for (const item of graded) {
    const tier = gradeTier(item.name);
    if (tier) buckets[tier].push(item);
  }
  const shared = matched.filter((p) => isExtra(p));
  const tiers = tiersFromBuckets(buckets, shared);
  if (!tiers) return null;
  const ref = matchRefs(jobText, 1)[0];
  return { tiers, label: ref?.job ?? "your price book" };
}

function priceBookTiers(jobText: string, book: readonly PriceItem[]): { tiers: Tier[]; label: string } | null {
  return fromRankedGroup(jobText, book) ?? fromGradeNames(jobText, book);
}

function templateScore(jobText: string, jobType: string): number {
  const job = norm(jobText);
  const key = norm(jobType);
  if (key.length < 3 || !job) return 0;
  if (job === key) return 1000 + key.length;
  if (new RegExp(`(?:^| )${escapeRe(key)}(?: |$)`).test(job)) {
    const specific = key.split(" ").filter((w) => w.length >= 4 && !GENERIC.has(w));
    if (!specific.length) return 0;
    return 500 + key.length;
  }
  const specific = key.split(" ").filter((w) => w.length >= 4 && !GENERIC.has(w) && !GRADE.has(w));
  if (!specific.length) return 0;
  if (specific.every((w) => hasWord(job, w))) return 200 + specific.length * 10 + key.length;
  return 0;
}

function cleanItems(items: unknown): LineItem[] {
  if (!Array.isArray(items)) return [];
  const out: LineItem[] = [];
  for (const raw of items) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Partial<LineItem>;
    const description = typeof row.description === "string" ? row.description.trim() : "";
    const qty = typeof row.qty === "number" ? row.qty : Number(row.qty);
    const unit = typeof row.unit_cents === "number" ? row.unit_cents : Number(row.unit_cents);
    if (!description || !Number.isFinite(qty) || qty <= 0 || !Number.isFinite(unit) || unit < 0) continue;
    out.push({
      description,
      qty,
      unit_cents: Math.round(unit),
      ...(row.price_item_id ? { price_item_id: row.price_item_id } : {}),
      ...(row.category ? { category: row.category } : {}),
      ...(row.list_unit_cents != null ? { list_unit_cents: row.list_unit_cents } : {}),
    });
  }
  return out;
}

function applyTemplate(template: TierTemplate, book: readonly PriceItem[]): Tier[] {
  return TIER_IDS.map((id) => {
    const tier = (Array.isArray(template.tiers) ? template.tiers : []).find((t) => t?.id === id);
    const items = cleanItems(tier?.items).map((line) => {
      const hit = book.find((p) => norm(p.name) === norm(line.description));
      if (hit) return bookLine(hit, line.qty);
      return line;
    });
    return {
      id,
      name: tier?.name?.trim() || TIER_LABEL[id],
      summary: tier?.summary?.trim() || TIER_SUMMARY[id],
      items,
    };
  });
}

function guideLine(ref: PriceRef, id: TierId, dollars: number, stateName: string): LineItem {
  const adj = id === "good" ? "Standard" : id === "better" ? "Mid-grade" : "Premium";
  const which = id === "good" ? "low" : id === "better" ? "typical" : "high";
  const unit = ref.unit ? ` (${ref.unit})` : "";
  return {
    description: `${adj} ${ref.job}${unit} — area guide ${which} for ${stateName}`,
    qty: 1,
    unit_cents: Math.round(dollars * 100),
  };
}

function guideSummary(id: TierId, unit?: string): string {
  const base = id === "good" ? "Standard equipment" : id === "better" ? "Mid-grade equipment" : "Premium equipment, longer warranty, and extras";
  return unit ? `${base}. Price is ${unit}.` : base;
}

function unmatchedBookNote(jobText: string, book: readonly PriceItem[]): string {
  const hits = book.filter((p) => !isExtra(p) && itemMatchesJob(p, jobText));
  if (!hits.length) return "";
  const names = hits.slice(0, 3).map((p) => p.name).join(", ");
  const more = hits.length > 3 ? ", and others" : "";
  return `Your price book lists ${names}${more}, but not as Good, Better, and Best. `;
}

function fromGuide(jobText: string, address: string | null | undefined, book: readonly PriceItem[]): JobTierSuggestion | null {
  const ref = matchRefs(jobText, 1)[0];
  if (!ref) return null;
  const note = unmatchedBookNote(jobText, book);
  const region = resolveRegion(address);
  if (!region.ok) {
    return {
      tiers: emptyTiers(),
      source: "none",
      state: null,
      message: `${note}The area guide lists ${ref.job}, but it was not used. ${region.reason}`,
    };
  }
  const local = localize(ref, region.state);
  const amounts: Record<TierId, number | null> = {
    good: local.low,
    better: local.avg,
    best: local.high,
  };
  const tiers: Tier[] = TIER_IDS.map((id) => {
    const dollars = amounts[id];
    return {
      id,
      name: TIER_LABEL[id],
      summary: guideSummary(id, ref.unit),
      items: dollars == null ? [] : [guideLine(ref, id, dollars, region.stateName)],
    };
  });
  const where = regionLabel(region as RegionHit);
  const per = ref.unit ? ` Prices are ${ref.unit}. Set the quantity.` : "";
  const middle = local.avg == null
    ? `Standard and premium are the published low and high for ${ref.job}. There is no published middle price, so Better is empty.`
    : `Standard, mid-grade, and premium are the published low, typical, and high for ${ref.job}.`;
  return {
    tiers,
    source: "guide",
    state: region.state,
    message: `${note}From the area price guide for ${where}. ${middle} ${ref.source}, adjusted for this state, before tax.${per} Edit anything before you send.`,
  };
}

function withSource(tiers: Tier[], source: JobTierSuggestion["source"], message: string, state: string | null): JobTierSuggestion {
  const missing = TIER_IDS.filter((id) => !tiers.find((t) => t.id === id)?.items.length);
  const extra = missingSentence(missing);
  const text = extra ? `${message} ${extra}` : message;
  return { tiers, source, message: text, state };
}

export function suggestJobTiers(input: SuggestJobInput): JobTierSuggestion {
  const jobText = (input.jobText ?? "").trim();
  const book = input.priceBook ?? [];
  const region = resolveRegion(input.address);
  const state = region.ok ? region.state : null;
  if (!jobText) {
    return {
      tiers: emptyTiers(),
      source: "none",
      state,
      message: "Add a job title, such as water heater replacement or panel upgrade, then tap Re-suggest.",
    };
  }

  const priced = priceBookTiers(jobText, book);
  if (priced) {
    return withSource(
      priced.tiers,
      "pricebook",
      `From your price book (${priced.label}). Edit anything before you send.`,
      state,
    );
  }

  const templates = [...(input.templates ?? [])]
    .map((t) => ({ t, score: templateScore(jobText, t.job_type) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.t.job_type.length - a.t.job_type.length);
  for (const { t } of templates) {
    const tiers = applyTemplate(t, book);
    if (!tiers.some((tier) => tier.items.length > 0)) continue;
    return withSource(
      tiers,
      "template",
      `From your "${t.job_type.trim()}" template. A line that matches a price book item uses that item's current price. Edit anything before you send.`,
      state,
    );
  }

  const guide = fromGuide(jobText, input.address, book);
  if (guide) return guide;

  const note = unmatchedBookNote(jobText, book);
  return {
    tiers: emptyTiers(),
    source: "none",
    state,
    message: note
      ? `${note}The area guide doesn't cover this job either. Fill in Good, Better, and Best.`
      : "Nothing in your price book or templates matches this job, and the area guide doesn't cover it. Fill in Good, Better, and Best.",
  };
}
