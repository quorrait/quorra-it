// Times a contractor can offer on a quote. Wall-clock values are in the business time zone.
// The customer page formats the same way (public/quote.js). Keep the two in step.
import type { BusinessHours, DayHours } from "./types";

export interface OfferSlot {
  start: string;
  end: string;
}

export interface OfferDraft {
  date: string; // YYYY-MM-DD in the business time zone
  start: string; // HH:MM
  end: string;
}

const MAX_SLOTS = 5;
const MAX_WINDOW_MIN = 12 * 60;

const DEFAULT_DAYS: DayHours[] = [0, 1, 2, 3, 4, 5, 6].map((d) => ({ open: d >= 1 && d <= 5, start: "08:00", end: "17:00" }));

/** Same fallback as normHours() in supabase/functions/_shared/schedule.ts. */
export function offerHours(h?: BusinessHours | null) {
  return {
    days: h?.days?.length === 7 ? h.days : DEFAULT_DAYS,
    job_minutes: h?.job_minutes || 120,
    tz: h?.tz || "America/Los_Angeles",
  };
}

export function zoneName(tz: string, now = Date.now()): string {
  try {
    const name = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "long" }).formatToParts(new Date(now)).find((p) => p.type === "timeZoneName")?.value;
    return name || tz;
  } catch {
    return tz;
  }
}

function parts(ts: number, tz: string) {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });
  const o: Record<string, number> = {};
  for (const p of f.formatToParts(new Date(ts))) if (p.type !== "literal") o[p.type] = Number(p.value);
  return o;
}

const offsetMs = (ts: number, tz: string) => {
  const p = parts(ts, tz);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(ts / 60000) * 60000;
};

/** Wall-clock time in a time zone to a real moment. Same math as schedule.ts. */
export function zonedToUtc(y: number, m: number, d: number, h: number, min: number, tz: string): number {
  const guess = Date.UTC(y, m - 1, d, h, min);
  let t = guess - offsetMs(guess, tz);
  const o2 = offsetMs(t, tz);
  t = guess - o2;
  return t;
}

const pad = (n: number) => String(n).padStart(2, "0");
const minsOf = (s: string) => {
  const [h, m] = s.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
};
const hhmm = (m: number) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;

function clock(iso: string, tz: string): { hm: string; period: string } | null {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit", hour12: true }).formatToParts(new Date(iso));
  const hour = parts.find((p) => p.type === "hour")?.value;
  const minute = parts.find((p) => p.type === "minute")?.value;
  const raw = parts.find((p) => p.type === "dayPeriod")?.value ?? "";
  const period = raw.toLowerCase().replace(/\./g, "").replace(/\s/g, "");
  if (!hour || !minute || (period !== "am" && period !== "pm")) return null;
  return { hm: minute === "00" ? hour : `${hour}:${minute}`, period };
}

/** "Tue, Dec 15, 8–10am" in the business time zone. */
export function formatOffer(start: string, end: string, tz: string): string {
  const day = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric" }).format(new Date(start));
  const a = clock(start, tz);
  const b = clock(end, tz);
  if (!a || !b) return day;
  const range = a.period === b.period ? `${a.hm}–${b.hm}${a.period}` : `${a.hm}${a.period}–${b.hm}${b.period}`;
  return `${day}, ${range}`;
}

export function slotToDraft(slot: OfferSlot, tz: string): OfferDraft | null {
  const start = Date.parse(slot.start);
  const end = Date.parse(slot.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  const s = parts(start, tz);
  const e = parts(end, tz);
  const date = `${s.year}-${pad(s.month)}-${pad(s.day)}`;
  const endDate = `${e.year}-${pad(e.month)}-${pad(e.day)}`;
  if (date !== endDate) return null;
  return { date, start: hhmm(s.hour * 60 + s.minute), end: hhmm(e.hour * 60 + e.minute) };
}

export function draftToSlot(d: OfferDraft, tz: string): OfferSlot | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date) || !/^\d{2}:\d{2}$/.test(d.start) || !/^\d{2}:\d{2}$/.test(d.end)) return null;
  const [y, m, day] = d.date.split("-").map(Number);
  const [sh, sm] = d.start.split(":").map(Number);
  const [eh, em] = d.end.split(":").map(Number);
  if ([y, m, day, sh, sm, eh, em].some((n) => !Number.isFinite(n))) return null;
  const start = zonedToUtc(y, m, day, sh, sm, tz);
  const end = zonedToUtc(y, m, day, eh, em, tz);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return { start: new Date(start).toISOString(), end: new Date(end).toISOString() };
}

function overlaps(a: OfferDraft, b: OfferDraft): boolean {
  return a.date === b.date && a.start < b.end && b.start < a.end;
}

/** Next open window inside business hours, after the ones already on the form. */
export function nextDraft(hours: BusinessHours | null | undefined, durationMin: number, existing: OfferDraft[], now = Date.now()): OfferDraft {
  const h = offerHours(hours);
  const length = Math.min(MAX_WINDOW_MIN, Math.max(30, durationMin > 0 ? durationMin : h.job_minutes));
  const today = parts(now, h.tz);
  for (let i = 0; i <= 45; i++) {
    const day = new Date(Date.UTC(today.year, today.month - 1, today.day + i));
    const y = day.getUTCFullYear();
    const m = day.getUTCMonth() + 1;
    const d = day.getUTCDate();
    const dh = h.days[day.getUTCDay()];
    if (!dh?.open) continue;
    const open = minsOf(dh.start);
    const close = dh.end === "23:59" ? 1440 : minsOf(dh.end);
    let startMin = open;
    if (i === 0) {
      const nowMin = today.hour * 60 + today.minute;
      if (nowMin >= open) startMin = Math.ceil((nowMin + 30) / 30) * 30;
    }
    for (let t = startMin; t + length <= close; t += 30) {
      const draft: OfferDraft = { date: `${y}-${pad(m)}-${pad(d)}`, start: hhmm(t), end: hhmm(t + length) };
      const slot = draftToSlot(draft, h.tz);
      if (!slot || Date.parse(slot.start) <= now) continue;
      if (existing.some((e) => overlaps(e, draft))) continue;
      return draft;
    }
  }
  const fallback = parts(now + 86400_000, h.tz);
  return { date: `${fallback.year}-${pad(fallback.month)}-${pad(fallback.day)}`, start: "08:00", end: "10:00" };
}

/** Empty string when the list can be saved. Slots are optional. */
export function validateDrafts(drafts: OfferDraft[], tz: string, now = Date.now()): string {
  if (drafts.length > MAX_SLOTS) return "Offer up to 5 times.";
  const slots: OfferSlot[] = [];
  for (const d of drafts) {
    if (!d.date || !d.start || !d.end) return "Each time needs a date, a start, and an end.";
    if (d.end <= d.start) return "The end time has to be after the start.";
    const slot = draftToSlot(d, tz);
    if (!slot) return "Enter a real date and time.";
    if (Date.parse(slot.end) - Date.parse(slot.start) > MAX_WINDOW_MIN * 60000) return "A time window can be at most 12 hours.";
    if (Date.parse(slot.start) <= now) return "That time is already in the past.";
    if (Date.parse(slot.start) > now + 120 * 86400_000) return "Offer a time within the next 120 days.";
    if (slots.some((s) => s.start === slot.start && s.end === slot.end)) return "Those two windows are the same.";
    slots.push(slot);
  }
  return "";
}

export function draftsToSlots(drafts: OfferDraft[], tz: string): OfferSlot[] {
  return drafts.map((d) => draftToSlot(d, tz)).filter((s): s is OfferSlot => !!s);
}

export function offerLabels(slots: OfferSlot[], tz: string): string[] {
  return slots.map((s) => formatOffer(s.start, s.end, tz));
}

export function slotNote(labels: string[]): string {
  if (!labels.length) return "";
  return `\n\nPick a time:\n${labels.map((l) => `• ${l}`).join("\n")}`;
}

/** YYYY-MM-DD for today in a time zone. */
export function todayKey(tz: string, now = Date.now()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));
  } catch {
    return new Date(now).toISOString().slice(0, 10);
  }
}
