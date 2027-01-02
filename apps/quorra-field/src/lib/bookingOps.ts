// Client helpers for booking review, claiming, and Move / Decline messages.
import type { Job, Lead, Role } from "./types";
import { webhookUrlError, signalEmailError } from "../../supabase/functions/_shared/bookingSignalFormat";
import {
  defaultDeclineMessage,
  defaultMoveMessage,
  type BookingDelivery,
} from "../../supabase/functions/_shared/bookingDelivery";

export { webhookUrlError, signalEmailError, defaultDeclineMessage, defaultMoveMessage };
export type { BookingDelivery };

export const BOOKING_OPS_JOB_KEYS = [
  "booking_review_status",
  "booking_reviewed_by",
  "booking_reviewed_at",
  "claimed_by",
  "claimed_by_name",
  "claimed_at",
] as const;

export const BOOKING_OPS_LEAD_KEYS = ["claimed_by", "claimed_by_name", "claimed_at"] as const;

export function canReviewBookings(role: Role): boolean {
  return role === "Owner" || role === "Manager" || role === "Office";
}

export function isPendingBooking(job: Pick<Job, "booking_review_status"> | null | undefined): boolean {
  return job?.booking_review_status === "pending";
}

export function claimLabel(row: { claimed_by_name?: string | null; claimed_at?: string | null } | null | undefined, now = Date.now()): string | null {
  const name = String(row?.claimed_by_name ?? "").trim();
  if (!name) return null;
  return `Claimed by ${name} · ${relativeClaimTime(row?.claimed_at, now)}`;
}

export function relativeClaimTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "just now";
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return "just now";
  const sec = Math.max(0, Math.round((now - then) / 1000));
  if (sec < 45) return "just now";
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} min ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr} hr ago`;
  const day = Math.round(hr / 24);
  return `${day} day${day === 1 ? "" : "s"} ago`;
}

export function stripBookingOpsJob<T extends Record<string, unknown>>(row: T): T {
  const next = { ...row };
  for (const key of BOOKING_OPS_JOB_KEYS) delete next[key];
  return next;
}

export function stripBookingOpsLead<T extends Record<string, unknown>>(row: T): T {
  const next = { ...row };
  for (const key of BOOKING_OPS_LEAD_KEYS) delete next[key];
  return next;
}

export function linkedLead(leads: Lead[], jobId: string | undefined): Lead | undefined {
  if (!jobId) return undefined;
  return leads.find((lead) => lead.job_id === jobId);
}

export function firstName(name: string | null | undefined): string {
  return String(name ?? "").trim().split(/\s+/)[0] || "there";
}
