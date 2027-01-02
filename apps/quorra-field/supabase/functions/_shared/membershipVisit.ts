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

export type EarlyCancelMode = "none" | "flat" | "remaining";

export function earlyCancelMode(value: unknown): EarlyCancelMode {
  return value === "flat" || value === "remaining" ? value : "none";
}

/**
 * Months still left in a minimum term. A partial month counts as one month.
 * Used only while the term is still open.
 */
export function monthsLeftUntil(endsAt: string, now = new Date()): number {
  const end = new Date(endsAt);
  if (Number.isNaN(end.getTime()) || end.getTime() <= now.getTime()) return 0;
  let months = (end.getUTCFullYear() - now.getUTCFullYear()) * 12 + (end.getUTCMonth() - now.getUTCMonth());
  const laterDay = end.getUTCDate() > now.getUTCDate();
  const sameDayLater = end.getUTCDate() === now.getUTCDate()
    && (end.getUTCHours() * 3600 + end.getUTCMinutes() * 60 + end.getUTCSeconds()) > (now.getUTCHours() * 3600 + now.getUTCMinutes() * 60 + now.getUTCSeconds());
  if (laterDay || sameDayLater) months += 1;
  return Math.max(1, months);
}

export interface EarlyCancelQuote {
  /** open: cancel with no fee. fee: charge cents, then cancel. blocked: keep today's lock until the term ends. */
  state: "open" | "fee" | "blocked";
  cents: number;
}

/** The fee copied onto the membership at checkout. Later plan edits do not change this. */
export function earlyCancelQuote(input: {
  mode?: unknown;
  flatCents?: number | null;
  monthlyPriceCents?: number | null;
  minimumTermEndsAt?: string | null;
  introPriceCents?: number | null;
  introEndsAt?: string | null;
  now?: Date;
}): EarlyCancelQuote {
  const now = input.now ?? new Date();
  if (!minimumTermStillOpen(input.minimumTermEndsAt, now)) return { state: "open", cents: 0 };
  const mode = earlyCancelMode(input.mode);
  if (mode === "flat") {
    const flat = Math.floor(Number(input.flatCents) || 0);
    return flat > 0 ? { state: "fee", cents: flat } : { state: "blocked", cents: 0 };
  }
  if (mode === "remaining") {
    const months = monthsLeftUntil(String(input.minimumTermEndsAt), now);
    const introOpen = Boolean(input.introEndsAt) && new Date(String(input.introEndsAt)).getTime() > now.getTime();
    const intro = Math.floor(Number(input.introPriceCents) || 0);
    const price = introOpen && intro > 0 ? intro : Math.floor(Number(input.monthlyPriceCents) || 0);
    const cents = months * price;
    return cents > 0 ? { state: "fee", cents } : { state: "blocked", cents: 0 };
  }
  return { state: "blocked", cents: 0 };
}

/** Sentence added to the renewal terms when a minimum term has an early-cancel fee. */
export function earlyCancelTermsSentence(mode: unknown, flatCents?: number | null): string {
  if (earlyCancelMode(mode) === "flat") {
    const flat = Math.floor(Number(flatCents) || 0);
    if (flat > 0) return `You can cancel online during the term by paying a $${(flat / 100).toFixed(2)} early-cancellation fee.`;
  }
  if (earlyCancelMode(mode) === "remaining") {
    return "You can cancel online during the term by paying the monthly price for each month left in the term.";
  }
  return "You can cancel online after that term ends. Until then the membership continues.";
}

function utcDate(year: number, month: number, day: number): Date {
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(day, last)));
}

function startOfUtcDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}
