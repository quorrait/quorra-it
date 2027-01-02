// Public: returns one quote by its unguessable link token so the customer can read it. Deploy with --no-verify-jwt.
import { publicBrand } from "../_shared/brandAccent.ts";
import { customerManageUrl } from "../_shared/managePlan.ts";
import { PUBLIC_SITE_URL } from "../_shared/publicUrl.ts";
import { featureOn } from "../_shared/plan.ts";
import { futureOfferedSlots, readOfferedSlots } from "../_shared/offerSlots.ts";
import { publicOfferedPlan, readOfferedPlanIds, type OfferedPlanRow } from "../_shared/offeredPlans.ts";
import { introAlreadyUsed, withoutIntroPricing } from "../_shared/membershipIntro.ts";
import { availableSlots, hideTakenSlots, normHours } from "../_shared/schedule.ts";
import { admin, appUrl, handler, HttpError, invoiceTotalCents, json, lineCents, type LineItem } from "../_shared/util.ts";
import { clientIp, rateLimit } from "../_shared/limit.ts";

handler(async (req) => {
  await rateLimit("quote-view", clientIp(req), 60, 60);
  const t = new URL(req.url).searchParams.get("t") ?? "";
  if (t.length < 16) throw new HttpError(400, "Invalid link");
  const db = admin();
  const { data: est } = await db.from("estimates").select("*").eq("public_token", t).maybeSingle();
  if (!est) throw new HttpError(404, "This quote link is not valid");
  const [{ data: biz }, { data: cust }, { data: job }] = await Promise.all([
    db.from("business").select("name,phone,email,logo,hours,lead_key,portal_slug,doc_settings,email_templates,lead_form,stripe_connected").eq("owner_id", est.owner_id).maybeSingle(),
    db.from("customers").select("name").eq("id", est.customer_id).maybeSingle(),
    est.job_id ? db.from("jobs").select("id,start_at,end_at,status").eq("id", est.job_id).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  const hoursRaw = (biz as { hours?: never } | null)?.hours;
  const wantSlots = new URL(req.url).searchParams.get("slots") === "1" && est.status === "approved";
  const sched = wantSlots ? await availableSlots(db, est.owner_id, hoursRaw, job?.id, est.duration_min) : null;
  const canOffer = (est.status === "sent" || est.status === "approved") && !job?.start_at;
  const storedOffers = canOffer ? readOfferedSlots(est.offered_slots) : [];
  const bookingOn = storedOffers.length > 0 ? await featureOn(est.owner_id, "booking") : false;
  const openOffers = bookingOn
    ? await hideTakenSlots(db, est.owner_id, hoursRaw, futureOfferedSlots(storedOffers))
    : [];
  const stored = (est.items ?? []) as LineItem[];
  // Good / Better / Best is for the office. The customer sees one price: the option
  // the tech sent, or the items already stored on an older quote. The other options are not returned.
  const chosen = typeof est.chosen_tier === "string" && Array.isArray(est.tiers)
    ? (est.tiers as { id?: string; items?: LineItem[] }[]).find((row) => row?.id === est.chosen_tier)
    : null;
  const items = chosen && Array.isArray(chosen.items) && chosen.items.length ? chosen.items : stored;
  const optionImage = chosen && typeof (chosen as { image?: unknown }).image === "string" ? String((chosen as { image?: string }).image).slice(0, 400_000) : "";
  const subtotal = items.reduce((s, li) => s + lineCents(Number(li.qty), Number(li.unit_cents)), 0);
  const brand = biz ? publicBrand(biz) : null;
  const business = brand && biz
    ? { name: brand.name, phone: biz.phone, email: biz.email, logo: brand.logo, accent: brand.accent, manage_url: customerManageUrl(PUBLIC_SITE_URL, appUrl(), biz) }
    : { name: "" };
  const offeredPlanIds = readOfferedPlanIds(est.offered_plan_ids);
  let offeredPlans: OfferedPlanRow[] = [];
  let alreadyMember = false;
  let memberPlanName = "";
  let canJoinPlan = false;
  if (offeredPlanIds.length && (await featureOn(est.owner_id, "memberships"))) {
    const [{ data: planRows, error: planErr }, { data: openMember, error: memberErr }, { data: priorMembers, error: priorErr }] = await Promise.all([
      db.from("membership_plans").select("id,name,description,perks,monthly_price_cents,yearly_price_cents,monthly_intro_price_cents,monthly_intro_months,yearly_intro_price_cents,minimum_months,early_cancel_mode,early_cancel_flat_cents,active").eq("owner_id", est.owner_id).in("id", offeredPlanIds),
      db.from("memberships").select("status,plan_id").eq("customer_id", est.customer_id).in("status", ["active", "past_due"]).maybeSingle(),
      db.from("memberships").select("plan_id,status,stripe_subscription_id").eq("customer_id", est.customer_id),
    ]);
    if (planErr || memberErr || priorErr) console.error("quote offered plans", planErr || memberErr || priorErr);
    else {
      const prior = (priorMembers ?? []) as { plan_id?: unknown; status?: unknown; stripe_subscription_id?: unknown }[];
      const byId = new Map((planRows ?? []).flatMap((row) => {
        if (row.active === false) return [];
        const plan = publicOfferedPlan(row as Record<string, unknown>);
        if (!plan) return [];
        return [[plan.id, introAlreadyUsed(prior, plan.id) ? withoutIntroPricing(plan) : plan] as const];
      }));
      offeredPlans = offeredPlanIds.flatMap((id) => {
        const plan = byId.get(id);
        return plan ? [plan] : [];
      });
      alreadyMember = Boolean(openMember);
      if (openMember?.plan_id) {
        const named = (planRows ?? []).find((row) => row.id === openMember.plan_id);
        if (named && typeof named.name === "string") memberPlanName = named.name;
        else {
          const { data: current } = await db.from("membership_plans").select("name").eq("id", openMember.plan_id).maybeSingle();
          memberPlanName = typeof current?.name === "string" ? current.name : "Membership";
        }
      }
      canJoinPlan = !alreadyMember && Boolean(biz?.stripe_connected) && offeredPlans.length > 0 && (est.status === "sent" || est.status === "approved");
    }
  }
  return json({
    tiers: null,
    number: est.number, title: est.title, status: est.status, notes: est.notes, valid_until: est.valid_until,
    items, tax_rate: est.tax_rate, subtotal_cents: subtotal, total_cents: invoiceTotalCents(items, est.tax_rate),
    customer: cust?.name ?? "", business, scheduled_for: job?.start_at ?? null, scheduled_end: job?.end_at ?? null,
    job_status: job?.status ?? null, slots: sched?.slots, job_minutes: sched?.job_minutes,
    offered_slots: openOffers, times_offered: bookingOn && storedOffers.length > 0, tz: normHours(hoursRaw).tz,
    schedule_note: typeof est.schedule_note === "string" ? est.schedule_note.slice(0, 500) : "",
    offered_plans: offeredPlans, can_join_plan: canJoinPlan, already_member: alreadyMember, member_plan_name: memberPlanName,
    option_image: optionImage || null,
    deposit_cents: Number(est.deposit_cents) > 0 ? Number(est.deposit_cents) : 0,
  });
});
