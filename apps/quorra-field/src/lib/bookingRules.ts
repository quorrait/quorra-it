// Public booking rules shared by the app tests and the booking edge functions.
// Keep this file in step with supabase/functions/_shared/bookingRules.ts.

export const BOOKING_UPLOAD_MAX_FILES = 3;
export const BOOKING_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;
export const BOOKING_JSON_MAX_BYTES = 45 * 1024 * 1024;
export const BOOKING_MULTIPART_MAX_BYTES = 32 * 1024 * 1024;
export const BOOKING_UPLOAD_TYPES = ["image/jpeg", "image/png", "image/webp", "image/heic", "application/pdf"] as const;

export interface ScreeningQuestion {
  id: string;
  question: string;
  stop_on?: "yes" | "no" | null;
  stop_message?: string;
}

export interface IntakeAnswer {
  id: string;
  question: string;
  answer: string;
}

export interface PresentedSlot {
  start: string;
  end: string;
  window_start: string;
  window_end: string | null;
  label: string;
}

export interface DayHoursLike { open: boolean; start: string; end: string }

const ZIP_RE = /^\d{5}$/;

export function normalizeZip(value: unknown): string {
  const digits = String(value ?? "").replace(/\D/g, "");
  if (digits.length >= 5) return digits.slice(0, 5);
  return digits;
}

export function isFiveDigitZip(value: unknown): boolean {
  return ZIP_RE.test(normalizeZip(value)) && String(value ?? "").replace(/\D/g, "").length >= 5;
}

export function normalizeAllowedZips(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const zip = normalizeZip(item);
    if (!ZIP_RE.test(zip) || seen.has(zip)) continue;
    seen.add(zip);
    out.push(zip);
  }
  return out;
}

export function zipGateActive(allowedZips: unknown): boolean {
  return normalizeAllowedZips(allowedZips).length > 0;
}

export function zipIsAllowed(zip: unknown, allowedZips: unknown): boolean {
  const allowed = normalizeAllowedZips(allowedZips);
  if (!allowed.length) return true;
  const got = normalizeZip(zip);
  return ZIP_RE.test(got) && allowed.includes(got);
}

export function zipsInAddress(address: unknown): string[] {
  const found = String(address ?? "").match(/\b\d{5}\b/g) ?? [];
  return [...new Set(found)];
}

export function addressZipMismatch(address: unknown, allowedZips: unknown): boolean {
  if (!zipGateActive(allowedZips)) return false;
  return zipsInAddress(address).some((zip) => !zipIsAllowed(zip, allowedZips));
}

export function isStreetAddress(value: unknown): boolean {
  const text = String(value ?? "").trim();
  if (!text) return false;
  if (/^\d{5}(?:-\d{4})?$/.test(text)) return false;
  if (/^[\d\s,.-]+$/.test(text)) return false;
  return /[A-Za-z]/.test(text);
}

export function withZipAddress(address: unknown, zip: unknown): string {
  const street = String(address ?? "").trim();
  const code = normalizeZip(zip);
  if (!street) return ZIP_RE.test(code) ? code : "";
  if (ZIP_RE.test(code) && !street.includes(code)) return `${street}, ${code}`;
  return street;
}

export function defaultOutOfAreaMessage(phone?: string | null): string {
  const shown = formatPhoneDisplay(phone);
  if (shown) return `Sorry, we don't currently service that ZIP code. Please call or text ${shown} and we'll see how we can help.`;
  return "Sorry, we don't currently service that ZIP code. Please call or text us and we'll see how we can help.";
}

export function outOfAreaMessage(custom: unknown, phone?: string | null): string {
  const text = typeof custom === "string" ? custom.trim() : "";
  return text || defaultOutOfAreaMessage(phone);
}

export function normalizeScreeningQuestions(value: unknown): ScreeningQuestion[] {
  if (!Array.isArray(value)) return [];
  const out: ScreeningQuestion[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    const id = String(row.id ?? "").trim();
    const question = String(row.question ?? "").trim();
    if (!id || !question) continue;
    const stop = row.stop_on === "yes" || row.stop_on === "no" ? row.stop_on : null;
    const stop_message = typeof row.stop_message === "string" ? row.stop_message.trim() : "";
    out.push({ id, question, stop_on: stop, stop_message: stop_message || undefined });
  }
  return out;
}

export function normalizeYesNo(value: unknown): "yes" | "no" | "" {
  const text = String(value ?? "").trim().toLowerCase();
  if (text === "yes" || text === "y" || text === "true") return "yes";
  if (text === "no" || text === "n" || text === "false") return "no";
  return "";
}

export function normalizeScreeningAnswers(questions: unknown, answers: unknown): IntakeAnswer[] {
  const list = normalizeScreeningQuestions(questions);
  const given = new Map<string, IntakeAnswer>();
  if (Array.isArray(answers)) {
    for (const raw of answers) {
      if (!raw || typeof raw !== "object") continue;
      const row = raw as Record<string, unknown>;
      const id = String(row.id ?? "").trim();
      if (!id) continue;
      const question = String(row.question ?? "").trim();
      given.set(id, { id, question, answer: normalizeYesNo(row.answer) });
    }
  } else if (answers && typeof answers === "object") {
    for (const [id, value] of Object.entries(answers as Record<string, unknown>)) {
      const key = id.trim();
      if (!key) continue;
      given.set(key, { id: key, question: "", answer: normalizeYesNo(value) });
    }
  }
  if (!list.length) return [...given.values()];
  return list.map((q) => {
    const hit = given.get(q.id);
    return { id: q.id, question: q.question, answer: hit?.answer ?? "" };
  });
}

export function screeningStop(
  questions: unknown,
  answers: unknown,
): { stopped: boolean; message: string; question?: ScreeningQuestion } {
  const list = normalizeScreeningQuestions(questions);
  const given = new Map(normalizeScreeningAnswers(list, answers).map((row) => [row.id, row.answer]));
  for (const q of list) {
    const answer = given.get(q.id) ?? "";
    if (q.stop_on && answer === q.stop_on) {
      return {
        stopped: true,
        message: q.stop_message || "Please call us so we can help with this right away.",
        question: q,
      };
    }
  }
  return { stopped: false, message: "" };
}

export function screeningAnswersComplete(questions: unknown, answers: unknown): boolean {
  const list = normalizeScreeningQuestions(questions);
  if (!list.length) return true;
  const normalized = normalizeScreeningAnswers(list, answers);
  const stop = screeningStop(list, normalized);
  if (stop.stopped) return false;
  return normalized.every((row) => row.answer === "yes" || row.answer === "no");
}

export function digitsPhone(value: unknown): string {
  return String(value ?? "").replace(/\D/g, "");
}

export function formatPhoneDisplay(value: unknown): string {
  const digits = digitsPhone(value);
  const ten = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  if (ten.length === 10) return `(${ten.slice(0, 3)}) ${ten.slice(3, 6)}-${ten.slice(6)}`;
  return String(value ?? "").trim();
}

export function telHref(value: unknown): string {
  const digits = digitsPhone(value);
  if (!digits) return "";
  return `tel:${digits.length === 10 ? "+1" + digits : digits.length === 11 && digits.startsWith("1") ? "+" + digits : digits}`;
}

export function smsHref(value: unknown): string {
  const tel = telHref(value);
  return tel ? tel.replace(/^tel:/, "sms:") : "";
}

function parts(ts: number, tz: string) {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });
  const o: Record<string, number> = {};
  for (const p of f.formatToParts(new Date(ts))) if (p.type !== "literal") o[p.type] = Number(p.value);
  return o;
}

export function zonedDateKey(ts: number, tz: string): string {
  const p = parts(ts, tz);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

export function isSameZonedDay(a: number, b: number, tz: string): boolean {
  return zonedDateKey(a, tz) === zonedDateKey(b, tz);
}

const mins = (s: string) => {
  const [h, m] = String(s || "").split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
};

export function dayOpenMinutes(days: DayHoursLike[] | undefined, weekday: number): { open: number; close: number } | null {
  const dh = days?.length === 7 ? days[weekday] : null;
  if (dh && !dh.open) return null;
  const open = mins(dh?.start || "08:00");
  const close = (dh?.end || "17:00") === "23:59" ? 1440 : mins(dh?.end || "17:00");
  return { open, close };
}

export function formatClock(ts: number, tz: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(new Date(ts));
}

export function formatDateLabel(ts: number, tz: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "long", month: "long", day: "numeric" }).format(new Date(ts));
}

export function formatShortDateLabel(ts: number, tz: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric" }).format(new Date(ts));
}

export function formatWindowLabel(startMs: number, endMs: number, tz: string): string {
  const start = formatClock(startMs, tz);
  const end = formatClock(endMs, tz);
  const startPeriod = start.slice(-2);
  const endPeriod = end.slice(-2);
  if (startPeriod === endPeriod) return `${start.replace(/\s?[AP]M$/, "")} – ${end}`;
  return `${start} – ${end}`;
}

export function arrivalWindowMinutes(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(Math.max(Math.round(n), 15), 720);
}

export function dailyLimitValue(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.floor(n);
}

export function presentSlots(opts: {
  starts: string[];
  tz: string;
  jobMinutes: number;
  arrivalWindowMinutes?: number;
  days?: DayHoursLike[];
}): PresentedSlot[] {
  const windowMin = arrivalWindowMinutes(opts.arrivalWindowMinutes);
  const jobMinutes = opts.jobMinutes > 0 ? opts.jobMinutes : 120;
  if (!windowMin) {
    return opts.starts.map((start) => {
      const s = new Date(start).getTime();
      return {
        start,
        end: new Date(s + jobMinutes * 60000).toISOString(),
        window_start: start,
        window_end: null,
        label: formatClock(s, opts.tz),
      };
    });
  }

  const daySlots = new Map<string, number[]>();
  for (const start of opts.starts) {
    const s = new Date(start).getTime();
    if (!Number.isFinite(s)) continue;
    const key = zonedDateKey(s, opts.tz);
    const list = daySlots.get(key) ?? [];
    list.push(s);
    daySlots.set(key, list);
  }

  const groups = new Map<string, { start: string; windowStart: number; windowEnd: number }>();
  for (const start of opts.starts) {
    const s = new Date(start).getTime();
    if (!Number.isFinite(s)) continue;
    const p = parts(s, opts.tz);
    const weekday = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
    const dayKey = zonedDateKey(s, opts.tz);
    const sameDay = daySlots.get(dayKey) ?? [s];
    const earliest = Math.min(...sameDay.map((ts) => {
      const part = parts(ts, opts.tz);
      return part.hour * 60 + part.minute;
    }));
    const latest = Math.max(...sameDay.map((ts) => {
      const part = parts(ts, opts.tz);
      return part.hour * 60 + part.minute;
    }));
    const business = dayOpenMinutes(opts.days, weekday);
    const span = business ?? { open: earliest, close: Math.min(1440, latest + windowMin) };
    const slotMin = p.hour * 60 + p.minute;
    const offset = Math.max(0, slotMin - span.open);
    const windowOpenMin = span.open + Math.floor(offset / windowMin) * windowMin;
    const windowCloseMin = Math.min(windowOpenMin + windowMin, span.close);
    const key = `${dayKey}:${windowOpenMin}`;
    if (groups.has(key)) continue;
    const windowStart = zonedWallTime(p.year, p.month, p.day, windowOpenMin, opts.tz);
    const windowEnd = zonedWallTime(p.year, p.month, p.day, windowCloseMin, opts.tz);
    groups.set(key, { start, windowStart, windowEnd });
  }

  return [...groups.values()].map((g) => ({
    start: g.start,
    end: new Date(new Date(g.start).getTime() + jobMinutes * 60000).toISOString(),
    window_start: new Date(g.windowStart).toISOString(),
    window_end: new Date(g.windowEnd).toISOString(),
    label: formatWindowLabel(g.windowStart, g.windowEnd, opts.tz),
  }));
}

function zonedWallTime(year: number, month: number, day: number, minutes: number, tz: string): number {
  const hour = Math.floor(minutes / 60);
  const min = minutes % 60;
  const guess = Date.UTC(year, month - 1, day, hour, min);
  const offset = (ts: number) => {
    const p = parts(ts, tz);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(ts / 60000) * 60000;
  };
  let t = guess - offset(guess);
  t = guess - offset(t);
  return t;
}

export function sanitizeUploadName(name: unknown): string {
  const base = String(name ?? "upload").split(/[/\\]/).pop() || "upload";
  const cleaned = base.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/-+/g, "-").replace(/^\.+/, "").slice(0, 80);
  return cleaned || "upload";
}

export function normalizeUploadType(contentType: unknown, fileName: unknown): string {
  const type = String(contentType ?? "").trim().toLowerCase();
  if ((BOOKING_UPLOAD_TYPES as readonly string[]).includes(type)) return type;
  const name = String(fileName ?? "").toLowerCase();
  if (name.endsWith(".jpg") || name.endsWith(".jpeg")) return "image/jpeg";
  if (name.endsWith(".png")) return "image/png";
  if (name.endsWith(".webp")) return "image/webp";
  if (name.endsWith(".heic") || name.endsWith(".heif")) return "image/heic";
  if (name.endsWith(".pdf")) return "application/pdf";
  return type;
}

export function uploadTypeAllowed(contentType: unknown, fileName: unknown): boolean {
  return (BOOKING_UPLOAD_TYPES as readonly string[]).includes(normalizeUploadType(contentType, fileName));
}

export function sniffUploadType(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
  if (bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d) return "application/pdf";
  if (bytes.length >= 12) {
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]).toLowerCase();
    const ftyp = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
    if (ftyp === "ftyp" && /heic|heif|mif1|msf1|heix/.test(brand)) return "image/heic";
  }
  return "";
}

export function decodeBookingBase64(data: unknown): Uint8Array {
  if (typeof data !== "string" || !data.trim()) throw new Error("Malformed file data");
  const clean = (data.includes(",") ? data.slice(data.indexOf(",") + 1) : data).replace(/\s/g, "");
  if (!clean || /[^A-Za-z0-9+/=]/.test(clean)) throw new Error("Malformed file data");
  try {
    const bin = atob(clean);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    throw new Error("Malformed file data");
  }
}

export function bookingBodyLimit(contentType: unknown): number {
  return String(contentType ?? "").includes("multipart/form-data") ? BOOKING_MULTIPART_MAX_BYTES : BOOKING_JSON_MAX_BYTES;
}

export function serviceDurationMinutes(typeMinutes: unknown, fallback: number): number {
  const n = typeof typeMinutes === "number" ? typeMinutes : Number(typeMinutes);
  if (Number.isFinite(n) && n >= 15 && n <= 720) return Math.round(n);
  return fallback > 0 ? fallback : 120;
}
