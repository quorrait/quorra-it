import assert from "node:assert/strict";
import { test } from "node:test";
import { invoiceTotals, taxCents, taxPercent } from "../src/lib/money.ts";
import { defaultTaxRate, taxRateAfterStateChange } from "../src/lib/stateTax.ts";
import { tierTotal } from "../src/lib/tiers.ts";

const item = [{ description: "Repair", qty: 1, unit_cents: 10000 }];
const tier = { id: "good" as const, summary: "", items: item };

test("0, null, blank, and a none value are no tax, and 0 stays in the save payload", () => {
  for (const rate of [0, "0", "0.000", null, undefined, "", "none", "no tax", Number.NaN]) {
    assert.equal(taxPercent(rate), 0, String(rate));
    assert.equal(taxCents(10000, rate), 0, String(rate));
    assert.equal(invoiceTotals({ items: item, tax_rate: rate }).total, 10000, String(rate));
  }
  for (const raw of [0, null, "", "none"]) {
    const saved = JSON.parse(JSON.stringify({ tax_rate: taxPercent(raw) })) as { tax_rate: number };
    assert.equal(saved.tax_rate, 0);
    assert.equal("tax_rate" in saved, true);
  }
});

test("a real rate still adds tax, including a numeric string from the database", () => {
  assert.equal(taxPercent(7.75), 7.75);
  assert.equal(taxPercent("7.75"), 7.75);
  assert.equal(taxCents(1299, 7.75), 101);
  assert.equal(invoiceTotals({ items: item, tax_rate: 8.5 }).tax, 850);
  assert.equal(invoiceTotals({ items: item, tax_rate: "8.5" }).total, 10850);
});

test("a business rate of 0 or null does not fall back to the state sales tax", () => {
  assert.equal(defaultTaxRate({ tax_rate: 0, state: "CA" }), 0);
  assert.equal(defaultTaxRate({ tax_rate: null, state: "CA" }), 0);
  assert.equal(defaultTaxRate({ tax_rate: null, state: null }), 0);
  assert.equal(defaultTaxRate({ tax_rate: 8.25, state: "CA" }), 8.25);
});

test("changing state keeps an explicit 0 and a custom rate, and follows a state rate the owner had accepted", () => {
  assert.equal(taxRateAfterStateChange(0, "CA", "TX"), 0);
  assert.equal(taxRateAfterStateChange("", "CA", "TX"), 0);
  assert.equal(taxRateAfterStateChange(null, "", "CA"), 0);
  assert.equal(taxRateAfterStateChange(7.25, "CA", "TX"), 6.25);
  assert.equal(taxRateAfterStateChange(9.5, "CA", "TX"), 9.5);
  assert.equal(taxRateAfterStateChange(7.25, "CA", ""), 7.25);
});

test("new estimates and invoices start at 0 when the business has none, and a document rate is kept", () => {
  // Same rule as EstimateForm and InvoiceForm: only null or undefined falls through to the business rate.
  const start = (doc: number | null | undefined, tax_rate: number | null, state: string | null) =>
    doc ?? defaultTaxRate({ tax_rate, state });
  assert.equal(start(undefined, 0, "CA"), 0);
  assert.equal(start(undefined, null, "CA"), 0);
  assert.equal(start(0, 8.25, "CA"), 0);
  assert.equal(start(6.5, 0, "CA"), 6.5);
  assert.equal(start(undefined, 8.25, "TX"), 8.25);
});

test("Good, Better, and Best totals charge the document rate, and 0 or null adds nothing", () => {
  assert.equal(tierTotal(tier, 0), 10000);
  assert.equal(tierTotal(tier, null as unknown as number), 10000);
  assert.equal(tierTotal(tier, 10), 11000);
});
