// Sends booking.created / booking.moved / booking.canceled to the business signal email and/or webhook.
// A slow or down webhook never fails the booking, move, or decline.
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { sendEmail } from "./notify.ts";
import { emailHtml } from "./emailTemplate.ts";
import {
  bookingSignalEmailText,
  buildBookingSignalPayload,
  isBlockedResolvedIp,
  isPublicHttpsWebhook,
  webhookHostname,
  type BookingSignalEvent,
  type BookingSignalPayload,
  type BookingSignalSource,
} from "./bookingSignalFormat.ts";

export type { BookingSignalEvent, BookingSignalPayload };

async function resolvePublicIps(hostname: string): Promise<string[] | null> {
  if (isBlockedResolvedIp(hostname) && (hostname.includes(":") || /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname))) return null;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname.includes(":")) {
    return isBlockedResolvedIp(hostname) ? null : [hostname];
  }
  const ips: string[] = [];
  try { ips.push(...await Deno.resolveDns(hostname, "A")); } catch { /* no A records */ }
  try { ips.push(...await Deno.resolveDns(hostname, "AAAA")); } catch { /* no AAAA records */ }
  if (!ips.length) return null;
  if (ips.some((ip) => isBlockedResolvedIp(ip))) return null;
  return ips;
}

async function postWebhook(url: string, payload: BookingSignalPayload): Promise<void> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
      redirect: "manual",
    });
    if (res.status >= 300 && res.status < 400) {
      console.error("booking signal webhook redirect blocked", webhookHostname(url) || "unknown");
    }
  } finally {
    clearTimeout(timer);
  }
}

export async function sendBookingSignal(
  db: SupabaseClient,
  ownerId: string,
  event: BookingSignalEvent,
  payload: BookingSignalPayload | BookingSignalSource,
): Promise<void> {
  try {
    const { data: biz } = await db.from("business").select("name,online_booking,hours").eq("owner_id", ownerId).maybeSingle();
    const booking = (biz?.online_booking ?? {}) as { signal_email?: unknown; webhook_url?: unknown };
    const signalEmail = String(booking.signal_email ?? "").trim();
    const webhookUrl = String(booking.webhook_url ?? "").trim();
    if (!signalEmail && !webhookUrl) return;

    const body: BookingSignalPayload = "event" in payload && payload.event
      ? payload as BookingSignalPayload
      : buildBookingSignalPayload(event, payload as BookingSignalSource);

    if (signalEmail) {
      const text = bookingSignalEmailText(body);
      try {
        await sendEmail({
          to: signalEmail,
          subject: `${event}: ${body.service || "Booking"} for ${body.customer_name || "customer"}`,
          text,
          html: emailHtml({
            brand: (biz?.name as string) || "Quorra Dispatch",
            heading: event === "booking.created" ? "New booking" : event === "booking.moved" ? "Booking moved" : "Booking canceled",
            paragraphs: [text.split("\n")[0] ?? event],
            rows: [
              { label: "Customer", value: body.customer_name },
              ...(body.customer_phone ? [{ label: "Phone", value: body.customer_phone }] : []),
              ...(body.customer_email ? [{ label: "Email", value: body.customer_email }] : []),
              ...(body.service ? [{ label: "Service", value: body.service }] : []),
              ...(body.date ? [{ label: "Date", value: body.date }] : []),
              ...(body.start_time ? [{ label: "Start", value: body.start_time }] : []),
              ...(body.arrival_window ? [{ label: "Arrival window", value: body.arrival_window }] : []),
              ...(body.address ? [{ label: "Address", value: body.address }] : []),
              { label: "Status", value: body.status },
            ],
          }),
        });
      } catch (e) {
        console.error("booking signal email", e);
      }
    }

    if (webhookUrl) {
      const host = webhookHostname(webhookUrl) || "unknown";
      if (!isPublicHttpsWebhook(webhookUrl)) {
        console.error("booking signal webhook rejected", host);
      } else {
        try {
          const ips = await resolvePublicIps(host);
          if (!ips) {
            console.error("booking signal webhook rejected", host);
          } else {
            await postWebhook(webhookUrl, body);
          }
        } catch (e) {
          console.error("booking signal webhook", host, e instanceof Error ? e.name : "error");
        }
      }
    }
  } catch (e) {
    console.error("booking signal", e instanceof Error ? e.name : "error");
  }
}

export async function bookingSignalFromJob(
  db: SupabaseClient,
  ownerId: string,
  event: BookingSignalEvent,
  jobId: string,
): Promise<void> {
  try {
    const [{ data: job }, { data: biz }] = await Promise.all([
      db.from("jobs").select("id,title,address,status,start_at,arrival_window_end,customer_id,booking_review_status").eq("id", jobId).eq("owner_id", ownerId).maybeSingle(),
      db.from("business").select("hours,online_booking").eq("owner_id", ownerId).maybeSingle(),
    ]);
    if (!job) return;
    const { data: cust } = job.customer_id
      ? await db.from("customers").select("name,phone,email").eq("id", job.customer_id).maybeSingle()
      : { data: null };
    const hours = (biz?.hours ?? {}) as { tz?: string };
    const bookingHours = ((biz?.online_booking ?? {}) as { hours?: { tz?: string } }).hours;
    const tz = bookingHours?.tz || hours.tz || "America/Los_Angeles";
    const status = event === "booking.canceled" ? "canceled" : String(job.status ?? "");
    await sendBookingSignal(db, ownerId, event, buildBookingSignalPayload(event, {
      job_id: job.id,
      customer_name: cust?.name,
      customer_phone: cust?.phone,
      customer_email: cust?.email,
      address: job.address,
      service: job.title,
      start_at: job.start_at,
      arrival_window_end: job.arrival_window_end,
      status,
      tz,
    }));
  } catch (e) {
    console.error("booking signal job", e instanceof Error ? e.name : "error");
  }
}
