// Payload helpers for Settings → Booking and leads. Keep save logic out of the card so tests can cover it.
import { dailyLimitValue, normalizeAllowedZips, normalizeScreeningQuestions, type ScreeningQuestion } from "./bookingRules";
import type { BusinessHours, JobType, OnlineBooking } from "./types";
import { signalEmailError, webhookUrlError } from "./bookingOps";

export const BOOKING_DURATIONS = [
  { minutes: null, label: "Default" },
  { minutes: 30, label: "30 min" },
  { minutes: 60, label: "1 hr" },
  { minutes: 90, label: "1.5 hrs" },
  { minutes: 120, label: "2 hrs" },
  { minutes: 180, label: "3 hrs" },
  { minutes: 240, label: "4 hrs" },
  { minutes: 360, label: "6 hrs" },
] as const;

export const ARRIVAL_WINDOWS = [
  { minutes: 0, label: "Exact start time" },
  { minutes: 60, label: "1-hour window" },
  { minutes: 120, label: "2-hour window" },
  { minutes: 180, label: "3-hour window" },
  { minutes: 240, label: "4-hour window" },
] as const;

export const BUFFER_CHOICES = [0, 15, 30, 45, 60] as const;

export const US_TIMEZONES = [
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Phoenix",
  "America/Los_Angeles",
  "America/Anchorage",
  "Pacific/Honolulu",
] as const;

export interface BookingEditorDraft {
  enabled: boolean;
  job_type_ids: string[];
  member_ids: string[];
  hours: BusinessHours;
  limitZips: boolean;
  zipText: string;
  out_of_area_message: string;
  screening_questions: ScreeningQuestion[];
  next_working_day_only: boolean;
  arrival_window_minutes: number;
  daily_limit: string;
  hoursEdited?: boolean;
  clearHoursOverride?: boolean;
  alert_member_ids?: string[];
  signal_email?: string;
  webhook_url?: string;
}

export interface ServiceDraft {
  duration_minutes: number | null;
  booking_price_label: string;
  booking_description: string;
}

/** Split a ZIP field on commas or spaces and keep unique 5-digit codes. */
export function parseZipList(text: unknown): string[] {
  const parts = String(text ?? "").split(/[\s,]+/).map((part) => part.trim()).filter(Boolean);
  return normalizeAllowedZips(parts);
}

export function formatZipList(zips: unknown): string {
  return normalizeAllowedZips(zips).join(", ");
}

export function newScreeningId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `q_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }
}

/** Drop blank questions, fill missing ids, and keep stop_on as yes, no, or null. */
export function sanitizeScreeningQuestions(value: unknown): ScreeningQuestion[] {
  if (!Array.isArray(value)) return [];
  const prepared = value.map((raw) => {
    if (!raw || typeof raw !== "object") return raw;
    const row = raw as Record<string, unknown>;
    const id = String(row.id ?? "").trim() || newScreeningId();
    return { ...row, id };
  });
  return normalizeScreeningQuestions(prepared);
}

export function parseArrivalWindow(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const allowed = ARRIVAL_WINDOWS.map((row) => row.minutes);
  if ((allowed as number[]).includes(n)) return n;
  return allowed.reduce((best, cur) => (Math.abs(cur - n) < Math.abs(best - n) ? cur : best), 0);
}

export function parseDailyLimitInput(value: unknown): number | null {
  if (value == null) return null;
  const text = String(value).trim();
  if (!text) return null;
  return dailyLimitValue(text);
}

export function validTimeZone(value: unknown): boolean {
  const tz = String(value ?? "").trim();
  if (!tz) return false;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function timezoneSaveError(value: unknown): string | null {
  if (validTimeZone(value)) return null;
  return "Pick a valid time zone, such as America/Los_Angeles.";
}

export function timezoneChoices(saved?: string | null): string[] {
  const current = String(saved ?? "").trim();
  const list = [...US_TIMEZONES] as string[];
  if (current && validTimeZone(current) && !list.includes(current)) list.unshift(current);
  return list;
}

export function clampVisitMinutes(value: unknown): number {
  const n = typeof value === "number" ? value : parseInt(String(value ?? "").replace(/\D/g, ""), 10);
  if (!Number.isFinite(n) || n <= 0) return 15;
  return Math.min(720, Math.max(15, Math.round(n)));
}

/** Keep at least one offered service. Empty job_type_ids means "offer every service" on the server. */
export function nextOfferedServiceIds(activeIds: string[], currentOffered: string[], toggledId: string): { ids: string[]; blocked: boolean } {
  const current = currentOffered.length ? currentOffered : activeIds;
  const next = current.includes(toggledId) ? current.filter((id) => id !== toggledId) : [...current, toggledId];
  if (next.length === 0) return { ids: current.filter((id) => activeIds.includes(id)), blocked: true };
  const allOn = activeIds.length > 0 && activeIds.every((id) => next.includes(id));
  return { ids: allOn ? [] : next, blocked: false };
}

export function jobTypeBookingFields(draft: ServiceDraft): Pick<JobType, "duration_minutes" | "booking_price_label" | "booking_description"> {
  return {
    duration_minutes: draft.duration_minutes,
    booking_price_label: blankToNull(draft.booking_price_label),
    booking_description: blankToNull(draft.booking_description),
  };
}

export function parseBufferMinutes(value: unknown): number {
  const n = typeof value === "number" ? value : Number(String(value ?? "").replace(/\D/g, ""));
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(Math.floor(n), 240);
}

export function durationSelectValue(minutes: number | null | undefined): string {
  if (minutes == null || !Number.isFinite(minutes) || minutes <= 0) return "";
  return String(minutes);
}

export function parseDurationSelect(value: unknown): number | null {
  const text = String(value ?? "").trim();
  if (!text) return null;
  const n = Number(text);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n);
}

export function blankToNull(value: unknown): string | null {
  const text = String(value ?? "").trim();
  return text ? text : null;
}

/**
 * Rebuild online_booking for save. Spreads the stored object first so unknown
 * keys and fields this editor does not touch stay in place.
 */
export function buildOnlineBookingSave(saved: OnlineBooking | undefined, draft: BookingEditorDraft): OnlineBooking {
  const prev = saved ?? {};
  const hours: BusinessHours = {
    ...(prev.hours ?? {}),
    ...draft.hours,
    buffer_minutes: parseBufferMinutes(draft.hours.buffer_minutes),
    job_minutes: clampVisitMinutes(draft.hours.job_minutes),
    tz: validTimeZone(draft.hours.tz) ? String(draft.hours.tz).trim() : (prev.hours?.tz || draft.hours.tz),
  };
  const nextHours = draft.clearHoursOverride
    ? null
    : (draft.hoursEdited || prev.hours)
      ? hours
      : prev.hours;
  return {
    ...prev,
    enabled: Boolean(draft.enabled),
    job_type_ids: [...draft.job_type_ids],
    member_ids: [...draft.member_ids],
    hours: nextHours,
    allowed_zips: draft.limitZips ? parseZipList(draft.zipText) : [],
    out_of_area_message: draft.out_of_area_message.trim(),
    screening_questions: sanitizeScreeningQuestions(draft.screening_questions),
    next_working_day_only: Boolean(draft.next_working_day_only),
    arrival_window_minutes: parseArrivalWindow(draft.arrival_window_minutes),
    daily_limit: parseDailyLimitInput(draft.daily_limit),
    alert_member_ids: uniqueIds(draft.alert_member_ids ?? prev.alert_member_ids),
    signal_email: blankToNull(draft.signal_email ?? prev.signal_email) ?? "",
    webhook_url: blankToNull(draft.webhook_url ?? prev.webhook_url) ?? "",
  };
}

function uniqueIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of value) {
    const id = String(raw ?? "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export function bookingAlertSaveError(draft: { signal_email?: string; webhook_url?: string }): string | null {
  return signalEmailError(draft.signal_email) || webhookUrlError(draft.webhook_url);
}

export function jobTypeBookingPatch(type: JobType, draft: ServiceDraft): JobType {
  return {
    ...type,
    duration_minutes: draft.duration_minutes,
    booking_price_label: blankToNull(draft.booking_price_label),
    booking_description: blankToNull(draft.booking_description),
  };
}

export function serviceDraftFromType(type: JobType): ServiceDraft {
  return {
    duration_minutes: type.duration_minutes && type.duration_minutes > 0 ? type.duration_minutes : null,
    booking_price_label: type.booking_price_label ?? "",
    booking_description: type.booking_description ?? "",
  };
}

export function zipLimitError(limitZips: boolean, zipText: string): string | null {
  if (!limitZips) return null;
  if (parseZipList(zipText).length === 0) return "Add at least one 5-digit ZIP code, or turn off the ZIP limit.";
  return null;
}
