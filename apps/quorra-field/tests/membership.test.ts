import assert from "node:assert/strict";
import { test } from "node:test";
import { cancelWhenLabel, memberSavingsCents, membershipBadgeTone, membershipInFilter, membershipSearchParts, membershipSignupText, percentOffCents, priceRow, renewalTerms, statusLabel, type MemberRule, type PriceRow } from "../src/lib/membership.ts";

function wordsHit(query: string, parts: (string | undefined)[]): boolean {
  const hay = parts.filter((p) => p).join(" ").toLowerCase();
  return query.trim().toLowerCase().split(/\s+/).every((w) => hay.includes(w));
}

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

test("a membership set to cancel shows the end date instead of Active", () => {
  const now = new Date("2026-12-09T20:00:00.000Z");
  assert.equal(cancelWhenLabel("2026-01-09T20:00:00.000Z", now), "Cancels Jan 9");
  assert.equal(cancelWhenLabel("2027-01-09T20:00:00.000Z", now), "Cancels Jan 9, 2027");
  assert.equal(statusLabel("active", true, "2099-06-02T20:00:00.000Z"), "Cancels Jun 2, 2099");
  assert.equal(statusLabel("active", false), "Active");
  assert.equal(membershipBadgeTone("active", true), "warn");
  assert.equal(membershipBadgeTone("active", false), "good");
});

test("members list filters by status and still hides canceled people on Open", () => {
  assert.equal(membershipInFilter("active", "open"), true);
  assert.equal(membershipInFilter("past_due", "open"), true);
  assert.equal(membershipInFilter("incomplete", "open"), true);
  assert.equal(membershipInFilter("canceled", "open"), false);
  assert.equal(membershipInFilter("canceled", "canceled"), true);
  assert.equal(membershipInFilter("active", "canceled"), false);
  assert.equal(membershipInFilter("past_due", "past_due"), true);
  assert.equal(membershipInFilter("incomplete", "incomplete"), true);
  assert.equal(membershipInFilter("canceled", "all"), true);
});

test("member search matches the customer name, email, phone, and plan", () => {
  const parts = membershipSearchParts({
    name: "Maria Delgado",
    email: "maria.delgado@example.com",
    phone: "(916) 555-0142",
    plan: "Care Plan",
    status: "Active",
  });
  assert.equal(wordsHit("maria care", parts), true);
  assert.equal(wordsHit("delgado@example", parts), true);
  assert.equal(wordsHit("555-0142", parts), true);
  assert.equal(wordsHit("9165550142", parts), true);
  const spaced = membershipSearchParts({ phone: "916 555 0142" });
  assert.equal(wordsHit("9165550142", spaced), true);
  assert.equal(wordsHit("summit", parts), false);
});

test("the signup text names the plan, the price, and the link", () => {
  const text = membershipSignupText({
    customerName: "Maria Delgado",
    businessName: "Summit Home Services",
    planName: "Care Plan",
    priceCents: 15900,
    interval: "year",
    url: "https://checkout.stripe.com/c/pay/cs_test_123",
  });
  assert.match(text, /Hi Maria/);
  assert.match(text, /Care Plan/);
  assert.match(text, /\$159\.00 \/ year/);
  assert.match(text, /until you cancel/);
  assert.match(text, /https:\/\/checkout\.stripe\.com\/c\/pay\/cs_test_123/);
  assert.ok(text.length <= 1600);
});

test("signup terms name the price, the renewal, and online cancel", () => {
  const text = renewalTerms({ planName: "Care Plan", priceCents: 15900, interval: "year" });
  assert.match(text, /Care Plan renews automatically at \$159\.00 every year/);
  assert.match(text, /cancel online anytime/);
  assert.match(text, /will not be charged again/);
});
