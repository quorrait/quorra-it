import assert from "node:assert/strict";
import { test } from "node:test";
import { qboPending } from "../src/lib/qboSync.ts";
import type { Invoice, Payment } from "../src/lib/types.ts";
import { appCustomerMatch, reuseQboCustomer } from "../supabase/functions/_shared/qboMatch.ts";

const invoice = (patch: Partial<Invoice>): Invoice => ({
  id: "inv1", number: 1001, customer_id: "c1", job_id: null, status: "paid",
  items: [{ description: "Drain", qty: 1, unit_cents: 18500 }], tax_rate: 0,
  issued_at: "2024-05-01T12:00:00.000Z", due_at: "2024-05-15T12:00:00.000Z", qbo_id: null,
  ...patch,
});

test("an imported invoice with no QuickBooks id is not pushed, and neither are its payments", () => {
  const inv = invoice({ qbo_hash: "imported" });
  const pay: Payment = { id: "p1", invoice_id: inv.id, amount_cents: 18500, method: "other", paid_at: inv.issued_at, qbo_id: null };
  assert.deepEqual(qboPending([inv], [pay]), []);
});

test("a new sent invoice is still pushed, and a QuickBooks import with an id can still send a local payment", () => {
  const fresh = invoice({ id: "new", status: "sent" });
  assert.equal(qboPending([fresh], []).length, 1);
  assert.equal(qboPending([fresh], [])[0].action, "sync");

  const pulled = invoice({ qbo_id: "qbo-9", qbo_hash: "imported" });
  const localPay: Payment = { id: "p2", invoice_id: pulled.id, amount_cents: 100, method: "card", paid_at: pulled.issued_at };
  assert.equal(qboPending([pulled], [localPay]).length, 1);
  assert.equal(qboPending([pulled], []).length, 0);
});

test("QuickBooks customers attach to an app customer by email when the name differs", () => {
  const mine = [
    { id: "a", name: "Ada Heating", email: "ada@example.com", qbo_id: null },
    { id: "b", name: "Other", email: "other@example.com", qbo_id: "already" },
  ];
  assert.equal(appCustomerMatch(mine, { Id: "already", DisplayName: "Someone Else" })?.id, "b");
  assert.equal(appCustomerMatch(mine, { Id: "new", DisplayName: "Ada Heating" })?.id, "a");
  assert.equal(appCustomerMatch(mine, { Id: "new", DisplayName: "Heating, Ada", PrimaryEmailAddr: { Address: "Ada@example.com" } })?.id, "a");
  assert.equal(appCustomerMatch(mine, { Id: "new", DisplayName: "Unknown", PrimaryEmailAddr: { Address: "" } }), null);
});

test("a QuickBooks customer id is reused from email only after id and name miss", () => {
  assert.equal(reuseQboCustomer("stored", "name", "email"), "stored");
  assert.equal(reuseQboCustomer(null, "name", "email"), "name");
  assert.equal(reuseQboCustomer(null, null, "email"), "email");
  assert.equal(reuseQboCustomer(null, null, null), null);
});
