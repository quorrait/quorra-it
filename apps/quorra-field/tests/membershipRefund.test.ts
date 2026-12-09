import assert from "node:assert/strict";
import { test } from "node:test";
import { endsMembershipNow, invoicePaymentRefs, refundRequestCents, RefundAmountError } from "../supabase/functions/_shared/membershipMoney.ts";

test("a full refund plus cancel ends now, and a partial refund keeps the period end", () => {
  assert.equal(endsMembershipNow({ status: "active", cancel: true, fullRefund: true }), true);
  assert.equal(endsMembershipNow({ status: "active", cancel: true, fullRefund: false }), false);
  assert.equal(endsMembershipNow({ status: "active", cancel: false, fullRefund: true }), false);
  assert.equal(endsMembershipNow({ status: "past_due", cancel: true, fullRefund: false }), true);
});

test("a blank refund amount returns whatever is left on the charge", () => {
  assert.deepEqual(refundRequestCents({ chargeCents: 15900, alreadyRefundedCents: 0, requestedCents: null }), { cents: 15900, full: true });
  assert.deepEqual(refundRequestCents({ chargeCents: 15900, alreadyRefundedCents: 4000, requestedCents: null }), { cents: 11900, full: true });
});

test("a partial refund stays inside the amount still left", () => {
  assert.deepEqual(refundRequestCents({ chargeCents: 15900, alreadyRefundedCents: 0, requestedCents: 500 }), { cents: 500, full: false });
  assert.throws(() => refundRequestCents({ chargeCents: 15900, alreadyRefundedCents: 15000, requestedCents: 1000 }), RefundAmountError);
  assert.throws(() => refundRequestCents({ chargeCents: 15900, alreadyRefundedCents: 15900, requestedCents: null }), /already fully refunded/);
  assert.throws(() => refundRequestCents({ chargeCents: 15900, alreadyRefundedCents: 0, requestedCents: 0 }), /at least/);
});

test("an older invoice exposes its charge, and a newer one exposes the payment intent", () => {
  const older = invoicePaymentRefs({
    id: "in_old",
    amount_paid: 15900,
    charge: "ch_123",
    payment_intent: "pi_123",
    status_transitions: { paid_at: 1_700_000_000 },
  });
  assert.equal(older.invoiceId, "in_old");
  assert.equal(older.chargeId, "ch_123");
  assert.equal(older.paymentIntentId, "pi_123");
  assert.equal(older.amountCents, 15900);
  assert.equal(older.paidAtUnix, 1_700_000_000);

  const newer = invoicePaymentRefs({
    id: "in_new",
    amount_paid: 1500,
    created: 1_700_000_100,
    payments: { data: [{ status: "paid", payment: { type: "payment_intent", payment_intent: "pi_new" } }] },
  });
  assert.equal(newer.chargeId, null);
  assert.equal(newer.paymentIntentId, "pi_new");
  assert.equal(newer.paidAtUnix, 1_700_000_100);
});
