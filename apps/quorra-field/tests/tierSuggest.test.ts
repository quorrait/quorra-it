import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { LineItem, PriceCategory, PriceItem, TierTemplate } from "../src/lib/types";
import { localize, PRICE_REFS } from "../src/lib/priceGuide";
import { priceRows, type MemberRule } from "../src/lib/membership";
import { REVIEW_PREFIX } from "../src/lib/tiers";
import { resolveRegion, stateFromZip } from "../src/lib/region";
import { suggestJobTiers } from "../src/lib/tierSuggest";

const bookItem = (name: string, unit_cents: number, category: PriceCategory, extra: Partial<PriceItem> = {}): PriceItem => ({
  id: extra.id ?? name, name, description: "", category, unit_cents, cost_cents: 0, ...extra,
});

const cents = (tiers: { items: LineItem[] }[], id: number) => tiers[id].items.map((i) => i.unit_cents);
const names = (tiers: { items: LineItem[] }[], id: number) => tiers[id].items.map((i) => i.description);

test("a ZIP or a city and state pick the area guide region, and a clash does not", () => {
  assert.equal(stateFromZip("95678"), "CA");
  assert.equal(stateFromZip("10001"), "NY");
  assert.equal(stateFromZip("88513"), "TX");
  assert.equal(stateFromZip("79901"), "TX");
  assert.equal(stateFromZip("96701"), "HI");

  const rocklin = resolveRegion("418 Oakmont Dr, Rocklin, CA");
  assert.equal(rocklin.ok, true);
  if (rocklin.ok) {
    assert.equal(rocklin.state, "CA");
    assert.equal(rocklin.city, "Rocklin");
    assert.equal(rocklin.via, "state");
  }
  const zipOnly = resolveRegion("95678");
  assert.equal(zipOnly.ok && zipOnly.state, "CA");
  assert.equal(zipOnly.ok && zipOnly.via, "zip");
  const city = resolveRegion("Sacramento");
  assert.equal(city.ok && city.state, "CA");
  assert.equal(city.ok && city.via, "city");
  const named = resolveRegion("Sacramento, California");
  assert.equal(named.ok && named.state, "CA");
  assert.equal(named.ok && named.city, "Sacramento");

  const clash = resolveRegion("Roseville, CA 10001");
  assert.equal(clash.ok, false);
  if (!clash.ok) assert.match(clash.reason, /New York/);
  const street = resolveRegion("123 California");
  assert.equal(street.ok, false);
  const pr = resolveRegion("00901");
  assert.equal(pr.ok, false);
  if (!pr.ok) assert.match(pr.reason, /not in the area price guide|outside the states/);
  const blank = resolveRegion("  ");
  assert.equal(blank.ok, false);
  if (!blank.ok) assert.match(blank.reason, /ZIP or city/);
});

test("a price book option group fills the tiers and beats a template and the area guide", () => {
  const priceBook = [
    bookItem("Standard 40 gal", 80000, "Material", { tier_group: "Water heater", tier_rank: 1 }),
    bookItem("50 gal", 120000, "Material", { tier_group: "Water heater", tier_rank: 2 }),
    bookItem("Tankless", 250000, "Equipment", { tier_group: "Water heater", tier_rank: 3 }),
    bookItem("Install kit + venting", 14500, "Material", { tier_group: "Water heater" }),
    bookItem("Labor - technician (hr)", 12500, "Labor", { tier_group: "Water heater" }),
  ];
  const template: TierTemplate = {
    id: "t1",
    job_type: "Water heater",
    tiers: [
      { id: "good", name: "Basic", summary: "From template", items: [{ description: "Template only", qty: 1, unit_cents: 111 }] },
      { id: "better", name: "Mid", summary: "From template", items: [{ description: "Template only", qty: 1, unit_cents: 222 }] },
      { id: "best", name: "Top", summary: "From template", items: [{ description: "Template only", qty: 1, unit_cents: 333 }] },
    ],
  };
  const result = suggestJobTiers({
    jobText: "Water heater replacement",
    address: "418 Oakmont Dr, Rocklin, CA 95678",
    priceBook,
    templates: [template],
  });
  assert.equal(result.source, "pricebook");
  assert.equal(result.state, "CA");
  assert.deepEqual(names(result.tiers, 0), ["Standard 40 gal", "Install kit + venting", "Labor - technician (hr)"]);
  assert.deepEqual(cents(result.tiers, 0), [80000, 14500, 12500]);
  assert.equal(result.tiers[1].items[0].description, "50 gal");
  assert.equal(result.tiers[2].items[0].unit_cents, 250000);
  assert.equal(result.tiers[0].items[0].price_item_id, "Standard 40 gal");
  assert.equal(result.tiers[0].items[0].category, "Material");
  const guide = localize(PRICE_REFS.find((r) => r.id === "water-heater")!, "CA");
  assert.notEqual(result.tiers[0].items[0].unit_cents, guide.low * 100);
  assert.equal(result.tiers.some((t) => t.items.some((i) => i.description === "Template only")), false);
  assert.equal(JSON.stringify(result).includes(REVIEW_PREFIX), false);
});

test("grade names in the price book are Good and Best when there is no middle", () => {
  const result = suggestJobTiers({
    jobText: "Capacitor replacement",
    address: "95678",
    priceBook: [
      bookItem("Standard capacitor", 4000, "Material"),
      bookItem("Premium capacitor", 9000, "Material"),
    ],
  });
  assert.equal(result.source, "pricebook");
  assert.equal(result.tiers[0].items[0].description, "Standard capacitor");
  assert.equal(result.tiers[0].items[0].unit_cents, 4000);
  assert.equal(result.tiers[1].items.length, 0);
  assert.match(result.message, /Better/);
  assert.equal(result.tiers[2].items[0].unit_cents, 9000);
});

test("a template wins over the area guide and refreshes a matching price book price", () => {
  const result = suggestJobTiers({
    jobText: "Water heater replacement",
    address: "Sacramento, CA",
    priceBook: [bookItem("40 gal gas water heater", 89900, "Material", { id: "wh40" })],
    templates: [{
      id: "t",
      job_type: "Water heater",
      tiers: [
        { id: "good", name: "Good", summary: "6 year", items: [{ description: "40 gal gas water heater", qty: 1, unit_cents: 1 }] },
        { id: "better", name: "Better", summary: "9 year", items: [{ description: "Haul away", qty: 2, unit_cents: 4500 }] },
        { id: "best", name: "Best", summary: "12 year", items: [{ description: "Tankless install", qty: 1, unit_cents: 240000 }] },
      ],
    }],
  });
  assert.equal(result.source, "template");
  assert.equal(result.tiers[0].items[0].unit_cents, 89900);
  assert.equal(result.tiers[0].items[0].price_item_id, "wh40");
  assert.equal(result.tiers[0].items[0].category, "Material");
  assert.equal(result.tiers[1].items[0].unit_cents, 4500);
  assert.equal(result.tiers[1].items[0].qty, 2);
  assert.equal(result.tiers[1].items[0].price_item_id, undefined);
  assert.match(result.message, /Water heater/);
  const guide = localize(PRICE_REFS.find((r) => r.id === "water-heater")!, "CA");
  assert.equal(result.tiers.some((t) => t.items.some((i) => i.unit_cents === guide.low * 100)), false);
});

test("the area guide low, typical, and high become Good, Better, and Best for the customer's state", () => {
  const ref = PRICE_REFS.find((r) => r.id === "panel")!;
  const local = localize(ref, "CA");
  const result = suggestJobTiers({
    jobText: "Electrical panel replacement",
    address: "1550 Pleasant Grove Blvd, Roseville, CA 95678",
    priceBook: [bookItem("200A panel + breakers", 128000, "Material")],
  });
  assert.equal(result.source, "guide");
  assert.equal(result.state, "CA");
  assert.equal(result.tiers[0].items.length, 1);
  assert.equal(result.tiers[0].items[0].unit_cents, local.low * 100);
  assert.equal(result.tiers[1].items[0].unit_cents, (local.avg ?? 0) * 100);
  assert.equal(result.tiers[2].items[0].unit_cents, local.high * 100);
  assert.notEqual(result.tiers[0].items[0].unit_cents, ref.low * 100);
  assert.match(result.tiers[0].items[0].description, /Standard/);
  assert.match(result.tiers[0].items[0].description, /area guide low/);
  assert.match(result.tiers[0].items[0].description, /California/);
  assert.match(result.tiers[1].items[0].description, /Mid-grade/);
  assert.match(result.tiers[2].summary, /warranty/i);
  assert.match(result.message, /Roseville/);
  assert.match(result.message, /95678/);
  assert.match(result.message, /Angi/);
  assert.match(result.message, /200A panel \+ breakers/);
  assert.doesNotMatch(result.message, /Line set/);
  assert.match(result.message, /not as Good, Better, and Best/);
  assert.equal(result.tiers.some((t) => t.items.some((i) => i.unit_cents === 128000)), false);
  assert.equal(result.tiers[0].items[0].price_item_id, undefined);
  assert.equal(JSON.stringify(result).includes(REVIEW_PREFIX), false);
  assert.equal(JSON.stringify(result).includes("% of this option"), false);
});

test("a guide without a published middle price leaves Better empty", () => {
  const ref = PRICE_REFS.find((r) => r.id === "wh-40")!;
  assert.equal(ref.avg, null);
  const local = localize(ref, "CA");
  const result = suggestJobTiers({
    jobText: "40 gallon water heater",
    address: "Rocklin, CA",
  });
  assert.equal(result.source, "guide");
  assert.equal(result.tiers[0].items[0].unit_cents, local.low * 100);
  assert.equal(result.tiers[1].items.length, 0);
  assert.equal(result.tiers[2].items[0].unit_cents, local.high * 100);
  assert.match(result.message, /no published middle price/i);
});

test("an uncovered job or region is left blank", () => {
  const unknown = suggestJobTiers({ jobText: "Garage door spring", address: "418 Oakmont Dr, Rocklin, CA" });
  assert.equal(unknown.source, "none");
  assert.equal(unknown.tiers.every((t) => t.items.length === 0), true);
  assert.match(unknown.message, /doesn't cover/);

  const noPlace = suggestJobTiers({ jobText: "Electrical panel replacement", address: "" });
  assert.equal(noPlace.source, "none");
  assert.equal(noPlace.tiers.every((t) => t.items.length === 0), true);
  assert.match(noPlace.message, /panel/i);
  assert.match(noPlace.message, /ZIP or city/);

  const clash = suggestJobTiers({ jobText: "Panel upgrade", address: "Roseville, CA 10001" });
  assert.equal(clash.source, "none");
  assert.match(clash.message, /not used|New York/);

  const untitled = suggestJobTiers({ jobText: "  ", address: "95678" });
  assert.equal(untitled.source, "none");
  assert.match(untitled.message, /job title/);
});

test("member pricing still applies to a suggested price book line and not to a guide line", () => {
  const priced = suggestJobTiers({
    jobText: "Panel upgrade",
    priceBook: [
      bookItem("Permit + inspection", 22500, "Service", { id: "permit", tier_group: "Panel", tier_rank: 1 }),
      bookItem("200A panel", 180000, "Material", { id: "panel", tier_group: "Panel", tier_rank: 2 }),
      bookItem("200A panel with surge", 240000, "Equipment", { id: "surge", tier_group: "Panel", tier_rank: 3 }),
    ],
  });
  assert.equal(priced.source, "pricebook");
  const line = priced.tiers[0].items[0];
  const rules: MemberRule[] = [{ plan_id: "care", kind: "category", category: "Service", percent_off: 10 }];
  const [row] = priceRows([{
    description: line.description,
    qty: String(line.qty),
    price: (line.unit_cents / 100).toFixed(2),
    price_item_id: line.price_item_id,
    category: line.category,
    list_cents: line.list_unit_cents,
  }], rules, true);
  assert.equal(row.member_label, "10% member discount");
  assert.equal(row.price, "202.50");

  const guide = suggestJobTiers({ jobText: "Electrical panel replacement", address: "95678" });
  const g = guide.tiers[0].items[0];
  const [same] = priceRows([{
    description: g.description,
    qty: "1",
    price: (g.unit_cents / 100).toFixed(2),
  }], rules, true);
  assert.equal(same.member_label, undefined);
  assert.equal(same.price, (g.unit_cents / 100).toFixed(2));
});

test("tier template migration follows the account RLS pattern and is not granted to anon", () => {
  const sql = readFileSync(new URL("../supabase/migrations/0074_tier_templates.sql", import.meta.url), "utf8");
  assert.match(sql, /create table public\.tier_templates/);
  assert.match(sql, /owner_id uuid not null default public\.account_id\(\)/);
  assert.match(sql, /enable row level security/);
  assert.match(sql, /owner_id = \(select public\.account_id\(\)\)/);
  assert.match(sql, /billing_can_read\(\)/);
  assert.match(sql, /billing_ok\(\)/);
  assert.match(sql, /can_any\(array\['templates', 'estimates'\]\)/);
  assert.match(sql, /can_feature\('templates'\)/);
  assert.match(sql, /for select to authenticated/);
  assert.match(sql, /for update to authenticated/);
  assert.match(sql, /with check/);
  assert.match(sql, /revoke all on table public\.tier_templates from public, anon, authenticated/);
  assert.match(sql, /grant select, insert, update, delete on table public\.tier_templates to authenticated/);
  assert.doesNotMatch(sql, /grant [^;]* to anon/);
  assert.match(sql, /tier_templates_owner_id_idx/);
  assert.match(sql, /tiers->0->>'id' = 'good'/);
});
