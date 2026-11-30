import { TRIAL_DAYS } from "./plans";

/** Fields the billing screens need. Loaded with the subscription row (select *). */
export interface TrialSurface {
  status?: string | null;
  comped?: boolean | null;
  trialing?: boolean | null;
  trial_used_at?: string | null;
  stripe_subscription_id?: string | null;
}

export type PlanPickerCta = "Start" | "Subscribe" | "Reactivate";

/**
 * One trial per account. A complimentary plan, a recorded trial, a Stripe subscription,
 * or any status other than "none" means the 14-day trial is no longer offered.
 */
export function trialAlreadyUsed(sub: TrialSurface | null | undefined): boolean {
  if (!sub) return false;
  if (sub.comped) return true;
  if (sub.trial_used_at) return true;
  if (sub.stripe_subscription_id) return true;
  if (sub.trialing) return true;
  return sub.status === "active" || sub.status === "past_due" || sub.status === "canceled" || sub.status === "incomplete" || sub.status === "trialing";
}

/** Complimentary, paying, past due, or still inside the current trial. These accounts do not pick a new plan from the trial cards. */
export function subscriptionIsLive(sub: TrialSurface | null | undefined): boolean {
  if (!sub) return false;
  if (sub.comped) return true;
  return sub.status === "active" || sub.status === "past_due" || sub.status === "trialing";
}

/**
 * Null hides the plan cards (already on a plan, or complimentary).
 * Start is only for an account that has never had a trial or a subscription.
 */
export function planPickerCta(sub: TrialSurface | null | undefined): PlanPickerCta | null {
  if (!sub) return "Start";
  if (sub.comped || subscriptionIsLive(sub)) return null;
  if (sub.status === "canceled") return "Reactivate";
  if (trialAlreadyUsed(sub)) return "Subscribe";
  return "Start";
}

export function planPickerHeading(cta: PlanPickerCta): string {
  if (cta === "Reactivate") return "Reactivate your plan";
  if (cta === "Subscribe") return "Choose a plan";
  return "Choose your plan";
}

/** Title of the card form. A used trial, a paid plan, or a complimentary account is never a new trial. */
export function checkoutTitle(sub: TrialSurface | null | undefined): string {
  const cta = planPickerCta(sub);
  if (cta === "Reactivate") return "Reactivate your plan";
  if (cta === "Start") return "Start your free trial";
  return "Subscribe";
}

export function lockedPlanBanner(sub: TrialSurface | null | undefined): string {
  if (sub?.comped || subscriptionIsLive(sub)) return "";
  const cta = planPickerCta(sub);
  if (cta === "Reactivate") return "Your plan is not active, so the rest of the app is locked. Reactivate a plan below to continue.";
  if (cta === "Subscribe") return "Your plan is not active, so the rest of the app is locked. Choose a plan below to continue.";
  return "Your plan is not active, so the rest of the app is locked. Start your free trial below to continue.";
}

/** Shown when Stripe has no charges yet. Only a current trial mentions the trial end. */
export function emptyChargesNote(sub: TrialSurface | null | undefined): string {
  if (sub?.trialing && !sub.comped && subscriptionIsLive(sub)) return "No charges yet. Your first one appears after your free trial ends.";
  return "No charges yet.";
}

export function planCardShowsTrial(cta: string): boolean {
  return cta === "Start";
}

export function planCardButtonLabel(input: { cta: string; planName: string; current?: string; busy?: boolean }): string {
  if (input.current && input.current.toLowerCase() === input.planName.toLowerCase()) return "Your plan";
  if (input.busy) return "One moment...";
  if (input.cta === "Start") return `Start ${TRIAL_DAYS}-day free trial`;
  return `${input.cta} ${input.planName}`;
}

/** Every billing sentence this account would see. Tests use it to prove a used trial is not offered again. */
export function billingTrialPhrases(sub: TrialSurface | null | undefined): string[] {
  const cta = planPickerCta(sub);
  const phrases = [checkoutTitle(sub), lockedPlanBanner(sub), emptyChargesNote(sub)];
  if (cta) {
    phrases.push(planPickerHeading(cta));
    phrases.push(planCardButtonLabel({ cta, planName: "Enterprise" }));
    if (planCardShowsTrial(cta)) phrases.push(`${TRIAL_DAYS}-day free trial`);
  }
  return phrases.filter(Boolean);
}
