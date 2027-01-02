import { supabase, hasSupabase } from "./supabase";
import { demoBookingAction, demoClaimBookingOrLead, demoMoveBooking } from "./demoStore";

async function invokeError(error: unknown): Promise<never> {
  let m = "";
  try {
    const ctx = (error as { context?: Response }).context;
    if (ctx) m = (await ctx.json()).error ?? "";
  } catch { /* ignore */ }
  throw m ? new Error(m) : error instanceof Error ? error : new Error("Could not complete that action");
}

export async function claimBookingOrLead(opts: { jobId?: string | null; leadId?: string | null; userId: string; name: string }) {
  if (!hasSupabase || !supabase) return demoClaimBookingOrLead(opts);
  const { data, error } = await supabase.rpc("claim_booking_or_lead", {
    p_job_id: opts.jobId ?? null,
    p_lead_id: opts.leadId ?? null,
  });
  if (error) throw new Error(error.message || "Could not claim this.");
  return data as { claimed: boolean; claimed_by: string | null; claimed_by_name: string | null; claimed_at: string | null };
}

export async function approveBooking(jobId: string, userId: string) {
  if (!hasSupabase || !supabase) return demoBookingAction({ jobId, action: "approve", userId });
  const { data, error } = await supabase.functions.invoke("booking-action", { body: { action: "approve", job_id: jobId } });
  if (error) await invokeError(error);
  if (data && typeof data === "object" && "error" in data) throw new Error(String((data as { error: unknown }).error));
  return data;
}

export async function declineBooking(opts: { jobId: string; userId: string; delivery: "none" | "email" | "quo"; message: string }) {
  if (!hasSupabase || !supabase) return demoBookingAction({ jobId: opts.jobId, action: "decline", userId: opts.userId });
  const { data, error } = await supabase.functions.invoke("booking-action", {
    body: { action: "decline", job_id: opts.jobId, delivery: opts.delivery, message: opts.message },
  });
  if (error) await invokeError(error);
  if (data && typeof data === "object" && "error" in data) throw new Error(String((data as { error: unknown }).error));
  return data;
}

export async function moveBooking(opts: {
  jobId: string;
  start: string;
  end: string;
  arrival_window_end?: string | null;
  delivery: "none" | "email" | "quo";
  message: string;
}) {
  if (!hasSupabase || !supabase) return demoMoveBooking(opts);
  const { data, error } = await supabase.functions.invoke("job-reschedule", {
    body: {
      job_id: opts.jobId,
      start: opts.start,
      end: opts.end,
      arrival_window_end: opts.arrival_window_end ?? null,
      delivery: opts.delivery,
      message: opts.message,
    },
  });
  if (error) await invokeError(error);
  if (data && typeof data === "object" && "error" in data) throw new Error(String((data as { error: unknown }).error));
  return data;
}
