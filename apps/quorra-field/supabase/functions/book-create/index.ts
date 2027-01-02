// Public: a customer books a diagnostic or estimate. Creates a scheduled job assigned to a free bookable tech.
// Deploy with --no-verify-jwt. Does not text or email the customer.
import { featureOn } from "../_shared/plan.ts";
import { availableSlots, normHours } from "../_shared/schedule.ts";
import { bookingHours } from "../_shared/techAvailability.ts";
import { syncJobToGoogle } from "../_shared/gcal.ts";
import { notifyAccount } from "../_shared/alert.ts";
import { bookingSignalFromJob } from "../_shared/bookingSignal.ts";
import { admin, billingActive, handler, HttpError, json } from "../_shared/util.ts";
import { clientIp, rateLimit } from "../_shared/limit.ts";
import { syncCustomerContactQuietly } from "../_shared/quoSyncRun.ts";
import {
  BOOKING_UPLOAD_MAX_BYTES,
  BOOKING_UPLOAD_MAX_FILES,
  addressZipMismatch,
  arrivalWindowMinutes,
  bookingBodyLimit,
  dailyLimitValue,
  decodeBookingBase64,
  formatDateLabel,
  formatPhoneDisplay,
  formatWindowLabel,
  isSameZonedDay,
  isStreetAddress,
  normalizeAllowedZips,
  normalizeScreeningAnswers,
  normalizeScreeningQuestions,
  normalizeZip,
  outOfAreaMessage,
  presentSlots,
  sanitizeUploadName,
  screeningAnswersComplete,
  screeningStop,
  serviceDurationMinutes,
  sniffUploadType,
  uploadTypeAllowed,
  withZipAddress,
  zipGateActive,
  zipIsAllowed,
} from "../_shared/bookingRules.ts";

const clip = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

interface UploadFile {
  name: string;
  content_type: string;
  bytes: Uint8Array;
}

function rejectOversized(req: Request) {
  const raw = req.headers.get("content-length");
  if (raw == null || raw === "") return;
  const len = Number(raw);
  if (!Number.isFinite(len) || len < 0) throw new HttpError(400, "Invalid request");
  if (len > bookingBodyLimit(req.headers.get("content-type"))) {
    throw new HttpError(413, "That request is too large.");
  }
}

async function readBody(req: Request): Promise<{ fields: Record<string, unknown>; files: UploadFile[] }> {
  const type = req.headers.get("content-type") || "";
  if (type.includes("multipart/form-data")) {
    const form = await req.formData();
    const fields: Record<string, unknown> = {};
    for (const [key, value] of form.entries()) {
      if (typeof value === "string") fields[key] = value;
    }
    const rawAnswers = fields.screening_answers ?? fields.intake_answers;
    if (typeof rawAnswers === "string") {
      try { fields.intake_answers = JSON.parse(rawAnswers); } catch { fields.intake_answers = []; }
    } else if (rawAnswers != null) {
      fields.intake_answers = rawAnswers;
    }
    const files: UploadFile[] = [];
    for (const value of form.getAll("files").concat(form.getAll("file"))) {
      if (typeof value === "string") continue;
      const buf = new Uint8Array(await value.arrayBuffer());
      files.push({ name: value.name || "upload", content_type: value.type || "", bytes: buf });
    }
    return { fields, files };
  }
  const b = await req.json().catch(() => null);
  if (!b || typeof b !== "object") throw new HttpError(400, "Invalid request");
  const fields = b as Record<string, unknown>;
  if (fields.screening_answers != null && fields.intake_answers == null) fields.intake_answers = fields.screening_answers;
  const files: UploadFile[] = [];
  if (Array.isArray(fields.attachments)) {
    for (const raw of fields.attachments) {
      if (!raw || typeof raw !== "object") continue;
      const row = raw as Record<string, unknown>;
      const data = typeof row.data === "string" ? row.data : "";
      if (!data) continue;
      try {
        files.push({
          name: clip(row.name, 120) || "upload",
          content_type: clip(row.content_type, 80),
          bytes: decodeBookingBase64(data),
        });
      } catch {
        throw new HttpError(400, "One of the attached files could not be read.");
      }
    }
  }
  return { fields, files };
}

handler(async (req) => {
  if (req.method !== "POST") throw new HttpError(405, "POST only");
  await rateLimit("book-create", clientIp(req), 20, 3600);
  rejectOversized(req);
  const { fields: b, files } = await readBody(req);
  if (clip(b.hp, 50)) return json({ ok: true });

  const key = clip(b.k, 64);
  const name = clip(b.name, 120);
  const phone = clip(b.phone, 40);
  const email = clip(b.email, 160);
  const zip = normalizeZip(b.zip);
  let address = clip(b.address, 200);
  const notes = clip(b.notes, 2000);
  const typeId = clip(b.job_type_id, 40);
  const startIso = clip(b.start, 40);
  const windowEndIso = clip(b.arrival_window_end, 40);
  if (!key) throw new HttpError(400, "Missing booking key");
  if (!name) throw new HttpError(400, "Please enter your name");
  if (!phone) throw new HttpError(400, "Please enter a phone number");
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, "Please enter a valid email address");
  if (!isStreetAddress(address)) throw new HttpError(400, "Please enter the street address");
  if (!typeId) throw new HttpError(400, "Please pick a service");
  const startMs = Date.parse(startIso);
  if (!Number.isFinite(startMs)) throw new HttpError(400, "Please pick a time");
  if (files.length > BOOKING_UPLOAD_MAX_FILES) throw new HttpError(400, "Please attach up to 3 files.");

  const db = admin();
  const { data: biz } = await db.from("business").select("owner_id,name,phone,hours,online_booking").eq("lead_key", key).maybeSingle();
  if (!biz || !(await billingActive(biz.owner_id))) throw new HttpError(404, "This booking page is not active");
  const booking = (biz.online_booking ?? {}) as {
    enabled?: boolean;
    hours?: unknown;
    allowed_zips?: unknown;
    out_of_area_message?: unknown;
    screening_questions?: unknown;
    next_working_day_only?: boolean;
    arrival_window_minutes?: unknown;
    daily_limit?: unknown;
  };
  if (!booking.enabled) throw new HttpError(404, "Online booking is not turned on.");
  if (!(await featureOn(biz.owner_id, "booking"))) throw new HttpError(403, "Online booking is on the Essentials plan.");

  const allowedZips = normalizeAllowedZips(booking.allowed_zips);
  const areaMessage = outOfAreaMessage(booking.out_of_area_message, biz.phone);
  if (zipGateActive(allowedZips) && (!zipIsAllowed(zip, allowedZips) || addressZipMismatch(address, allowedZips))) {
    throw new HttpError(409, areaMessage, { code: "out_of_area", out_of_area_message: areaMessage, business_phone: biz.phone ?? "" });
  }
  address = withZipAddress(address, zip);

  const questions = normalizeScreeningQuestions(booking.screening_questions);
  const answers = normalizeScreeningAnswers(questions, b.intake_answers);
  if (questions.length) {
    const stop = screeningStop(questions, answers);
    if (stop.stopped) {
      throw new HttpError(409, stop.message, { code: "screening_stopped", stop_message: stop.message, business_phone: biz.phone ?? "" });
    }
    if (!screeningAnswersComplete(questions, answers)) throw new HttpError(400, "Please answer each question.");
  }

  const { data: jobType } = await db.from("job_types").select("id,name,duration_minutes,booking_price_label,active").eq("id", typeId).eq("owner_id", biz.owner_id).maybeSingle();
  if (!jobType?.active) throw new HttpError(400, "Please pick a service");

  const hoursRaw = (booking.hours as never) || biz.hours;
  const hours = normHours(bookingHours(biz.hours as never, { hours: booking.hours as never }));
  const duration = serviceDurationMinutes(jobType.duration_minutes, hours.job_minutes);
  const dailyLimit = dailyLimitValue(booking.daily_limit);
  const nextWorkingDayOnly = booking.next_working_day_only === true;
  const windowMinutes = arrivalWindowMinutes(booking.arrival_window_minutes);

  if (nextWorkingDayOnly && isSameZonedDay(startMs, Date.now(), hours.tz)) {
    throw new HttpError(409, "Please pick a time on the next working day or later.", { code: "slot_taken" });
  }

  const { slots } = await availableSlots(db, biz.owner_id, hoursRaw, undefined, duration, { nextWorkingDayOnly, dailyLimit });
  const start = new Date(startMs).toISOString();
  if (!slots.includes(start)) throw new HttpError(409, "Sorry, that time was just taken. Please pick another.", { code: "slot_taken" });
  const end = new Date(startMs + duration * 60000).toISOString();

  const presented = presentSlots({
    starts: slots,
    tz: hours.tz,
    jobMinutes: duration,
    arrivalWindowMinutes: windowMinutes,
    days: hours.days,
  });
  const chosen = presented.find((slot) => slot.start === start) ?? presented.find((slot) => slot.window_start === start);
  let arrivalWindowEnd: string | null = null;
  if (windowMinutes > 0) {
    const expected = chosen?.window_end ?? null;
    if (!expected) throw new HttpError(409, "Sorry, that time was just taken. Please pick another.", { code: "slot_taken" });
    if (windowEndIso) {
      const got = Date.parse(windowEndIso);
      if (!Number.isFinite(got) || new Date(got).toISOString() !== expected) {
        throw new HttpError(409, "Please pick one of the offered arrival windows.", { code: "slot_taken" });
      }
    }
    arrivalWindowEnd = expected;
  }

  const checkedFiles: { name: string; content_type: string; bytes: Uint8Array }[] = [];
  for (const file of files) {
    if (file.bytes.byteLength > BOOKING_UPLOAD_MAX_BYTES) throw new HttpError(400, "Each file must be 10 MB or smaller.");
    const sniffed = sniffUploadType(file.bytes);
    if (!sniffed || !uploadTypeAllowed(sniffed, file.name)) throw new HttpError(400, "Please attach a photo or PDF.");
    checkedFiles.push({ name: sanitizeUploadName(file.name), content_type: sniffed, bytes: file.bytes });
  }

  const { data: jobId, error } = await db.rpc("book_public_job", {
    p_owner: biz.owner_id,
    p_name: name,
    p_phone: phone,
    p_email: email,
    p_address: address,
    p_job_type_id: typeId,
    p_start: start,
    p_end: end,
    p_notes: notes,
    p_duration_minutes: duration,
    p_daily_limit: dailyLimit,
    p_arrival_window_end: arrivalWindowEnd,
    p_intake_answers: answers,
    p_attachments: [],
  });
  if (error) {
    const msg = `${error.message ?? ""} ${error.details ?? ""}`;
    if (/daily_limit_reached/i.test(msg)) {
      throw new HttpError(409, "That day is fully booked. Please pick another day.", { code: "daily_limit_reached" });
    }
    if (/just taken|pick a time|already passed|pick a service|not turned on|Essentials|up to 3 files/i.test(msg)) {
      throw new HttpError(409, error.message, { code: "slot_taken" });
    }
    if (/book_public_job|schema cache|does not exist/i.test(msg)) throw new HttpError(503, "Online booking needs the latest database update.");
    console.error(error);
    throw new HttpError(500, "Server error");
  }

  const uploaded: { path: string; name: string; content_type: string; size: number }[] = [];
  try {
    for (const file of checkedFiles) {
      const path = `${biz.owner_id}/${jobId}/${crypto.randomUUID()}-${file.name}`;
      const { error: upErr } = await db.storage.from("booking-uploads").upload(path, file.bytes, { contentType: file.content_type, upsert: false });
      if (upErr) {
        console.error(upErr);
        throw new HttpError(500, "Could not save that file. Please try again.");
      }
      uploaded.push({ path, name: file.name, content_type: file.content_type, size: file.bytes.byteLength });
    }
    if (uploaded.length) {
      const { error: jobUp } = await db.from("jobs").update({ attachments: uploaded }).eq("id", jobId);
      const { error: leadUp } = await db.from("leads").update({ attachments: uploaded }).eq("job_id", jobId);
      if (jobUp || leadUp) {
        console.error(jobUp || leadUp);
        throw new HttpError(500, "Could not save that file. Please try again.");
      }
    }
  } catch (e) {
    if (uploaded.length) await db.storage.from("booking-uploads").remove(uploaded.map((f) => f.path)).catch(() => undefined);
    console.error("booking upload", e);
  }

  const { data: job } = await db.from("jobs").select("id,title,assigned_to,start_at,customer_id,address").eq("id", jobId).maybeSingle();
  const when = new Intl.DateTimeFormat("en-US", { timeZone: hours.tz, weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(start));
  await notifyAccount(db, biz.owner_id, {
    title: `Booked: ${job?.title ?? "Visit"} for ${name}`,
    body: `${name} booked ${when}${job?.assigned_to ? ` with ${job.assigned_to}` : ""}.`,
    link: job?.id ? `/jobs/${job.id}` : "/jobs",
    bookingAlerts: true,
  });
  if (job?.id) {
    await syncJobToGoogle(biz.owner_id, job.id);
    const signal = bookingSignalFromJob(db, biz.owner_id, "booking.created", job.id);
    const runtime = (globalThis as { EdgeRuntime?: { waitUntil?: (p: Promise<unknown>) => void } }).EdgeRuntime;
    if (runtime?.waitUntil) runtime.waitUntil(signal);
    else await signal;
  }
  // Booking already succeeded. A Quo miss is logged and queued, not returned to the customer.
  if (typeof job?.customer_id === "string" && job.customer_id) {
    try { await syncCustomerContactQuietly(biz.owner_id, job.customer_id); } catch (e) { console.error("quo contact booking", e); }
  }

  const dateLabel = formatDateLabel(startMs, hours.tz);
  const windowLabel = arrivalWindowEnd
    ? formatWindowLabel(chosen ? Date.parse(chosen.window_start) : startMs, Date.parse(arrivalWindowEnd), hours.tz)
    : new Intl.DateTimeFormat("en-US", { timeZone: hours.tz, hour: "numeric", minute: "2-digit" }).format(new Date(start));
  return json({
    ok: true,
    scheduled_for: start,
    assigned_to: job?.assigned_to ?? "",
    job_id: job?.id ?? jobId,
    date_label: dateLabel,
    window_label: windowLabel,
    arrival_window: Boolean(arrivalWindowEnd),
    service_name: jobType.name,
    address: job?.address || address,
    business_phone: biz.phone ?? "",
    business_phone_display: formatPhoneDisplay(biz.phone),
    price_label: jobType.booking_price_label || "",
  });
});
