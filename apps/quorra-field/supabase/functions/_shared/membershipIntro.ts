/** Intro pricing helpers shared by the app and membership edge functions. No Stripe calls. */

export type IntroInterval = "month" | "year";

export interface IntroPlan {
  name?: unknown;
  monthly_price_cents?: unknown;
  yearly_price_cents?: unknown;
  monthly_intro_price_cents?: unknown;
  monthly_intro_months?: unknown;
  yearly_intro_price_cents?: unknown;
}

export interface IntroCouponParams {
  amount_off: number;
  currency: "usd";
  duration: "repeating" | "once";
  duration_in_months?: number;
  name: string;
}

export interface IntroDiscount {
  active: boolean;
  introPriceCents: number | null;
  introMonths: number | null;
  discountCents: number | null;
  regularPriceCents: number | null;
  coupon: IntroCouponParams | null;
}

function asCents(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : null;
}

export function clampIntroMonths(value: unknown): number {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n <= 0) return 12;
  return Math.min(24, Math.max(1, n));
}

function couponName(planName: unknown): string {
  const base = String(planName ?? "Membership").trim() || "Membership";
  return `${base} intro`.slice(0, 40);
}

/** Stripe coupon that brings the regular price down to the intro price. Inactive when intro is missing or not cheaper. */
export function introDiscount(plan: IntroPlan, interval: IntroInterval): IntroDiscount {
  const empty: IntroDiscount = {
    active: false,
    introPriceCents: null,
    introMonths: null,
    discountCents: null,
    regularPriceCents: interval === "year" ? asCents(plan.yearly_price_cents) : asCents(plan.monthly_price_cents),
    coupon: null,
  };
  if (interval === "year") {
    const regular = asCents(plan.yearly_price_cents);
    const intro = asCents(plan.yearly_intro_price_cents);
    if (regular == null || intro == null || intro <= 0 || intro >= regular) return empty;
    const discountCents = regular - intro;
    return {
      active: true,
      introPriceCents: intro,
      introMonths: null,
      discountCents,
      regularPriceCents: regular,
      coupon: {
        amount_off: discountCents,
        currency: "usd",
        duration: "once",
        name: couponName(plan.name),
      },
    };
  }
  const regular = asCents(plan.monthly_price_cents);
  const intro = asCents(plan.monthly_intro_price_cents);
  if (regular == null || intro == null || intro <= 0 || intro >= regular) return empty;
  const months = clampIntroMonths(plan.monthly_intro_months ?? 12);
  const discountCents = regular - intro;
  return {
    active: true,
    introPriceCents: intro,
    introMonths: months,
    discountCents,
    regularPriceCents: regular,
    coupon: {
      amount_off: discountCents,
      currency: "usd",
      duration: "repeating",
      duration_in_months: months,
      name: couponName(plan.name),
    },
  };
}

export function dollars(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

/** Compact money for plan cards: $15 when the amount is whole dollars, otherwise $9.95. */
export function compactDollars(cents: number): string {
  return cents % 100 === 0 ? `$${cents / 100}` : dollars(cents);
}

export function introPriceLabel(plan: IntroPlan, interval: IntroInterval, money: (cents: number) => string = dollars): string {
  const intro = introDiscount(plan, interval);
  const regular = intro.regularPriceCents;
  if (regular == null) return "";
  if (!intro.active || intro.introPriceCents == null) {
    return interval === "year" ? `${money(regular)}/yr` : `${money(regular)}/mo`;
  }
  if (interval === "year") return `${money(intro.introPriceCents)} first year, then ${money(regular)}/yr`;
  return `${money(intro.introPriceCents)}/mo for ${intro.introMonths} mos, then ${money(regular)}/mo`;
}

export function planIntroSummary(plan: IntroPlan, money: (cents: number) => string = compactDollars): string {
  const parts: string[] = [];
  const monthly = introDiscount(plan, "month");
  const yearly = introDiscount(plan, "year");
  if (monthly.active && monthly.introPriceCents != null && monthly.regularPriceCents != null) {
    parts.push(`Monthly: ${money(monthly.introPriceCents)}/mo for ${monthly.introMonths} mos, then ${money(monthly.regularPriceCents)}/mo`);
  }
  if (yearly.active && yearly.introPriceCents != null && yearly.regularPriceCents != null) {
    parts.push(`Yearly: ${money(yearly.introPriceCents)} first year, then ${money(yearly.regularPriceCents)}/yr`);
  }
  return parts.join(" · ");
}

export interface PlanIntroDraft {
  monthly: string;
  yearly: string;
  monthlyIntro: string;
  monthlyIntroMonths: string;
  yearlyIntro: string;
}

export interface PlanIntroSaved {
  monthly_intro_price_cents: number | null;
  monthly_intro_months: number | null;
  yearly_intro_price_cents: number | null;
}

function parseMoney(raw: string): number | null {
  if (!raw.trim()) return null;
  const n = Math.round((parseFloat(raw) || 0) * 100);
  return Number.isFinite(n) ? n : null;
}

/** Clear intro fields when the matching regular price is blank. */
export function clearOrphanIntro(draft: PlanIntroDraft): PlanIntroDraft {
  const next = { ...draft };
  if (!next.monthly.trim()) {
    next.monthlyIntro = "";
    next.monthlyIntroMonths = "12";
  }
  if (!next.yearly.trim()) next.yearlyIntro = "";
  return next;
}

export function validatePlanIntro(draft: PlanIntroDraft): string | null {
  const monthly = parseMoney(draft.monthly);
  const yearly = parseMoney(draft.yearly);
  const monthlyIntro = parseMoney(draft.monthlyIntro);
  const yearlyIntro = parseMoney(draft.yearlyIntro);
  if (draft.monthlyIntro.trim()) {
    if (monthly == null) return "Add a monthly price before a monthly intro price";
    if (monthlyIntro == null || monthlyIntro <= 0) return "Monthly intro price must be more than $0";
    if (monthlyIntro >= monthly) return "Monthly intro price must be less than the monthly price";
    const months = draft.monthlyIntroMonths.trim() ? Math.floor(Number(draft.monthlyIntroMonths)) : 12;
    if (!Number.isFinite(months) || months < 1 || months > 24) return "Intro months is 1 to 24";
  }
  if (draft.yearlyIntro.trim()) {
    if (yearly == null) return "Add a yearly price before a yearly intro price";
    if (yearlyIntro == null || yearlyIntro <= 0) return "Yearly intro price must be more than $0";
    if (yearlyIntro >= yearly) return "Yearly intro price must be less than the yearly price";
  }
  return null;
}

export function serializePlanIntro(draft: PlanIntroDraft): PlanIntroSaved {
  const cleaned = clearOrphanIntro(draft);
  const monthly = parseMoney(cleaned.monthly);
  const yearly = parseMoney(cleaned.yearly);
  const monthlyIntro = parseMoney(cleaned.monthlyIntro);
  const yearlyIntro = parseMoney(cleaned.yearlyIntro);
  const months = cleaned.monthlyIntroMonths.trim() ? Math.floor(Number(cleaned.monthlyIntroMonths)) : 12;
  const monthlyOk = monthly != null && monthlyIntro != null && monthlyIntro > 0 && monthlyIntro < monthly;
  const yearlyOk = yearly != null && yearlyIntro != null && yearlyIntro > 0 && yearlyIntro < yearly;
  return {
    monthly_intro_price_cents: monthlyOk ? monthlyIntro : null,
    monthly_intro_months: monthlyOk ? clampIntroMonths(months) : null,
    yearly_intro_price_cents: yearlyOk ? yearlyIntro : null,
  };
}

function earlyCancelLeave(mode: unknown, flatCents?: number | null): string {
  if (mode === "flat" && Math.floor(Number(flatCents) || 0) > 0) {
    return `You can cancel online during the term by paying a ${dollars(Math.floor(Number(flatCents)))} early-cancellation fee.`;
  }
  if (mode === "remaining") return "You can cancel online during the term by paying the monthly price for each month left in the term.";
  return "You can cancel online after that term ends. Until then the membership continues.";
}

export function renewalTerms(
  planName: string,
  priceCents: number,
  interval: IntroInterval,
  minimumMonths?: number | null,
  early?: { mode?: unknown; flatCents?: number | null },
  intro?: { priceCents?: number | null; months?: number | null } | null,
  cancelFrom = "your customer portal",
): string {
  const price = dollars(priceCents);
  const every = interval === "year" ? "year" : "month";
  const months = interval === "month" ? Math.floor(Number(minimumMonths) || 0) : 0;
  const introCents = typeof intro?.priceCents === "number" ? intro.priceCents : null;
  const introOn = introCents != null && introCents > 0 && introCents < priceCents;
  const introPrice = introOn ? dollars(introCents) : "";
  const introMonths = interval === "month" ? clampIntroMonths(intro?.months ?? 12) : 12;
  const leave = months > 0 ? earlyCancelLeave(early?.mode, early?.flatCents) : "";
  if (introOn && interval === "month" && months > 0) {
    return `${planName} is ${introPrice} every month for the first ${introMonths} months, then renews automatically at ${price} every month. You agree to a minimum term of ${months} months. Your card is charged ${introPrice} today and again each month. ${leave} After the term it continues month to month until you cancel. If you cancel after the term, you keep member pricing until the end of the period you already paid for, and you will not be charged again.`;
  }
  if (introOn && interval === "month") {
    return `${planName} is ${introPrice} every month for the first ${introMonths} months, then renews automatically at ${price} every month until you cancel. Your card is charged ${introPrice} today and again each month during the intro period, then ${price}. You can cancel online anytime from ${cancelFrom}. If you cancel, you keep member pricing until the end of the period you already paid for, and you will not be charged again.`;
  }
  if (introOn && interval === "year") {
    return `${planName} is ${introPrice} for the first year, then renews automatically at ${price} every year until you cancel. Your card is charged ${introPrice} today and ${price} at the start of each following year. You can cancel online anytime from ${cancelFrom}. If you cancel, you keep member pricing until the end of the period you already paid for, and you will not be charged again.`;
  }
  if (months > 0) {
    return `${planName} renews automatically at ${price} every month. You agree to a minimum term of ${months} months. Your card is charged today and again each month. ${leave} After the term it continues month to month until you cancel. If you cancel after the term, you keep member pricing until the end of the period you already paid for, and you will not be charged again.`;
  }
  return `${planName} renews automatically at ${price} every ${every} until you cancel. Your card is charged today and again at the start of each ${every}. You can cancel online anytime from ${cancelFrom}. If you cancel, you keep member pricing until the end of the period you already paid for, and you will not be charged again.`;
}
