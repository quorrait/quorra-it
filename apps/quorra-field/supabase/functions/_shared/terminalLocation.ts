import type { UsAddress } from "./usAddress.ts";

export interface TerminalLocationSnapshot {
  display_name?: string | null;
  address?: {
    line1?: string | null;
    city?: string | null;
    state?: string | null;
    postal_code?: string | null;
    country?: string | null;
  } | null;
}

/** True when the stored Stripe location no longer matches the business name or address. */
export function terminalLocationNeedsUpdate(
  location: TerminalLocationSnapshot | null | undefined,
  displayName: string,
  address: UsAddress,
): boolean {
  if (!location) return true;
  const current = location.address ?? {};
  return (location.display_name ?? "") !== displayName
    || (current.line1 ?? "") !== address.line1
    || (current.city ?? "") !== address.city
    || (current.state ?? "").toUpperCase() !== address.state
    || (current.postal_code ?? "") !== address.postal_code
    || (current.country ?? "US").toUpperCase() !== address.country;
}

/** Stripe idempotency key for one invoice balance. Same invoice and amount reuse the PaymentIntent. */
export function terminalPaymentIntentKey(invoiceId: string, balanceCents: number): string {
  return `ttp-${invoiceId}-${balanceCents}`.slice(0, 255);
}
