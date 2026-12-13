import { billingPhase, type BillingPhase } from "./billingPhase";

export type { BillingPhase };

/** loading: the read has not finished. error: it failed. ready: the row was read, and null means it is absent. */
export type BillingLoadState = "loading" | "error" | "ready";

export interface BillingSnapshot<T> {
  confirmed: boolean;
  failed: boolean;
  sub: T | null;
}

export interface BillingView {
  locked: boolean;
  phase: BillingPhase;
  /** Layout copy that starts with "Payment failed". */
  paymentFailed: boolean;
  /** Layout reviewer window. */
  reviewer: boolean;
  /** Billing page notice that the last charge failed. */
  pastDueNotice: boolean;
  /** Billing page may say there is no plan. False while the read is unfinished or failed. */
  showNoPlanYet: boolean;
}

/**
 * What a subscriptions select actually proved.
 * PostgREST errors do not throw. An empty body with no error is also what an
 * anonymous read returns after a local sign-out, because row level security
 * hides the row. That is not proof the plan is gone.
 */
export function subscriptionFromQuery<T>(
  result: { data: T | null; error: unknown },
  sessionUserId: string | null | undefined,
): { load: "error" } | { load: "ready"; sub: T | null } {
  return subscriptionFromReads([result], sessionUserId);
}

/**
 * One row is enough. An empty body is "no plan" only after two empty reads
 * while the session is still here. A single empty body is what row level
 * security returns for an anonymous request during token refresh or a local
 * sign-out, and that must not lock the app.
 */
export function subscriptionFromReads<T>(
  reads: readonly { data: T | null; error: unknown }[],
  sessionUserId: string | null | undefined,
): { load: "error" } | { load: "ready"; sub: T | null } {
  if (!sessionUserId) return { load: "error" };
  for (const read of reads) {
    if (!read.error && read.data != null) return { load: "ready", sub: read.data };
  }
  const empties = reads.filter((read) => !read.error && read.data == null).length;
  if (empties >= 2 && empties === reads.length) return { load: "ready", sub: null };
  return { load: "error" };
}

/**
 * A failed read never replaces a plan we already confirmed.
 * The first failure stays unconfirmed so the app can retry instead of locking.
 */
export function nextBillingSnapshot<T>(
  prev: BillingSnapshot<T>,
  read: { load: "error" } | { load: "ready"; sub: T | null },
): BillingSnapshot<T> {
  if (read.load === "error") {
    if (prev.confirmed) return { confirmed: true, failed: false, sub: prev.sub };
    return { confirmed: false, failed: true, sub: null };
  }
  return { confirmed: true, failed: false, sub: read.sub };
}

export function loadOf<T>(snap: BillingSnapshot<T>): BillingLoadState {
  if (snap.confirmed) return "ready";
  if (snap.failed) return "error";
  return "loading";
}

/**
 * Lock only after a settled read of a lapsed or closed plan.
 * A pending read and a failed read are not unpaid, so they do not lock
 * and they do not show plan or failed-payment copy.
 */
export function billingView(
  input: {
    live: boolean;
    load: BillingLoadState;
    sub: { status?: string | null; comped?: boolean | null; past_due_since?: string | null; plan?: string | null } | null;
  },
  now = Date.now(),
): BillingView {
  if (!input.live || input.load !== "ready") {
    return { locked: false, phase: "ok", paymentFailed: false, reviewer: false, pastDueNotice: false, showNoPlanYet: false };
  }
  const phase = billingPhase(input.sub, now);
  const status = input.sub?.status ?? "none";
  const pastDue = status === "past_due";
  return {
    locked: phase === "lapsed" || phase === "closed",
    phase,
    paymentFailed: phase === "grace" && pastDue,
    reviewer: phase === "reviewer" && pastDue,
    pastDueNotice: pastDue,
    showNoPlanYet: !input.sub?.plan,
  };
}

/** Null while the plan is unknown, so the screen cannot say "No plan yet" early. */
export function currentPlanLabel(
  load: BillingLoadState,
  sub: { plan?: string | null } | null,
  named: string | null,
): string | null {
  if (load !== "ready") return null;
  if (named) return named;
  if (sub?.plan) return sub.plan;
  return "No plan yet";
}
