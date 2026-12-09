// Pure helpers for membership refunds. No Stripe or Deno imports, so the app tests can run this file.

export class RefundAmountError extends Error {}

/**
 * A full refund plus cancel ends the Stripe subscription now.
 * A partial refund plus cancel keeps the period-end cancel.
 * A membership that is not active already stops now, so a failed card is not retried.
 */
export function endsMembershipNow(input: { status: string; cancel: boolean; fullRefund: boolean }): boolean {
  if (!input.cancel) return false;
  if (input.status !== "active") return true;
  return input.fullRefund;
}

/** How many cents to refund. A null request refunds whatever is left on the charge. */
export function refundRequestCents(input: { chargeCents: number; alreadyRefundedCents: number; requestedCents: number | null }): { cents: number; full: boolean } {
  const charge = input.chargeCents;
  const already = input.alreadyRefundedCents;
  if (!Number.isInteger(charge) || charge < 1) throw new RefundAmountError("This payment has no amount to refund.");
  if (!Number.isInteger(already) || already < 0 || already > charge) throw new RefundAmountError("This payment's refund total is not usable.");
  const remaining = charge - already;
  if (remaining <= 0) throw new RefundAmountError("This payment is already fully refunded.");
  if (input.requestedCents == null) return { cents: remaining, full: true };
  const requested = input.requestedCents;
  if (!Number.isInteger(requested) || requested < 1) throw new RefundAmountError("Enter a refund of at least $0.01.");
  if (requested > remaining) throw new RefundAmountError("That is more than the amount left to refund.");
  return { cents: requested, full: requested === remaining };
}

export function idOf(value: unknown): string | null {
  if (typeof value === "string" && value.length > 0) return value;
  if (value && typeof value === "object" && "id" in value && typeof (value as { id?: unknown }).id === "string") {
    const id = (value as { id: string }).id;
    return id || null;
  }
  return null;
}

export interface InvoicePaymentRefs {
  invoiceId: string | null;
  chargeId: string | null;
  paymentIntentId: string | null;
  amountCents: number | null;
  paidAtUnix: number | null;
}

/**
 * Charge and payment intent on an invoice.
 * Older invoices put them on the invoice. Newer ones list them under payments.
 */
export function invoicePaymentRefs(inv: Record<string, unknown>): InvoicePaymentRefs {
  const invoiceId = typeof inv.id === "string" && inv.id ? inv.id : null;
  let chargeId = idOf(inv.charge);
  let paymentIntentId = idOf(inv.payment_intent);
  const payments = (inv.payments as { data?: unknown } | undefined)?.data;
  if (Array.isArray(payments)) {
    for (const row of payments) {
      if (!row || typeof row !== "object") continue;
      const payment = row as { status?: unknown; payment?: unknown };
      if (payment.status != null && payment.status !== "paid") continue;
      const pay = payment.payment;
      if (!pay || typeof pay !== "object") continue;
      const item = pay as { type?: unknown; payment_intent?: unknown; charge?: unknown };
      if (!chargeId && (item.type === "charge" || item.charge)) chargeId = idOf(item.charge);
      if (!paymentIntentId && (item.type === "payment_intent" || item.payment_intent)) paymentIntentId = idOf(item.payment_intent);
    }
  }
  const amountCents = typeof inv.amount_paid === "number" && Number.isInteger(inv.amount_paid) ? inv.amount_paid : null;
  const transitions = inv.status_transitions as { paid_at?: unknown } | undefined;
  const paidAt = transitions?.paid_at;
  const created = inv.created;
  const paidAtUnix = typeof paidAt === "number" ? paidAt : typeof created === "number" ? created : null;
  return { invoiceId, chargeId, paymentIntentId, amountCents, paidAtUnix };
}
