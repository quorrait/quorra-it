import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { emailHtml } from "../src/lib/emailHtml.ts";
import { memberSavingsRowHtml, withMemberSavingsLine } from "../src/lib/customHtml.ts";
import { invoiceTotals, taxCents } from "../src/lib/money.ts";
import { cancelWhenLabel, memberSavingsAmount, memberSavingsCents, memberWasCents, membershipBadgeTone, membershipInFilter, membershipSearchParts, membershipSignupText, percentOffCents, priceRow, renewalTerms, statusLabel, type MemberRule, type PriceRow } from "../src/lib/membership.ts";
import { earlyCancelQuote, monthsLeftUntil } from "../supabase/functions/_shared/membershipVisit.ts";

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

test("member savings displays as a negative amount and is not taken off the total again", () => {
  const items = [
    { qty: 1, unit_cents: 3900, list_unit_cents: 12900, member_label: "Member price" },
    { qty: 1, unit_cents: 15750, list_unit_cents: 17500, member_label: "10% member discount" },
  ];
  assert.equal(memberSavingsCents(items), 10750);
  assert.equal(memberSavingsAmount(11000), "\u2212$110.00");
  assert.equal(memberSavingsAmount(10750), "\u2212$107.50");
  assert.equal(memberWasCents(items[0]), 12900);
  assert.equal(memberWasCents({ unit_cents: 1000, list_unit_cents: 1000, member_label: "Member price" }), null);
  const totals = invoiceTotals({ items, tax_rate: 8.25 });
  assert.equal(totals.subtotal, 19650);
  assert.equal(totals.tax, taxCents(19650, 8.25));
  assert.equal(totals.total, totals.subtotal + totals.tax);
  const shown = /^\u2212\$\d{1,3}(?:,\d{3})*\.\d{2}$/;
  assert.match(memberSavingsAmount(11000), shown);
  assert.match(memberSavingsAmount(110000), shown);
  const row = memberSavingsRowHtml(11000);
  assert.match(row, /Member savings/);
  assert.match(row, /\u2212\$110\.00/);
  assert.match(row, /#137a3c/);
  assert.equal(memberSavingsRowHtml(0), "");
  const oldTpl = `<div class="totals"><div><span>Subtotal</span><span>{{subtotal}}</span></div></div>`;
  const injected = withMemberSavingsLine(oldTpl, 11000);
  assert.ok(injected.indexOf("Member savings") < injected.indexOf("Subtotal"));
  assert.equal(withMemberSavingsLine("{{member_savings_row}}<div><span>Subtotal</span></div>", 11000).includes("\u2212$110.00"), false);
  const html = emailHtml({ heading: "Quote", rows: [{ label: "Member savings", value: memberSavingsAmount(11000), good: true }, { label: "Total", value: "$890.00" }] });
  assert.match(html, /color:#137a3c[^>]*>Member savings/);
  assert.match(html, /\u2212\$110\.00/);
  assert.match(html, />\$890\.00</);
});

test("the quote page and customer portal show member savings as a green negative line", () => {
  for (const file of ["../public/quote.js", "../public/portal.js"]) {
    const src = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.match(src, /Member savings/);
    assert.match(src, /\\u2212/);
    assert.match(src, /#137a3c/);
    assert.match(src, /<s>/);
    assert.doesNotMatch(src, /Member savings \(included\)/);
  }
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

test("an early-cancel fee is quoted from the membership snapshot and named before signup", () => {
  const ends = "2027-06-16T00:00:00.000Z";
  const now = new Date("2026-12-16T00:00:00.000Z");
  assert.equal(monthsLeftUntil(ends, now), 6);
  assert.deepEqual(earlyCancelQuote({ mode: "none", minimumTermEndsAt: ends, monthlyPriceCents: 1500, now }), { state: "blocked", cents: 0 });
  assert.deepEqual(earlyCancelQuote({ mode: "flat", flatCents: 4900, minimumTermEndsAt: ends, monthlyPriceCents: 1500, now }), { state: "fee", cents: 4900 });
  assert.deepEqual(earlyCancelQuote({ mode: "remaining", minimumTermEndsAt: ends, monthlyPriceCents: 1500, now }), { state: "fee", cents: 9000 });
  assert.deepEqual(earlyCancelQuote({ mode: "remaining", minimumTermEndsAt: "2026-01-01T00:00:00.000Z", monthlyPriceCents: 1500, now }), { state: "open", cents: 0 });
  const flat = renewalTerms({ planName: "Care Plan", priceCents: 1500, interval: "month", minimumMonths: 12, earlyCancelMode: "flat", earlyCancelFlatCents: 4900 });
  assert.match(flat, /\$49\.00 early-cancellation fee/);
  assert.match(flat, /month to month/);
  const left = renewalTerms({ planName: "Care Plan", priceCents: 1500, interval: "month", minimumMonths: 12, earlyCancelMode: "remaining" });
  assert.match(left, /each month left in the term/);
  const locked = renewalTerms({ planName: "Care Plan", priceCents: 1500, interval: "month", minimumMonths: 12, earlyCancelMode: "none" });
  assert.match(locked, /after that term ends/);
  const sql = readFileSync(new URL("../supabase/migrations/0081_early_cancel_fee.sql", import.meta.url), "utf8");
  assert.match(sql, /early_cancel_mode text not null default 'none'/);
  assert.match(sql, /kind in \('renewal', 'early_cancel'\)/);
  const charge = readFileSync(new URL("../supabase/functions/_shared/membership.ts", import.meta.url), "utf8");
  const fee = charge.slice(charge.indexOf("export async function chargeEarlyCancelFee"), charge.indexOf("async function sendEarlyCancelReceipt"));
  assert.match(fee, /off_session: true/);
  assert.match(fee, /confirm: true/);
  assert.doesNotMatch(fee, /application_fee/);
});
