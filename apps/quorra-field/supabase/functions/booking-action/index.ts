// Approve, decline, or otherwise review an online booking. Signed-in Owner, Manager, or Office only.
import { admin, accountOwner, assertBilling, handler, HttpError, json, requireUser } from "../_shared/util.ts";
import { sendEmail, sendSms } from "../_shared/notify.ts";
import { emailHtml } from "../_shared/emailTemplate.ts";
import { getStyle } from "../_shared/templates.ts";
import { syncJobToGoogle } from "../_shared/gcal.ts";
import { bookingSignalFromJob } from "../_shared/bookingSignal.ts";
import { defaultDeclineMessage, parseBookingDelivery, quoDeliveryError } from "../_shared/bookingDelivery.ts";
import { featureOn } from "../_shared/plan.ts";
import { quoForSending } from "../_shared/quo.ts";

const clip = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

async function actorRole(userId: string, ownerId: string): Promise<string> {
  if (userId === ownerId) return "Owner";
  const db = admin();
  const { data: mem, error } = await db.from("account_members").select("team_member_id").eq("user_id", userId).maybeSingle();
  if (error) { console.error(error); throw new HttpError(500, "Server error"); }
  if (!mem?.team_member_id) return "Owner";
  const { data: tm, error: roleErr } = await db.from("team_members").select("role").eq("id", mem.team_member_id).maybeSingle();
  if (roleErr) { console.error(roleErr); throw new HttpError(500, "Server error"); }
  return String(tm?.role ?? "");
}

async function deliverCustomer(o: {
  ownerId: string;
  delivery: "none" | "email" | "quo";
  message: string;
  customer: { name?: string | null; phone?: string | null; email?: string | null } | null;
  biz: { name?: string | null; email?: string | null; email_templates?: unknown } | null;
  subject: string;
  heading: string;
}): Promise<{ emailed: boolean; texted: boolean }> {
  if (o.delivery === "none") return { emailed: false, texted: false };
  if (!o.message.trim()) throw new HttpError(400, "Write a message, or choose Don't send.");
  if (o.delivery === "email") {
    const to = String(o.customer?.email ?? "").trim();
    if (!to) throw new HttpError(400, "This customer has no email address.");
    const sent = await sendEmail({
      to,
      replyTo: o.biz?.email || undefined,
      fromName: o.biz?.name || undefined,
      subject: o.subject,
      text: o.message,
      html: emailHtml({
        brand: o.biz?.name || "Your contractor",
        style: getStyle(o.biz?.email_templates),
        heading: o.heading,
        paragraphs: o.message.split(/\n{2,}/),
      }),
    });
    if (!sent.sent) throw new HttpError(400, sent.reason || "Could not send that email.");
    return { emailed: true, texted: false };
  }
  const allowed = await featureOn(o.ownerId, "integrations");
  const quo = allowed ? await quoForSending(o.ownerId) : { ok: false as const };
  const problem = quoDeliveryError({ connected: quo.ok, allowed });
  if (problem) throw new HttpError(400, problem);
  const phone = String(o.customer?.phone ?? "").trim();
  if (!phone) throw new HttpError(400, "This customer has no phone number.");
  const text = await sendSms({ to: phone, body: o.message, ownerId: o.ownerId, route: "quo" });
  if (!text.sent) throw new HttpError(400, text.reason || "Quo could not send that text.");
  return { emailed: false, texted: true };
}

handler(async (req) => {
  if (req.method !== "POST") throw new HttpError(405, "POST only");
  const user = await requireUser(req);
  const b = await req.json().catch(() => null);
  const action = clip(b?.action, 20);
  const jobId = clip(b?.job_id, 40);
  if (!jobId) throw new HttpError(400, "Missing booking");
  if (action !== "approve" && action !== "decline") throw new HttpError(400, "Pick approve or decline.");

  const db = admin();
  const owner = await accountOwner(user.id);
  await assertBilling(owner);
  const role = await actorRole(user.id, owner);
  if (role === "Technician" || (role !== "Owner" && role !== "Manager" && role !== "Office")) {
    throw new HttpError(403, "Only an owner, manager, or office login can review bookings.");
  }

  const { data: job } = await db.from("jobs").select("id,title,customer_id,status,start_at,booking_review_status,address").eq("id", jobId).eq("owner_id", owner).maybeSingle();
  if (!job) throw new HttpError(404, "Job not found");

  const now = new Date().toISOString();
  if (action === "approve") {
    const { error } = await db.from("jobs").update({
      booking_review_status: "approved",
      booking_reviewed_by: user.id,
      booking_reviewed_at: now,
    }).eq("id", job.id).eq("owner_id", owner);
    if (error) throw error;
    return json({ ok: true, booking_review_status: "approved" });
  }

  const delivery = parseBookingDelivery(b?.delivery) ?? "none";
  const [{ data: biz }, { data: cust }] = await Promise.all([
    db.from("business").select("name,phone,email,email_templates").eq("owner_id", owner).maybeSingle(),
    job.customer_id ? db.from("customers").select("name,phone,email").eq("id", job.customer_id).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  const first = String(cust?.name ?? "").trim().split(/\s+/)[0] || "there";
  const message = clip(b?.message, 1600) || defaultDeclineMessage({
    first,
    service: job.title || "visit",
    business: biz?.name || "us",
    phone: biz?.phone || undefined,
  });

  const { error } = await db.from("jobs").update({
    booking_review_status: "declined",
    booking_reviewed_by: user.id,
    booking_reviewed_at: now,
    status: "canceled",
  }).eq("id", job.id).eq("owner_id", owner);
  if (error) throw error;

  await db.from("leads").update({ stage: "declined" }).eq("job_id", job.id).eq("owner_id", owner);
  try { await syncJobToGoogle(owner, job.id, "delete"); } catch (e) { console.error("gcal decline", e); }
  await bookingSignalFromJob(db, owner, "booking.canceled", job.id);

  let emailed = false, texted = false;
  if (delivery !== "none") {
    const sent = await deliverCustomer({
      ownerId: owner,
      delivery,
      message,
      customer: cust,
      biz,
      subject: `Your visit was declined: ${job.title || "Booking"}`,
      heading: "Your visit was declined",
    });
    emailed = sent.emailed;
    texted = sent.texted;
  }

  return json({ ok: true, booking_review_status: "declined", status: "canceled", emailed, texted });
});
