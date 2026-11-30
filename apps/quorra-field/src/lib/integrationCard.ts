/** Turns quo_public_status() into the flags the app shows. Accepts one row or a list of rows. */
export function quoConnectedFromRpc(data: unknown): { quo_connected: boolean; quo_phone_number: string } {
  const row = firstRow(data);
  const phone = text(row, "phone_number") || text(row, "phoneNumber");
  return { quo_connected: Boolean(phone), quo_phone_number: phone };
}

/** Live cards stay full color. Coming-soon cards get the gray treatment. Connected adds the same green state as Stripe and QuickBooks. */
export function integrationCardClass(live: boolean, connected: boolean): string {
  return ["int-card", live ? "" : "soon", connected ? "on" : ""].filter(Boolean).join(" ");
}

function firstRow(data: unknown): Record<string, unknown> | null {
  const value = Array.isArray(data) ? data[0] : data;
  if (!value || typeof value !== "object") return null;
  return value as Record<string, unknown>;
}

function text(row: Record<string, unknown> | null, key: string): string {
  const value = row?.[key];
  return typeof value === "string" ? value.trim() : "";
}
