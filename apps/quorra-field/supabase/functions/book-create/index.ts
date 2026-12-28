// Public: a customer books a diagnostic or estimate. Creates a scheduled job assigned to a free bookable tech.
// Deploy with --no-verify-jwt.
import { featureOn } from "../_shared/plan.ts";
import { availableSlots, normHours } from "../_shared/schedule.ts";
import { syncJobToGoogle } from "../_shared/gcal.ts";
import { notifyAccount } from "../_shared/alert.ts";
import { admin, billingActive, handler, HttpError, json } from "../_shared/util.ts";
import { clientIp, rateLimit } from "../_shared/limit.ts";
import { syncCustomerContactQuietly } from "../_shared/quoSyncRun.ts";

const clip = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

handler(async (req) => {
  if (req.method !== "POST") throw new HttpError(405, "POST only");
  await rateLimit("book-create", clientIp(req), 20, 3600);
  const b = await req.json().catch(() => null);
  if (!b || typeof b !== "object") throw new HttpError(400, "Invalid request");
  if (clip(b.hp, 50)) return json({ ok: true });

  const key = clip(b.k, 64);
  const name = clip(b.name, 120);
  const phone = clip(b.phone, 40);
  const email = clip(b.email, 160);
  const address = clip(b.address, 200);
  const notes = clip(b.notes, 2000);
  const typeId = clip(b.job_type_id, 40);
  const startIso = clip(b.start, 40);
  if (!key) throw new HttpError(400, "Missing booking key");
  if (!name) throw new HttpError(400, "Please enter your name");
  if (!phone && !email) throw new HttpError(400, "Please enter a phone number or email");
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, "Please enter a valid email address");
  if (!typeId) throw new HttpError(400, "Please pick a service");
  const startMs = Date.parse(startIso);
  if (!Number.isFinite(startMs)) throw new HttpError(400, "Please pick a time");

  const db = admin();
  const { data: biz } = await db.from("business").select("owner_id,name,hours,online_booking").eq("lead_key", key).maybeSingle();
  if (!biz || !(await billingActive(biz.owner_id))) throw new HttpError(404, "This booking page is not active");
  const booking = (biz.online_booking ?? {}) as { enabled?: boolean; hours?: unknown };
  if (!booking.enabled) throw new HttpError(404, "Online booking is not turned on.");
  if (!(await featureOn(biz.owner_id, "booking"))) throw new HttpError(403, "Online booking is on the Essentials plan.");

  const hoursRaw = (booking.hours as never) || biz.hours;
  const hours = normHours(hoursRaw);
  const { slots } = await availableSlots(db, biz.owner_id, hoursRaw);
  const start = new Date(startMs).toISOString();
  if (!slots.includes(start)) throw new HttpError(409, "Sorry, that time was just taken. Please pick another.");
  const end = new Date(startMs + hours.job_minutes * 60000).toISOString();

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
  });
  if (error) {
    const msg = `${error.message ?? ""} ${error.details ?? ""}`;
    if (/just taken|pick a time|already passed|pick a service|not turned on|Essentials/i.test(msg)) {
      throw new HttpError(409, error.message);
    }
    if (/book_public_job|schema cache|does not exist/i.test(msg)) throw new HttpError(503, "Online booking needs the latest database update.");
    console.error(error);
    throw new HttpError(500, "Server error");
  }

  const { data: job } = await db.from("jobs").select("id,title,assigned_to,start_at,customer_id").eq("id", jobId).maybeSingle();
  const when = new Intl.DateTimeFormat("en-US", { timeZone: hours.tz, weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(start));
  await notifyAccount(db, biz.owner_id, {
    title: `Booked: ${job?.title ?? "Visit"} for ${name}`,
    body: `${name} booked ${when}${job?.assigned_to ? ` with ${job.assigned_to}` : ""}.`,
    link: job?.id ? `/jobs/${job.id}` : "/jobs",
  });
  if (job?.id) await syncJobToGoogle(biz.owner_id, job.id);
  // Booking already succeeded. A Quo miss is logged and queued, not returned to the customer.
  if (typeof job?.customer_id === "string" && job.customer_id) {
    try { await syncCustomerContactQuietly(biz.owner_id, job.customer_id); } catch (e) { console.error("quo contact booking", e); }
  }
  return json({ ok: true, scheduled_for: start, assigned_to: job?.assigned_to ?? "", job_id: job?.id ?? jobId });
});
