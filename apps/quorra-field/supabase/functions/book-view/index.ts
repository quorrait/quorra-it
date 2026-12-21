// Public: booking page config and open times for one business. Deploy with --no-verify-jwt.
import { publicBrand } from "../_shared/brandAccent.ts";
import { featureOn } from "../_shared/plan.ts";
import { availableSlots, normHours } from "../_shared/schedule.ts";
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
  const booking = (biz.online_booking ?? {}) as { enabled?: boolean; job_type_ids?: string[]; hours?: unknown };
  if (!booking.enabled) throw new HttpError(404, "Online booking is not turned on.");
  if (!(await featureOn(biz.owner_id, "booking"))) throw new HttpError(403, "Online booking is on the Essentials plan.");

  const { data: types } = await db.from("job_types").select("id,name,active,sort_order").eq("owner_id", biz.owner_id).eq("active", true);
  const picked = Array.isArray(booking.job_type_ids) ? booking.job_type_ids.filter(Boolean) : [];
  const services = (types ?? [])
    .filter((t) => !picked.length || picked.includes(t.id))
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || String(a.name).localeCompare(String(b.name)))
    .map((t) => ({ id: t.id, name: t.name }));

  const hoursRaw = (booking.hours as never) || biz.hours;
  const wantSlots = url.searchParams.get("slots") === "1";
  const sched = wantSlots ? await availableSlots(db, biz.owner_id, hoursRaw) : null;
  const brand = publicBrand(biz);
  return json({
    business: { name: brand.name, phone: biz.phone, email: biz.email, logo: brand.logo, accent: brand.accent },
    services,
    slots: sched?.slots ?? [],
    tz: sched?.tz ?? normHours(hoursRaw).tz,
    job_minutes: sched?.job_minutes ?? normHours(hoursRaw).job_minutes,
    hide_prices: true,
  });
});
