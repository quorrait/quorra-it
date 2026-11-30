import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { invoiceTotals } from "../src/lib/money";
import type { LineItem, PriceCategory, PriceItem } from "../src/lib/types";
import { PREMIUM_MARKUP_PCT, REVIEW_PREFIX, customerQuote, needsChoice, newTiers, suggestTiers, tierTotal, validTiers, withChoice } from "../src/lib/tiers";

const items = [{ description: "Repair", qty: 1, unit_cents: 100000 }];

test("three options start as independent copies", () => {
  const t = newTiers(items);
  assert.deepEqual(t.map((x) => x.id), ["good", "better", "best"]);
  t[1].items[0].unit_cents = 150000;
  assert.equal(t[0].items[0].unit_cents, 100000);
  assert.equal(items[0].unit_cents, 100000);
});

test("options need all three, in order, each priced", () => {
  const t = newTiers(items);
  assert.ok(validTiers(t));
  assert.equal(validTiers(t.slice(0, 2)), null);
  assert.equal(validTiers([t[1], t[0], t[2]]), null);
  assert.equal(validTiers([t[0], { ...t[1], items: [] }, t[2]]), null);
  assert.equal(validTiers(null), null);
});

test("an estimate waits for a choice until one is picked, then becomes that option", () => {
  const tiers = newTiers(items);
  tiers[2].items = [{ description: "Replace", qty: 1, unit_cents: 400000 }];
  const est = { tiers, items: tiers[0].items, chosen_tier: null };
  assert.equal(needsChoice(est), true);
  const done = withChoice(est, "best");
  assert.equal(done.chosen_tier, "best");
  assert.equal(done.items[0].unit_cents, 400000);
  assert.equal(needsChoice(done), false);
  assert.equal(tierTotal(tiers[2], 10), 440000);
  assert.throws(() => withChoice({ ...est, tiers: null }, "good"));
  // The customer sees the locked option only. An older quote with no lock keeps its stored price.
  const seen = customerQuote({ ...done, status: "sent" });
  assert.equal(seen.tiers, null);
  assert.deepEqual(seen.items, [{ description: "Replace", qty: 1, unit_cents: 400000 }]);
  const legacy = customerQuote(est);
  assert.equal(legacy.tiers, null);
  assert.equal(legacy.items[0].description, "Repair");
  assert.equal(legacy.items[0].unit_cents, 100000);
});

const bookItem = (name: string, unit_cents: number, category: PriceCategory, extra: Partial<PriceItem> = {}): PriceItem => ({
  id: name, name, description: "", category, unit_cents, cost_cents: 0, ...extra,
});

const desc = (tiers: { items: LineItem[] }[], id: number) => tiers[id].items.map((i) => `${i.qty} ${i.description} @${i.unit_cents}`);

test("price book families fill Good, Better and Best and copy labor", () => {
  const priceBook = [
    bookItem("40 gal gas water heater", 89900, "Material"),
    bookItem("50 gal electric water heater", 140000, "Material"),
    bookItem("Tankless water heater", 250000, "Equipment"),
    bookItem("Water heater install kit + venting", 14500, "Material"),
    bookItem("Labor - technician (hr)", 12500, "Labor"),
    bookItem("Permit + inspection", 22500, "Service"),
  ];
  const items = [
    { description: "50 gal electric water heater", qty: 1, unit_cents: 140000 },
    { description: "Water heater install kit + venting", qty: 1, unit_cents: 14500 },
    { description: "Permit + inspection", qty: 1, unit_cents: 22500 },
    { description: "Labor (hrs)", qty: 6, unit_cents: 12500 },
  ];
  const t = suggestTiers({ items, priceBook, jobText: "Water heater replacement" });
  assert.ok(validTiers(t));
  assert.deepEqual(t.map((x) => x.name), ["Good", "Better", "Best"]);
  assert.deepEqual(t.map((x) => x.summary), ["Get it working", "Recommended", "Top of the line"]);
  assert.deepEqual(desc(t, 0), ["1 40 gal gas water heater @89900", "1 Water heater install kit + venting @14500", "1 Permit + inspection @22500", "6 Labor (hrs) @12500"]);
  assert.deepEqual(desc(t, 1), ["1 50 gal electric water heater @140000", "1 Water heater install kit + venting @14500", "1 Permit + inspection @22500", "6 Labor (hrs) @12500"]);
  assert.deepEqual(desc(t, 2), ["1 Tankless water heater @250000", "1 Water heater install kit + venting @14500", "1 Permit + inspection @22500", "6 Labor (hrs) @12500"]);
  for (const tier of t) assert.equal(tierTotal(tier, 8.5), invoiceTotals({ items: tier.items, tax_rate: 8.5 }).total);
  t[0].items[0].unit_cents = 1;
  assert.equal(items[0].unit_cents, 140000);
  assert.equal(priceBook[0].unit_cents, 89900);
});

test("option group level wins over price, and standard or premium parts still match by name", () => {
  const ranked = suggestTiers({
    items: [{ description: "Better capacitor", qty: 2, unit_cents: 7500 }],
    priceBook: [
      bookItem("Standard capacitor", 9000, "Material", { tier_group: "Capacitor", tier_rank: 1 }),
      bookItem("Better capacitor", 7000, "Material", { tier_group: "Capacitor", tier_rank: 2 }),
      bookItem("Premium capacitor", 4000, "Material", { tier_group: "Capacitor", tier_rank: 3 }),
    ],
  });
  assert.equal(ranked[0].items[0].description, "Standard capacitor");
  assert.equal(ranked[0].items[0].qty, 2);
  assert.equal(ranked[0].items[0].unit_cents, 9000);
  assert.equal(ranked[1].items[0].unit_cents, 7500);
  assert.equal(ranked[2].items[0].description, "Premium capacitor");
  assert.equal(ranked[2].items[0].unit_cents, 4000);

  const named = suggestTiers({
    items: [{ description: "Standard capacitor", qty: 1, unit_cents: 4000 }],
    priceBook: [
      bookItem("Standard capacitor", 4000, "Material"),
      bookItem("Premium capacitor", 9000, "Material"),
    ],
  });
  assert.equal(named[0].items[0].description, "Standard capacitor");
  assert.equal(named[2].items[0].description, "Premium capacitor");
  assert.equal(named[2].items[0].unit_cents, 9000);
});

test("repair and replace are one family, and a vague equipment line follows the job", () => {
  const repair = suggestTiers({
    items: [{ description: "Water heater repair", qty: 1, unit_cents: 18000 }],
    priceBook: [
      bookItem("Water heater repair", 18000, "Service"),
      bookItem("Water heater replacement", 120000, "Service"),
    ],
  });
  assert.equal(repair[1].items[0].description, "Water heater repair");
  assert.equal(repair[2].items[0].description, "Water heater replacement");
  assert.equal(repair[2].items[0].unit_cents, 120000);

  const fromJob = suggestTiers({
    jobText: "Tankless water heater",
    items: [
      { description: "Drywall patch", qty: 1, unit_cents: 20000 },
      { description: "Installed equipment", qty: 1, unit_cents: 140000 },
      { description: "Labor (hrs)", qty: 4, unit_cents: 12500 },
    ],
    priceBook: [
      bookItem("40 gal gas water heater", 89900, "Material"),
      bookItem("50 gal electric water heater", 140000, "Material"),
      bookItem("Tankless water heater", 250000, "Equipment"),
    ],
  });
  assert.equal(fromJob[0].items[0].description, "Drywall patch");
  assert.equal(fromJob[0].items[1].description, "40 gal gas water heater");
  assert.equal(fromJob[1].items[1].description, "Installed equipment");
  assert.equal(fromJob[2].items[1].description, "Tankless water heater");
  assert.equal(fromJob[2].items[2].qty, 4);
});

test("without another price, Good drops add-ons and Best uses a book plan or a labeled markup", () => {
  const dropped = suggestTiers({
    items: [
      { description: "Faucet install", qty: 1, unit_cents: 21000 },
      { description: "Extended warranty", qty: 1, unit_cents: 4900 },
    ],
    priceBook: [bookItem("Extended warranty", 4900, "Service")],
  });
  assert.deepEqual(dropped[0].items.map((i) => i.description), ["Faucet install"]);
  assert.deepEqual(dropped[1].items.map((i) => i.description), ["Faucet install", "Extended warranty"]);
  assert.deepEqual(dropped[2].items.map((i) => i.description), ["Faucet install", "Extended warranty"]);

  const planned = suggestTiers({
    items: [{ description: "50 gal electric water heater", qty: 1, unit_cents: 140000 }],
    priceBook: [
      bookItem("50 gal electric water heater", 140000, "Material"),
      bookItem("Water heater extended warranty", 9900, "Service"),
      bookItem("Furnace maintenance plan", 15000, "Service"),
    ],
    jobText: "50 gal water heater",
  });
  assert.equal(planned[2].items.length, 2);
  assert.equal(planned[2].items[1].description, `${REVIEW_PREFIX}Water heater extended warranty`);
  assert.equal(planned[2].items[1].unit_cents, 9900);
  assert.equal(planned[2].items.some((i) => i.description.includes("Furnace")), false);

  const marked = suggestTiers({
    items: [{ description: "50 gal water heater", qty: 1, unit_cents: 100000 }],
    priceBook: [],
    jobText: "50 gal water heater",
    premiumMarkupPct: 10,
  });
  assert.deepEqual(marked[0].items, marked[1].items);
  assert.equal(marked[2].items[1].unit_cents, 10000);
  assert.equal(marked[2].items[1].description.startsWith(REVIEW_PREFIX), true);
  assert.match(marked[2].items[1].description, /10%/);
  assert.equal(marked[2].items[1].description.includes("1675"), false);
  assert.equal(tierTotal(marked[2], 10), invoiceTotals({ items: marked[2].items, tax_rate: 10 }).total);

  const fallback = suggestTiers({
    items: [{ description: "Drain clearing", qty: 1, unit_cents: 17500 }],
    priceBook: [bookItem("Drain clearing (kitchen / bath)", 17500, "Service")],
  });
  assert.equal(fallback[2].items[1].unit_cents, Math.round(17500 * PREMIUM_MARKUP_PCT / 100));
  assert.match(fallback[2].items[1].description, new RegExp(`${PREMIUM_MARKUP_PCT}%`));
  assert.equal(fallback[2].items[1].description.startsWith(REVIEW_PREFIX), true);
});

test("the customer quote never includes the other options", () => {
  const view = readFileSync(new URL("../supabase/functions/quote-view/index.ts", import.meta.url), "utf8");
  const respond = readFileSync(new URL("../supabase/functions/quote-respond/index.ts", import.meta.url), "utf8");
  const page = readFileSync(new URL("../public/quote.js", import.meta.url), "utf8");
  const sql = readFileSync(new URL("../supabase/migrations/0065_price_item_tiers.sql", import.meta.url), "utf8");
  assert.match(view, /tiers:\s*null/);
  assert.doesNotMatch(view, /rawTiers/);
  assert.doesNotMatch(respond, /Please choose an option/);
  assert.doesNotMatch(respond, /chosen_tier: picked/);
  assert.match(respond, /status: "approved"/);
  assert.doesNotMatch(page, /Choose the option/);
  assert.doesNotMatch(page, /data-tier/);
  assert.match(page, /Accept quote/);
  assert.match(sql, /price_items/);
  assert.match(sql, /tier_group text/);
  assert.match(sql, /tier_rank integer/);
  assert.match(sql, /tier_rank between 1 and 3/);
});
