// Moves a job. Signed-in team only (leave Verify JWT ON). Optional customer notice by email or Quo.
import { admin, accountOwner, assertBilling, handler, HttpError, json, requireUser } from "../_shared/util.ts";
import { featureOn } from "../_shared/plan.ts";
import { sendEmail, sendSms } from "../_shared/notify.ts";
import { notifyAccount } from "../_shared/alert.ts";
import { assignableTech, normHours } from "../_shared/schedule.ts";
import { syncJobToGoogle } from "../_shared/gcal.ts";
import { emailHtml } from "../_shared/emailTemplate.ts";
import { getStyle } from "../_shared/templates.ts";
import { assertTechnicianJob } from "../_shared/jobAccess.ts";
import { bookingSignalFromJob } from "../_shared/bookingSignal.ts";
import { defaultMoveMessage, quoDeliveryError, resolveBookingDelivery } from "../_shared/bookingDelivery.ts";
import { deliveryPrecheck } from "../_shared/bookingReviewGuards.ts";
import { quoForSending } from "../_shared/quo.ts";

handler(async (req) => {
  if (req.method !== "POST") throw new HttpError(405, "POST only");
  const user = await requireUser(req);
  const b = await req.json().catch(() => null);
  const start = new Date(String(b?.start)), end = new Date(String(b?.end));
  if (!b?.job_id || isNaN(start.getTime()) || isNaN(end.getTime()) || end <= start) throw new HttpError(400, "Pick a valid start and end time");
  const db = admin();
  const owner = await accountOwner(user.id);
  await assertBilling(owner);
  const { data: job } = await db.from("jobs").select("id,title,customer_id,start_at,end_at,assigned_to,arrival_window_end,status").eq("id", b.job_id).eq("owner_id", owner).maybeSingle();
  if (!job) throw new HttpError(404, "Job not found");
  await assertTechnicianJob(user, owner, job);

  const delivery = resolveBookingDelivery(b);
  const { data: custPreview } = job.customer_id
    ? await db.from("customers").select("name,phone,email").eq("id", job.customer_id).maybeSingle()
    : { data: null };
  if (delivery === "email" || delivery === "quo") {
    let quoAllowed = false;
    let quoConnected = false;
    if (delivery === "quo") {
      quoAllowed = await featureOn(owner, "integrations");
      const quo = quoAllowed ? await quoForSending(owner) : { ok: false as const };
      quoConnected = quo.ok;
    }
    const problem = deliveryPrecheck({
      delivery,
      email: custPreview?.email,
      phone: custPreview?.phone,
      quoAllowed,
      quoConnected,
    });
    if (problem) throw new HttpError(400, problem);
  }

  const windowRaw = b?.arrival_window_end;
  let arrivalWindowEnd: string | null | undefined = undefined;
  if (windowRaw === null || windowRaw === "") arrivalWindowEnd = null;
  else if (typeof windowRaw === "string" && windowRaw.trim()) {
    const windowEnd = new Date(windowRaw);
    if (isNaN(windowEnd.getTime()) || windowEnd <= start) throw new HttpError(400, "Pick a valid arrival window");
    arrivalWindowEnd = windowEnd.toISOString();
  }

  const free = await assignableTech(db, owner, start.toISOString(), end.toISOString(), job.id);
  if (!free) throw new HttpError(409, "That time is no longer open. Pick another.");
  if (job.assigned_to) {
    const { data: busy } = await db.from("jobs").select("id,assigned_to,start_at,end_at,status")
      .eq("owner_id", owner).in("status", ["scheduled", "in_progress"]).neq("id", job.id);
    const startMs = start.getTime(), endMs = end.getTime();
    const clash = (busy ?? []).some((row) => {
      if (String(row.assigned_to ?? "").trim() !== String(job.assigned_to ?? "").trim()) return false;
      if (!row.start_at) return false;
      const a = new Date(row.start_at).getTime();
      const z = new Date(row.end_at || row.start_at).getTime();
      return a < endMs && z > startMs;
    });
    if (clash) throw new HttpError(409, "That time overlaps another job for this person. Pick another.");
  }

  const patch: Record<string, unknown> = {
    start_at: start.toISOString(),
    end_at: end.toISOString(),
    reminder_sent_at: null,
    customer_reminded_at: null,
    team_reminded_at: null,
  };
  if (arrivalWindowEnd !== undefined) patch.arrival_window_end = arrivalWindowEnd;

  const { error } = await db.from("jobs").update(patch).eq("id", job.id);
  if (error) throw error;
  await syncJobToGoogle(owner, job.id);
  const [{ data: biz }, { data: me }] = await Promise.all([
    db.from("business").select("name,phone,email,hours,email_templates").eq("owner_id", owner).maybeSingle(),
    db.from("team_members").select("name").eq("owner_id", owner).eq("email", user.email ?? "").maybeSingle(),
  ]);
  const cust = custPreview;
  const tz = normHours(biz?.hours).tz;
  const f = (d: Date) => new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" }).format(d);
  const who = me?.name || user.email || "Someone";
  const first = (cust?.name ?? "").split(" ")[0] || "there";
  const edited = typeof b?.message === "string" ? b.message.trim().slice(0, 1600) : "";
  const msg = edited || defaultMoveMessage({ first, service: job.title, business: biz?.name ?? "us", when: f(start), phone: biz?.phone || undefined });
  let texted = false;
  let emailed = false;
  const canText = await featureOn(owner, "reschedule_texts");

  if (delivery === "legacy" && canText) {
    if (cust?.phone) texted = (await sendSms({ to: cust.phone, body: msg, ownerId: owner, route: "auto" })).sent;
    if (cust?.email) {
      await sendEmail({ to: cust.email, replyTo: biz?.email || undefined, fromName: biz?.name, subject: `Your visit was rescheduled: ${f(start)}`, text: msg,
        html: emailHtml({ brand: biz?.name || "Your contractor", style: getStyle(biz?.email_templates), heading: "Your visit was rescheduled", paragraphs: [`Hi ${first}, your ${job.title} has been moved.`], rows: [{ label: "New time", value: f(start) }, ...(biz?.phone ? [{ label: "Questions?", value: biz.phone }] : [])] }) });
      emailed = true;
    }
  } else if (delivery === "email") {
    if (!cust?.email) throw new HttpError(400, "This customer has no email address.");
    const sent = await sendEmail({ to: cust.email, replyTo: biz?.email || undefined, fromName: biz?.name, subject: `Your visit was moved: ${f(start)}`, text: msg,
      html: emailHtml({ brand: biz?.name || "Your contractor", style: getStyle(biz?.email_templates), heading: "Your visit was moved", paragraphs: msg.split(/\n{2,}/), rows: [{ label: "New time", value: f(start) }] }) });
    if (!sent.sent) throw new HttpError(400, sent.reason || "Could not send that email.");
    emailed = true;
  } else if (delivery === "quo") {
    const allowed = await featureOn(owner, "integrations");
    const quo = allowed ? await quoForSending(owner) : { ok: false as const };
    const problem = quoDeliveryError({ connected: quo.ok, allowed });
    if (problem) throw new HttpError(400, problem);
    if (!cust?.phone) throw new HttpError(400, "This customer has no phone number.");
    const sent = await sendSms({ to: cust.phone, body: msg, ownerId: owner, route: "quo" });
    if (!sent.sent) throw new HttpError(400, sent.reason || "Quo could not send that text.");
    texted = true;
  }

  await notifyAccount(db, owner, { title: `Rescheduled: ${job.title}`, body: `${who} moved ${cust?.name ?? "a customer"}'s job from ${f(new Date(job.start_at))} to ${f(start)}.`, link: `/jobs/${job.id}` });
  await bookingSignalFromJob(db, owner, "booking.moved", job.id);
  return json({ ok: true, texted, emailed });
});
