// Public: the customer accepts or declines a quote, then picks a time from the open slots. Deploy with --no-verify-jwt.
// Accept -> quote approved. Schedule -> a job is put on the calendar and the customer gets a confirmation text with a reschedule link.
// When the quote offers specific times, picking one approves and books that window. No offered times keeps the open calendar.
import { admin, appUrl, billingActive, handler, HttpError, json } from "../_shared/util.ts";
import { allowedAppUrl, API_BASE } from "../_shared/safeUrl.ts";
import { featureOn } from "../_shared/plan.ts";
import { futureOfferedSlots, matchingSlot, readOfferedSlots } from "../_shared/offerSlots.ts";
import { assignableTech, availableSlots, normHours } from "../_shared/schedule.ts";
import { syncJobToGoogle } from "../_shared/gcal.ts";
import { sendEmail, sendSms } from "../_shared/notify.ts";
import { notifyAccount } from "../_shared/alert.ts";
import { emailHtml } from "../_shared/emailTemplate.ts";
import { getStyle } from "../_shared/templates.ts";
import { clientIp, rateLimit } from "../_shared/limit.ts";

const KNOWN = [
  "Sorry, that time was just taken. Please pick another.",
  "That time has already passed.",
  "Please pick one of the offered times.",
  "This visit was just booked. Please refresh.",
  "This quote is not ready yet",
  "Online booking is on the Essentials plan.",
  "This quote link is not valid",
];

function claimError(error: { message?: string; details?: string; hint?: string }): HttpError {
  const msg = `${error.message ?? ""} ${error.details ?? ""} ${error.hint ?? ""}`;
  const hit = KNOWN.find((m) => msg.includes(m));
  if (hit) return new HttpError(hit.includes("Essentials") ? 403 : hit.includes("not valid") ? 404 : 409, hit);
  if (/claim_offered_slot|schema cache|does not exist/i.test(msg)) return new HttpError(503, "Offered times need the latest database update.");
  console.error(error);
  return new HttpError(500, "Server error");
}

handler(async (req) => {
  if (req.method !== "POST") throw new HttpError(405, "POST only");
  await rateLimit("quote-respond", clientIp(req), 30, 60 * 60);
  const b = await req.json().catch(() => null);
  const t = typeof b?.t === "string" ? b.t : "";
  const action = b?.action;
  if (t.length < 16 || !["accept", "decline", "schedule", "request_times"].includes(action)) throw new HttpError(400, "Invalid request");

  const db = admin();
  const { data: est } = await db.from("estimates").select("*").eq("public_token", t).maybeSingle();
  if (!est) throw new HttpError(404, "This quote link is not valid");
  if (est.valid_until && new Date(est.valid_until).getTime() < Date.now()) throw new HttpError(409, "This quote has expired.");
  const { data: lead } = await db.from("leads").select("*").eq("estimate_id", est.id).eq("owner_id", est.owner_id).maybeSingle();
  const back = typeof b.return_to === "string" && allowedAppUrl(b.return_to, appUrl()) ? b.return_to.split("?")[0] : "";
  const quoteLink = back ? `${back}?t=${encodeURIComponent(t)}&api=${encodeURIComponent(API_BASE)}` : "";

  if (action === "decline") {
    if (est.status === "approved" || est.status === "declined") return json({ ok: true, status: est.status });
    if (est.status !== "sent") throw new HttpError(409, "This quote is not ready yet");
    const reason = typeof b.reason === "string" ? b.reason.slice(0, 200) : "";
    await db.from("estimates").update({ status: "declined" }).eq("id", est.id);
    if (lead) await db.from("leads").update({ stage: "declined", notes: `${lead.notes ? lead.notes + "\n" : ""}Declined by customer${reason ? `: ${reason}` : ""}` }).eq("id", lead.id);
    return json({ ok: true, status: "declined" });
  }

  if (action === "accept") {
    if (est.status === "approved") return json({ ok: true, status: "approved" });
    if (est.status !== "sent") throw new HttpError(409, "This quote is not ready yet");
    // The tech already chose the price. Accept that quote. Ignore any option id a customer sends.
    await db.from("estimates").update({ status: "approved" }).eq("id", est.id);
    // The lead stays in the pipeline until a time is actually booked; then it becomes a work order.
    await db.from("estimates").update({ accepted_at: new Date().toISOString(), schedule_nudges: 0, quote_link: quoteLink || null }).eq("id", est.id); // needs SQL 0025
    const { data: c2 } = await db.from("customers").select("name,phone,email,address").eq("id", est.customer_id).maybeSingle();
    // Every accepted quote shows up in Leads until a time is booked, even if it was never built from a lead.
    if (lead) { if (lead.stage !== "work_order" && lead.stage !== "completed") await db.from("leads").update({ stage: "quote_sent" }).eq("id", lead.id); }
    else await db.from("leads").insert({ owner_id: est.owner_id, name: c2?.name ?? "Customer", phone: c2?.phone ?? "", email: c2?.email ?? "", address: c2?.address ?? "", service: est.title, notes: "", source: "Quote", stage: "quote_sent", value_cents: 0, customer_id: est.customer_id, estimate_id: est.id });
    await notifyAccount(db, est.owner_id, { title: `Quote accepted: ${est.title}`, body: `${c2?.name ?? "A customer"} accepted the quote. They have not picked a time yet; we will remind them.`, link: `/estimates/${est.id}` });
    return json({ ok: true, status: "approved" });
  }

  if (action === "request_times") {
    const offered = readOfferedSlots(est.offered_slots);
    if (!offered.length) throw new HttpError(409, "This quote does not have offered times.");
    if (!(await featureOn(est.owner_id, "booking"))) throw new HttpError(403, "Online booking is on the Essentials plan.");
    const note = typeof b.note === "string" ? b.note.trim().slice(0, 500) : "";
    const { data: c2 } = await db.from("customers").select("name,phone,email,address").eq("id", est.customer_id).maybeSingle();
    const who = c2?.name ?? "A customer";
    const asked = note ? `${who} asked for a different time: ${note}` : `${who} asked for a different time. They did not pick one of the offered times.`;
    if (est.status === "sent") {
      await db.from("estimates").update({ status: "approved", accepted_at: new Date().toISOString(), schedule_nudges: 0, quote_link: quoteLink || est.quote_link || null, schedule_note: note }).eq("id", est.id);
      if (lead) {
        if (lead.stage !== "work_order" && lead.stage !== "completed") await db.from("leads").update({ stage: "quote_sent", notes: `${lead.notes ? lead.notes + "\n" : ""}Asked for other times${note ? `: ${note}` : ""}` }).eq("id", lead.id);
      } else {
        await db.from("leads").insert({ owner_id: est.owner_id, name: c2?.name ?? "Customer", phone: c2?.phone ?? "", email: c2?.email ?? "", address: c2?.address ?? "", service: est.title, notes: `Asked for other times${note ? `: ${note}` : ""}`, source: "Quote", stage: "quote_sent", value_cents: 0, customer_id: est.customer_id, estimate_id: est.id });
      }
      await notifyAccount(db, est.owner_id, { title: `Quote accepted: ${est.title}`, body: `${asked} They have not picked a time yet.`, link: `/estimates/${est.id}` });
      return json({ ok: true, status: "approved" });
    }
    if (est.status !== "approved" || est.job_id) throw new HttpError(409, "This quote is not ready yet");
    await db.from("estimates").update({ schedule_note: note, quote_link: quoteLink || est.quote_link || null }).eq("id", est.id);
    if (lead) await db.from("leads").update({ notes: `${lead.notes ? lead.notes + "\n" : ""}Asked for other times${note ? `: ${note}` : ""}` }).eq("id", lead.id);
    await notifyAccount(db, est.owner_id, { title: `Time request: ${est.title}`, body: asked, link: `/estimates/${est.id}` });
    return json({ ok: true, status: "approved" });
  }

  // schedule (or reschedule). Accepting the quote is on every plan; picking a time is Essentials.
  if (!(await billingActive(est.owner_id))) throw new HttpError(402, "Plan not active");
  if (!(await featureOn(est.owner_id, "booking"))) throw new HttpError(403, "Online booking is on the Essentials plan.");
  const startMs = new Date(String(b.start)).getTime();
  if (Number.isNaN(startMs)) throw new HttpError(400, "Please choose a time");
  const [{ data: biz }, { data: cust }, { data: oldJob }] = await Promise.all([
    db.from("business").select("name,phone,email,hours,email_templates").eq("owner_id", est.owner_id).maybeSingle(),
    db.from("customers").select("name,phone,email,address").eq("id", est.customer_id).maybeSingle(),
    est.job_id ? db.from("jobs").select("id,status,start_at").eq("id", est.job_id).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  if (oldJob && oldJob.status !== "scheduled") throw new HttpError(409, "This visit can no longer be changed online. Please call us.");
  const hours = normHours(biz?.hours);
  const offered = readOfferedSlots(est.offered_slots);
  const endMs = new Date(String(b.end ?? "")).getTime();

  let jobId = oldJob?.id as string | undefined;
  let start = new Date(startMs);
  const end = new Date(startMs + (est.duration_min > 0 ? est.duration_min : hours.job_minutes) * 60000);

  // A first booking on a quote that offered times has to be one of those windows.
  if (offered.length && !oldJob) {
    if (est.status !== "sent" && est.status !== "approved") throw new HttpError(409, "This quote is not ready yet");
    const match = matchingSlot(offered, startMs, endMs);
    if (!match) throw new HttpError(409, "Please pick one of the offered times.");
    if (!futureOfferedSlots([match]).length) throw new HttpError(409, "That time has already passed.");
    const { data: claimed, error: claimErr } = await db.rpc("claim_offered_slot", {
      p_estimate_id: est.id,
      p_start: match.start,
      p_end: match.end,
      p_address: cust?.address ?? "",
      p_description: "Booked online by the customer after accepting the quote.",
    });
    if (claimErr) throw claimError(claimErr);
    jobId = String(claimed || "");
    if (!jobId) throw new HttpError(409, "This visit was just booked. Please refresh.");
    await syncJobToGoogle(est.owner_id, jobId);
    start = new Date(match.start);
    if (quoteLink) await db.from("estimates").update({ quote_link: quoteLink }).eq("id", est.id);
    if (lead) { if (lead.stage !== "completed") await db.from("leads").update({ stage: "work_order", job_id: jobId }).eq("id", lead.id); }
    else await db.from("leads").insert({ owner_id: est.owner_id, name: cust?.name ?? "Customer", phone: cust?.phone ?? "", email: cust?.email ?? "", address: cust?.address ?? "", service: est.title, notes: "", source: "Quote", stage: "work_order", value_cents: 0, customer_id: est.customer_id, estimate_id: est.id, job_id: jobId });
  } else {
    if (est.status !== "approved") throw new HttpError(409, "Please accept the quote first");
    if (oldJob && new Date(oldJob.start_at).getTime() - Date.now() < hours.notice_hours * 3600_000) throw new HttpError(409, `Visits can be changed online up to ${hours.notice_hours} hours ahead. Please call us.`);
    const { slots } = await availableSlots(db, est.owner_id, biz?.hours, oldJob?.id, est.duration_min);
    if (!slots.includes(new Date(startMs).toISOString())) throw new HttpError(409, "Sorry, that time was just taken. Please pick another.");
    const tech = await assignableTech(db, est.owner_id, start.toISOString(), end.toISOString(), jobId);
    if (!tech) throw new HttpError(409, "Sorry, that time was just taken. Please pick another.");
    if (jobId) {
      const { error } = await db.from("jobs").update({ start_at: start.toISOString(), end_at: end.toISOString(), assigned_to: tech, customer_reminded_at: null, team_reminded_at: null }).eq("id", jobId);
      if (error) throw error;
      await syncJobToGoogle(est.owner_id, jobId);
    } else {
      const { data: job, error } = await db.from("jobs").insert({
        owner_id: est.owner_id, customer_id: est.customer_id, title: est.title, address: cust?.address ?? "",
        description: "Booked online by the customer after accepting the quote.", status: "scheduled", start_at: start.toISOString(), end_at: end.toISOString(), assigned_to: tech,
      }).select("id").single();
      if (error) throw error;
      const { data: claimed, error: claimErr } = await db.from("estimates").update({ job_id: job.id }).eq("id", est.id).is("job_id", null).select("job_id").maybeSingle();
      if (claimErr) throw claimErr;
      if (!claimed) {
        await db.from("jobs").delete().eq("id", job.id);
        const { data: winner } = await db.from("estimates").select("job_id").eq("id", est.id).maybeSingle();
        jobId = winner?.job_id as string | undefined;
        if (!jobId) throw new HttpError(409, "This visit was just booked. Please refresh.");
      } else {
        jobId = job.id as string;
        if (lead) await db.from("leads").update({ stage: "work_order", job_id: jobId }).eq("id", lead.id);
      }
      if (jobId) await syncJobToGoogle(est.owner_id, jobId);
    }
  }

  // Confirmation text (and email) with a link to change the time. Same notice the open calendar sends.
  const link = quoteLink;
  const when = new Intl.DateTimeFormat("en-US", { timeZone: hours.tz, weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit" }).format(start);
  const first = (cust?.name ?? "").split(" ")[0] || "there";
  const msg = `Hi ${first}, your ${est.title} with ${biz?.name ?? "us"} is scheduled for ${when}.${link ? ` Need to change it? Reschedule here: ${link}` : ""}`;
  const texted = cust?.phone ? await sendSms({ to: cust.phone, body: msg, ownerId: est.owner_id, route: "auto" }) : { sent: false, reason: "No phone number" };
  if (cust?.email) await sendEmail({ to: cust.email, replyTo: biz?.email || undefined, fromName: biz?.name, subject: `Your visit is scheduled: ${when}`, text: msg,
    html: emailHtml({ brand: biz?.name || "Your contractor", style: getStyle(biz?.email_templates), heading: oldJob ? "Your visit was rescheduled" : "You're on the schedule", paragraphs: [`Hi ${first}, your ${est.title} is booked.`],
      rows: [{ label: "When", value: when }, ...(cust?.address ? [{ label: "Where", value: cust.address }] : []), ...(biz?.phone ? [{ label: "Questions?", value: biz.phone }] : [])],
      button: link ? { label: "Change my time", url: link } : undefined, fine: "You will get a reminder before your visit." }) });
  await notifyAccount(db, est.owner_id, { title: `${oldJob ? "Rescheduled" : "Booked"}: ${est.title} for ${cust?.name ?? "customer"}`, body: `${cust?.name ?? "A customer"} ${oldJob ? "moved their visit to" : "booked"} ${when}.`, link: `/jobs/${jobId}` });
  return json({ ok: true, status: "approved", scheduled_for: start.toISOString(), texted: texted.sent });
});
