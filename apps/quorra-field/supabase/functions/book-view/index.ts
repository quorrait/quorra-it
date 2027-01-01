// Public: booking page config and open times for one business. Deploy with --no-verify-jwt.
import { publicBrand } from "../_shared/brandAccent.ts";
import { featureOn } from "../_shared/plan.ts";
import { availableSlots, normHours } from "../_shared/schedule.ts";
import { bookingHours } from "../_shared/techAvailability.ts";
import {
  arrivalWindowMinutes,
  dailyLimitValue,
  normalizeAllowedZips,
  normalizeScreeningQuestions,
  normalizeZip,
  outOfAreaMessage,
  presentSlots,
  serviceDurationMinutes,
  zipGateActive,
  zipIsAllowed,
} from "../_shared/bookingRules.ts";
import { admin, billingActive, handler, HttpError, json } from "../_shared/util.ts";
import { clientIp, rateLimit } from "../_shared/limit.ts";

handler(async (req) => {
  await rateLimit("book-view", clientIp(req), 60, 60);
  const url = new URL(req.url);
  const key = (url.searchParams.get("k") ?? "").trim();
  if (key.length < 8) throw new HttpError(400, "Invalid booking link");
  const db = admin();
  const { data: biz } = await db.from("business").select("owner_id,name,phone,email,logo,hours,lead_key,online_booking,doc_settings").eq("lead_key", key).maybeSingle();
  if (!biz || !(await billingActive(biz.owner_id))) throw new HttpError(404, "This booking page is not active");
  const booking = (biz.online_booking ?? {}) as {
    enabled?: boolean;
    job_type_ids?: string[];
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
  const hasZipGate = zipGateActive(allowedZips);
  const zip = normalizeZip(url.searchParams.get("zip") ?? "");
  const areaMessage = outOfAreaMessage(booking.out_of_area_message, biz.phone);
  if (hasZipGate && url.searchParams.has("zip") && !zipIsAllowed(zip, allowedZips)) {
    throw new HttpError(409, areaMessage, { code: "out_of_area", out_of_area_message: areaMessage, business_phone: biz.phone ?? "" });
  }

  const { data: types } = await db.from("job_types").select("id,name,active,sort_order,duration_minutes,booking_price_label,booking_description").eq("owner_id", biz.owner_id).eq("active", true);
  const picked = Array.isArray(booking.job_type_ids) ? booking.job_type_ids.filter(Boolean) : [];
  const hoursRaw = (booking.hours as never) || biz.hours;
  const hours = normHours(bookingHours(biz.hours as never, { hours: booking.hours as never }));
  const services = (types ?? [])
    .filter((t) => !picked.length || picked.includes(t.id))
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || String(a.name).localeCompare(String(b.name)))
    .map((t) => ({
      id: t.id,
      name: t.name,
      duration_minutes: serviceDurationMinutes(t.duration_minutes, hours.job_minutes),
      booking_price_label: t.booking_price_label || "",
      booking_description: t.booking_description || "",
    }));

  const jobTypeId = (url.searchParams.get("job_type_id") ?? "").trim();
  const chosen = jobTypeId ? services.find((s) => s.id === jobTypeId) : null;
  if (jobTypeId && !chosen) throw new HttpError(400, "Please pick a service.");
  const wantSlots = url.searchParams.get("slots") === "1" || Boolean(jobTypeId);
  if (wantSlots && hasZipGate && !zipIsAllowed(zip, allowedZips)) {
    throw new HttpError(409, areaMessage, { code: "out_of_area", out_of_area_message: areaMessage, business_phone: biz.phone ?? "" });
  }

  const duration = chosen?.duration_minutes ?? hours.job_minutes;
  const windowMinutes = arrivalWindowMinutes(booking.arrival_window_minutes);
  const dailyLimit = dailyLimitValue(booking.daily_limit);
  const nextWorkingDayOnly = booking.next_working_day_only === true;
  const sched = wantSlots
    ? await availableSlots(db, biz.owner_id, hoursRaw, undefined, duration, { nextWorkingDayOnly, dailyLimit })
    : null;
  const slots = sched
    ? presentSlots({
      starts: sched.slots,
      tz: sched.tz,
      jobMinutes: sched.job_minutes,
      arrivalWindowMinutes: windowMinutes,
      days: hours.days,
    })
    : [];
  const brand = publicBrand(biz);
  return json({
    business: { name: brand.name, phone: biz.phone, email: biz.email, logo: brand.logo, accent: brand.accent },
    services,
    slots,
    slot_starts: sched?.slots ?? [],
    tz: sched?.tz ?? hours.tz,
    job_minutes: sched?.job_minutes ?? duration,
    hide_prices: true,
    has_zip_gate: hasZipGate,
    allowed_zips: allowedZips,
    out_of_area_message: areaMessage,
    zip_ok: hasZipGate ? (url.searchParams.has("zip") ? zipIsAllowed(zip, allowedZips) : null) : true,
    screening_questions: normalizeScreeningQuestions(booking.screening_questions),
    next_working_day_only: nextWorkingDayOnly,
    arrival_window_minutes: windowMinutes,
    daily_limit: dailyLimit,
  });
});
