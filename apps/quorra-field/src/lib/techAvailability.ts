// Open times come from the bookable techs, not from a head-count of Technician roles.
// Keep this file in step with supabase/functions/_shared/techAvailability.ts.

export interface DayHours { open: boolean; start: string; end: string }
export interface Hours { days?: DayHours[]; job_minutes?: number; buffer_minutes?: number; notice_hours?: number; max_days?: number; tz?: string }

export interface BookableTech {
  id: string;
  name: string;
  role: string;
  active: boolean;
  bookable?: boolean | null;
  hours?: Hours | null;
}

export interface BusyJob {
  id: string;
  start_at: string | null;
  end_at: string | null;
  assigned_to?: string | null;
  status?: string | null;
}

export interface ScreeningQuestion {
  id: string;
  question: string;
  stop_on?: "yes" | "no" | null;
  stop_message?: string;
}

export interface OnlineBooking {
  enabled?: boolean;
  job_type_ids?: string[];
  member_ids?: string[];
  hours?: Hours | null;
  allowed_zips?: string[];
  out_of_area_message?: string;
  screening_questions?: ScreeningQuestion[];
  next_working_day_only?: boolean;
  arrival_window_minutes?: number;
  daily_limit?: number | null;
}

const DEFAULT_DAYS: DayHours[] = [0, 1, 2, 3, 4, 5, 6].map((d) => ({ open: d >= 1 && d <= 5, start: "08:00", end: "17:00" }));

export const defaultBookableRole = (role: string) => role === "Technician" || role === "Owner" || role === "Manager";

export function isBookable(tech: BookableTech): boolean {
  if (tech.active === false) return false;
  if (tech.bookable === true) return true;
  if (tech.bookable === false) return false;
  return defaultBookableRole(tech.role);
}

/** Bookable techs for this business. member_ids, when set, is the office's pick. */
export function bookableTechs(team: BookableTech[], booking?: OnlineBooking | null): BookableTech[] {
  const picked = (booking?.member_ids ?? []).filter(Boolean);
  const active = team.filter((t) => t.active !== false);
  if (picked.length) return active.filter((t) => picked.includes(t.id) && isBookable({ ...t, bookable: t.bookable ?? true }));
  return active.filter(isBookable);
}

export function bookingHours(businessHours: Hours | null | undefined, booking?: OnlineBooking | null): Hours {
  if (booking?.hours && (booking.hours.days?.length === 7 || booking.hours.tz || booking.hours.job_minutes)) {
    return { ...(businessHours ?? {}), ...booking.hours, days: booking.hours.days?.length === 7 ? booking.hours.days : businessHours?.days };
  }
  return businessHours ?? {};
}

export function normHours(h: Hours | null | undefined) {
  return {
    days: h?.days?.length === 7 ? h.days : DEFAULT_DAYS,
    job_minutes: h?.job_minutes || 120,
    buffer_minutes: h?.buffer_minutes ?? 30,
    notice_hours: h?.notice_hours ?? 24,
    max_days: Math.min(h?.max_days || 30, 90),
    tz: h?.tz || "America/Los_Angeles",
  };
}

function parts(ts: number, tz: string) {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });
  const o: Record<string, number> = {};
  for (const p of f.formatToParts(new Date(ts))) if (p.type !== "literal") o[p.type] = Number(p.value);
  return o;
}
const offsetMs = (ts: number, tz: string) => { const p = parts(ts, tz); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(ts / 60000) * 60000; };
export function zonedToUtc(y: number, m: number, d: number, h: number, min: number, tz: string): number {
  const guess = Date.UTC(y, m - 1, d, h, min);
  let t = guess - offsetMs(guess, tz);
  t = guess - offsetMs(t, tz);
  return t;
}
const mins = (s: string) => { const [h, m] = s.split(":").map(Number); return (h || 0) * 60 + (m || 0); };

function overlaps(a0: number, a1: number, b0: number, b1: number) {
  return a0 < b1 && b0 < a1;
}

function dayHoursFor(tech: BookableTech, business: ReturnType<typeof normHours>, weekday: number): DayHours {
  const own = tech.hours?.days?.length === 7 ? tech.hours.days[weekday] : null;
  return own ?? business.days[weekday];
}

function jobWindow(j: BusyJob): [number, number] | null {
  if (!j.start_at || !j.end_at) return null;
  const s = new Date(j.start_at).getTime();
  const e = new Date(j.end_at).getTime();
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) return null;
  return [s, e];
}

/** True when this tech can take [start, end). Unassigned overlapping jobs consume one free tech each. */
export function techIsFree(tech: BookableTech, start: number, end: number, jobs: BusyJob[], bufferMin: number, excludeJobId?: string): boolean {
  const lo = start - bufferMin * 60000, hi = end + bufferMin * 60000;
  for (const j of jobs) {
    if (j.id === excludeJobId) continue;
    if (j.status && j.status !== "scheduled" && j.status !== "in_progress") continue;
    const w = jobWindow(j);
    if (!w) continue;
    if ((j.assigned_to ?? "").trim() === tech.name && overlaps(w[0], w[1], lo, hi)) return false;
  }
  return true;
}

export function unassignedOverlapCount(jobs: BusyJob[], start: number, end: number, bufferMin: number, excludeJobId?: string): number {
  const lo = start - bufferMin * 60000, hi = end + bufferMin * 60000;
  let n = 0;
  for (const j of jobs) {
    if (j.id === excludeJobId) continue;
    if (j.status && j.status !== "scheduled" && j.status !== "in_progress") continue;
    if ((j.assigned_to ?? "").trim()) continue;
    const w = jobWindow(j);
    if (w && overlaps(w[0], w[1], lo, hi)) n++;
  }
  return n;
}

export function freeTechsAt(opts: {
  techs: BookableTech[];
  jobs: BusyJob[];
  start: number;
  end: number;
  hours: Hours | null | undefined;
  excludeJobId?: string;
}): BookableTech[] {
  const h = normHours(opts.hours);
  const weekday = new Date(Date.UTC(
    parts(opts.start, h.tz).year,
    parts(opts.start, h.tz).month - 1,
    parts(opts.start, h.tz).day,
  )).getUTCDay();
  const startParts = parts(opts.start, h.tz);
  const endParts = parts(opts.end, h.tz);
  const startMin = startParts.hour * 60 + startParts.minute;
  const endMin = endParts.hour * 60 + endParts.minute + (endParts.day !== startParts.day ? 1440 : 0);
  const free = opts.techs.filter((tech) => {
    const dh = dayHoursFor(tech, h, weekday);
    if (!dh?.open) return false;
    const open = mins(dh.start), close = dh.end === "23:59" ? 1440 : mins(dh.end);
    if (startMin < open || endMin > close) return false;
    return techIsFree(tech, opts.start, opts.end, opts.jobs, h.buffer_minutes, opts.excludeJobId);
  });
  const takenByUnassigned = unassignedOverlapCount(opts.jobs, opts.start, opts.end, h.buffer_minutes, opts.excludeJobId);
  return free.slice(takenByUnassigned);
}

/** Prefer the free tech with the fewest jobs that day, then name. */
export function pickTech(free: BookableTech[], jobs: BusyJob[], start: number, tz: string): BookableTech | null {
  if (!free.length) return null;
  const day = parts(start, tz);
  const scored = free.map((t) => {
    let n = 0;
    for (const j of jobs) {
      if ((j.assigned_to ?? "").trim() !== t.name) continue;
      if (j.status && j.status !== "scheduled" && j.status !== "in_progress") continue;
      if (!j.start_at) continue;
      const p = parts(new Date(j.start_at).getTime(), tz);
      if (p.year === day.year && p.month === day.month && p.day === day.day) n++;
    }
    return { t, n };
  });
  scored.sort((a, b) => a.n - b.n || a.t.name.localeCompare(b.t.name));
  return scored[0]?.t ?? null;
}

const dayKey = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

export function listOpenSlots(opts: {
  hours: Hours | null | undefined;
  techs: BookableTech[];
  jobs: BusyJob[];
  excludeJobId?: string;
  jobMinutes?: number;
  now?: number;
  nextWorkingDayOnly?: boolean;
  dailyLimit?: number | null;
  onlineBookedByDay?: Record<string, number>;
}): { slots: string[]; tz: string; job_minutes: number } {
  const h = normHours(opts.hours);
  if (opts.jobMinutes && opts.jobMinutes > 0) h.job_minutes = opts.jobMinutes;
  const now = opts.now ?? Date.now();
  const techs = opts.techs.length ? opts.techs : [];
  const today = parts(now, h.tz);
  const out: string[] = [];
  if (!techs.length) return { slots: out, tz: h.tz, job_minutes: h.job_minutes };
  const dailyLimit = opts.dailyLimit != null && Number.isFinite(opts.dailyLimit) ? Math.floor(opts.dailyLimit) : null;
  for (let i = 0; i <= h.max_days; i++) {
    if (opts.nextWorkingDayOnly && i === 0) continue;
    const day = new Date(Date.UTC(today.year, today.month - 1, today.day + i));
    const y = day.getUTCFullYear(), m = day.getUTCMonth() + 1, d = day.getUTCDate();
    const weekday = day.getUTCDay();
    const key = dayKey(y, m, d);
    if (dailyLimit != null && dailyLimit >= 0 && (opts.onlineBookedByDay?.[key] ?? 0) >= dailyLimit) continue;
    const openDays = techs.map((t) => dayHoursFor(t, h, weekday)).filter((dh) => dh?.open);
    if (!openDays.length) continue;
    const open = Math.min(...openDays.map((dh) => mins(dh.start)));
    const close = Math.max(...openDays.map((dh) => (dh.end === "23:59" ? 1440 : mins(dh.end))));
    for (let t = open; t + h.job_minutes <= close; t += 30) {
      const s = zonedToUtc(y, m, d, Math.floor(t / 60), t % 60, h.tz);
      const e = s + h.job_minutes * 60000;
      if (opts.nextWorkingDayOnly) {
        if (s < now) continue;
      } else if (s < now + h.notice_hours * 3600_000) continue;
      if (!freeTechsAt({ techs, jobs: opts.jobs, start: s, end: e, hours: h, excludeJobId: opts.excludeJobId }).length) continue;
      out.push(new Date(s).toISOString());
    }
  }
  return { slots: out, tz: h.tz, job_minutes: h.job_minutes };
}

export function filterOpenWindows<T extends { start: string; end: string }>(opts: {
  hours: Hours | null | undefined;
  techs: BookableTech[];
  jobs: BusyJob[];
  slots: T[];
  excludeJobId?: string;
}): T[] {
  return opts.slots.filter((s) => {
    const start = new Date(s.start).getTime();
    const end = new Date(s.end).getTime();
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return false;
    return freeTechsAt({ techs: opts.techs, jobs: opts.jobs, start, end, hours: opts.hours, excludeJobId: opts.excludeJobId }).length > 0;
  });
}
