// Move / Decline customer delivery. No Deno imports, so tests can run this file.

export type BookingDelivery = "none" | "email" | "quo";

export function parseBookingDelivery(value: unknown): BookingDelivery | null {
  return value === "none" || value === "email" || value === "quo" ? value : null;
}

/**
 * New callers send delivery. Older reschedule callers send notify_customer.
 * delivery "none" always wins, even if notify_customer is true.
 * Omitted delivery keeps the old reschedule path (text and email) unless notify_customer is false.
 */
export function resolveBookingDelivery(body: { delivery?: unknown; notify_customer?: unknown } | null | undefined): BookingDelivery | "legacy" {
  const parsed = parseBookingDelivery(body?.delivery);
  if (parsed) return parsed;
  if (body && "delivery" in body && body.delivery != null && String(body.delivery).trim() !== "") return "none";
  if (body?.notify_customer === false) return "none";
  return "legacy";
}

export function quoDeliveryError(opts: { connected: boolean; allowed: boolean }): string | null {
  if (!opts.allowed) return "Texting from Quo is on the Enterprise plan. Connect Quo under Integrations after you upgrade.";
  if (!opts.connected) return "Quo is not connected. Connect it under Integrations, or send email instead.";
  return null;
}

export function defaultMoveMessage(o: { first: string; service: string; business: string; when: string; phone?: string }): string {
  return `Hi ${o.first}, your ${o.service} with ${o.business} has been moved to ${o.when}.${o.phone ? ` Questions? Call ${o.phone}.` : ""}`;
}

export function defaultDeclineMessage(o: { first: string; service: string; business: string; phone?: string }): string {
  return `Hi ${o.first}, we can't keep the ${o.service} visit with ${o.business} as booked.${o.phone ? ` Please call ${o.phone} if you still need help.` : " Please call us if you still need help."}`;
}
