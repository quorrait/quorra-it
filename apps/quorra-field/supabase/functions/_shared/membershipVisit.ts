/** Plain helpers shared by the app and the membership edge functions. No Stripe calls. */

export type VisitInterval = "month" | "year";

/**
 * Start of the current membership year, as YYYY-MM-DD (UTC).
 * One included visit is created for each of these years.
 * The year begins on the anniversary of the membership's created_at.
 */
export function membershipYearStart(createdAt: string, now = new Date()): string {
  const start = new Date(createdAt);
  if (Number.isNaN(start.getTime())) return now.toISOString().slice(0, 10);
  const month = start.getUTCMonth();
  const day = start.getUTCDate();
  let year = now.getUTCFullYear();
  let anniversary = utcDate(year, month, day);
  if (anniversary.getTime() > now.getTime()) anniversary = utcDate(year - 1, month, day);
  if (anniversary.getTime() < startOfUtcDay(start).getTime()) anniversary = startOfUtcDay(start);
  return anniversary.toISOString().slice(0, 10);
}

/** When a monthly minimum term ends. The same calendar day, clamped in short months. */
export function minimumTermEndsAt(acceptedAt: string, months: number): string | null {
  const n = Math.floor(months);
  if (!Number.isFinite(n) || n < 1) return null;
  const start = new Date(acceptedAt);
  if (Number.isNaN(start.getTime())) return null;
  const day = start.getUTCDate();
  const shifted = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + n, 1, start.getUTCHours(), start.getUTCMinutes(), start.getUTCSeconds()));
  const last = new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, 0)).getUTCDate();
  shifted.setUTCDate(Math.min(day, last));
  return shifted.toISOString();
}

/** Customer self-cancel is blocked until this instant. Staff cancel does not use this. */
export function minimumTermStillOpen(endsAt: string | null | undefined, now = new Date()): boolean {
  if (!endsAt) return false;
  const end = new Date(endsAt);
  if (Number.isNaN(end.getTime())) return false;
  return end.getTime() > now.getTime();
}

export function minimumTermMessage(endsAt: string, months?: number | null): string {
  const when = new Date(endsAt).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
  const n = Math.floor(Number(months) || 0);
  const term = n > 0 ? `a ${n}-month minimum term` : "a minimum term";
  return `This membership has ${term}. You can cancel online after ${when}. Until then it renews each month.`;
}

function utcDate(year: number, month: number, day: number): Date {
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(day, last)));
}

function startOfUtcDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}
