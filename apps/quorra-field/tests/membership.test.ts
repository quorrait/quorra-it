import assert from "node:assert/strict";
import { test } from "node:test";
import { memberSavingsCents, percentOffCents, priceRow, renewalTerms, type MemberRule, type PriceRow } from "../src/lib/membership.ts";

const rules: MemberRule[] = [
  { plan_id: "care", kind: "item", price_item_id: "call", member_price_cents: 3900 },
  { plan_id: "care", kind: "category", category: "Service", percent_off: 10 },
];

const call: PriceRow = { description: "Service call", qty: "1", price: "129.00", price_item_id: "call", category: "Service", list_cents: 12900 };
const drain: PriceRow = { description: "Drain clearing", qty: "1", price: "175.00", price_item_id: "drain", category: "Service", list_cents: 17500 };

test("a fixed item price wins over a percent off that item's category", () => {
  const priced = priceRow(call, rules, true);
  assert.equal(priced.price, "39.00");
  assert.equal(priced.member_label, "Member price");
  assert.equal(priced.list_cents, 12900);
});

test("a category rule takes a percent off the list price", () => {
  const priced = priceRow(drain, rules, true);
  assert.equal(priced.price, "157.50");
  assert.equal(priced.member_label, "10% member discount");
  assert.equal(percentOffCents(17500, 10), 15750);
});

test("a customer who is not an active member is put back on the list price", () => {
  const member = priceRow(call, rules, true);
  const restored = priceRow(member, rules, false);
  assert.equal(restored.price, "129.00");
  assert.equal(restored.member_label, undefined);
});

test("a typed price is left alone", () => {
  const typed: PriceRow = { ...call, price: "80.00", price_override: true, member_label: undefined };
  const priced = priceRow(typed, rules, true);
  assert.equal(priced.price, "80.00");
  assert.equal(priced.member_label, undefined);
});

test("member savings is the difference already included in the line", () => {
  const saved = memberSavingsCents([
    { qty: 1, unit_cents: 3900, list_unit_cents: 12900, member_label: "Member price" },
    { qty: 2, unit_cents: 1000, list_unit_cents: 1000, member_label: "Member price" },
  ]);
  assert.equal(saved, 9000);
});

test("signup terms name the price, the renewal, and online cancel", () => {
  const text = renewalTerms({ planName: "Care Plan", priceCents: 15900, interval: "year" });
  assert.match(text, /Care Plan renews automatically at \$159\.00 every year/);
  assert.match(text, /cancel online anytime/);
  assert.match(text, /will not be charged again/);
});
