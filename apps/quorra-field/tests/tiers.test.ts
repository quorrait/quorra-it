import test from "node:test";
import assert from "node:assert/strict";
import { needsChoice, newTiers, tierTotal, validTiers, withChoice } from "../src/lib/tiers";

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
});
