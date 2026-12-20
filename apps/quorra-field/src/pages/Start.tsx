import { errMsg } from "../lib/errors";
import { useState, type FormEvent } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "../lib/app";
import { hasSupabase, supabase } from "../lib/supabase";
import { PLANS, ANNUAL_DISCOUNT, annualCents } from "../lib/plans";
import { TRIAL_DAYS } from "../lib/plans";
import { money } from "../lib/money";
import { dealOfferLabel, lookupDeal } from "../../supabase/functions/_shared/deals";
import { Field, PasswordInput } from "../components/ui";
import EmbeddedStripe from "../components/EmbeddedStripe";
import { isIOSNative } from "../lib/platform";
import { PUBLIC_PRIVACY_URL, PUBLIC_SITE_URL, PUBLIC_TERMS_URL } from "../lib/publicUrl";
import { MIN_PASSWORD, passwordError } from "../lib/safeUrl";
import { AgreeLine } from "../components/LegalNotice";
import { CONFIRM_SIGN_IN_PATH, rememberAwaitingConfirm } from "../lib/confirmEmail";

/** Buy service: create the account, then go straight to Stripe to pay for the plan. */
export default function Start() {
  const auth = useAuth();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const deal = lookupDeal(params.get("deal"));
  const interval = params.get("interval") === "year" ? "year" : "month";
  const plan = deal ? (PLANS.find((p) => p.id === deal.plan) ?? PLANS[1]) : (PLANS.find((p) => p.id === params.get("plan")) ?? PLANS[1]);
  const trialDays = deal?.trialDays ?? TRIAL_DAYS;
  const chargeCents = deal ? deal.amountCents[interval] : (interval === "year" ? annualCents(plan) : plan.price_cents);
  const [yourName, setYourName] = useState("");
  const [biz, setBiz] = useState("");
  const [card, setCard] = useState<{ client_secret: string; publishable_key: string; session_id: string } | null>(null);
  const [finishing, setFinishing] = useState(false);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [awaiting, setAwaiting] = useState<{ email: string; sent: boolean; trialDays: number } | null>(null);
  const [agreed, setAgreed] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setErr(null);
    if (hasSupabase && !yourName.trim()) return setErr("Enter your name.");
    if (hasSupabase && !biz.trim()) return setErr("Enter your business name.");
    if (!agreed) return setErr("Please agree to the Terms of Service and Privacy Policy.");
    if (password !== confirm) return setErr("The passwords do not match.");
    const pw = passwordError(password);
    if (hasSupabase && pw) return setErr(pw);
    setBusy(true);
    try {
      if (!hasSupabase || !supabase) { await auth.signUp(email, password, biz.trim()); return; }
      // The account is only created after the card is verified, so unpaid signups never exist.
      const { data, error } = await supabase.functions.invoke("signup-checkout", { body: { email, name: yourName.trim(), business: biz.trim(), plan: plan.id, interval, terms_accepted: true, ...(deal ? { deal: deal.code } : {}) } });
      if (error) { let m = error.message; try { const ctx = (error as { context?: Response }).context; if (ctx) m = (await ctx.json()).error ?? m; } catch { /* ignore */ } throw new Error(m); }
      setCard(data as { client_secret: string; publishable_key: string; session_id: string });
    } catch (e2) {
      setErr(errMsg(e2, "Something went wrong. Please try again."));
    } finally {
      setBusy(false);
    }
  }

  async function cardDone() {
    if (!card || !supabase) return;
    setFinishing(true);
    setErr(null);
    try {
      const { data, error } = await supabase.functions.invoke("signup-complete", { body: { session_id: card.session_id, email, password } });
      if (error) { let m = error.message; try { const ctx = (error as { context?: Response }).context; if (ctx) m = (await ctx.json()).error ?? m; } catch { /* ignore */ } throw new Error(m); }
      const done = data as { email_sent?: boolean; trial_days?: number } | null;
      setAwaiting({ email, sent: done?.email_sent !== false, trialDays: typeof done?.trial_days === "number" ? done.trial_days : trialDays });
      setCard(null);
      setFinishing(false);
    } catch (e2) {
      setErr(errMsg(e2, "Your card was saved but the account could not be finished. Try signing in, or contact support."));
      setFinishing(false);
    }
  }

  if (isIOSNative()) return <Navigate to="/" replace />;

  if (awaiting) {
    return (
      <div className="auth">
        <div className="auth-card stack">
          <div className="auth-head">
            <img className="auth-mark" src={`${import.meta.env.BASE_URL}logo-mark-v2.png`} alt="" />
            <h1>Check your email to confirm</h1>
            <p className="muted">{awaiting.trialDays > 0
              ? (awaiting.sent
                ? `We sent a confirmation link to ${awaiting.email}. Your ${awaiting.trialDays}-day trial is already set up. Open the link, then sign in with the password you chose.`
                : `Your ${awaiting.trialDays}-day trial is set up, but we could not send the confirmation email to ${awaiting.email}. Go to sign in, then choose Resend confirmation email.`)
              : (awaiting.sent
                ? `We sent a confirmation link to ${awaiting.email}. Open the link, then sign in with the password you chose.`
                : `We could not send the confirmation email to ${awaiting.email}. Go to sign in, then choose Resend confirmation email.`)}</p>
          </div>
          <button type="button" className="btn primary block" onClick={() => { rememberAwaitingConfirm(awaiting.email); nav(CONFIRM_SIGN_IN_PATH); }}>Go to sign in</button>
        </div>
      </div>
    );
  }

  if (card) {
    return (
      <div className="auth">
        <div className="auth-card stack" style={{ maxWidth: 520 }}>
          {import.meta.env.BASE_URL !== "./" && <a className="small muted" href={PUBLIC_SITE_URL}>‹ Back to website</a>}
          <div className="auth-head">
            <img className="auth-mark" src={`${import.meta.env.BASE_URL}logo-mark-v2.png`} alt="" />
            <h1>Start your {trialDays}-day free trial</h1>
          </div>
          <div className="card stack" style={{ gap: 8 }}>
            <div className="row between"><span className="muted">Plan</span><b>{plan.name}</b></div>
            <div className="row between"><span className="muted">Free trial</span><b>{trialDays} days</b></div>
            {deal
              ? <div className="row between"><span className="muted">Offer</span><b>{dealOfferLabel(deal, interval)}</b></div>
              : interval !== "year" && <div className="row between"><span className="muted">Launch offer</span><b>50% off your first 3 months</b></div>}
            <div className="row between"><span className="muted">First charge</span><b>{new Date(Date.now() + trialDays * 86400_000).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}</b></div>
            <div className="row between"><span className="muted">{deal || interval === "year" ? "Then" : "After 3 months"}</span><b>{money(chargeCents)} per {interval === "year" ? "year" : "month"}</b></div>
            <div className="row between" style={{ borderTop: "1px solid var(--line, #e5e7eb)", paddingTop: 8 }}><b>Due today</b><b style={{ color: "#16a34a" }}>$0.00</b></div>
          </div>
          <p className="small muted" style={{ margin: 0 }}>Your card is verified now, but nothing is charged until the trial ends. Cancel any time before then. Your account is created once the card is verified.</p>
          <AgreeLine />
          {err && <div className="error-banner" style={{ margin: 0 }}>{err}</div>}
          {finishing ? <div className="notice">Card verified. Setting up your account...</div> : <EmbeddedStripe publishableKey={card.publishable_key} clientSecret={card.client_secret} onComplete={() => void cardDone()} />}
          {!finishing && <button type="button" className="btn block" onClick={() => setCard(null)}>Back</button>}
        </div>
      </div>
    );
  }

  return (
    <div className="auth">
      <form className="auth-card stack" onSubmit={submit}>
        {import.meta.env.BASE_URL !== "./" && <a className="small muted" href={PUBLIC_SITE_URL}>‹ Back to website</a>}
        <div className="auth-head">
          <img className="auth-mark" src={`${import.meta.env.BASE_URL}logo-mark-v2.png`} alt="" />
          <h1>Create your account</h1>
          <p className="muted">{deal
            ? <>You are signing up for the <b>{plan.name}</b> plan. {dealOfferLabel(deal, interval)}. You add a card on the next step, and your account is created once it is verified. Nothing is charged until the trial ends. Cancel any time before then.</>
            : <>You are signing up for the <b>{plan.name}</b> plan. {interval === "year"
              ? `After your ${TRIAL_DAYS}-day free trial, it is ${money(annualCents(plan)).replace(".00", "")} per year (${ANNUAL_DISCOUNT}% off).`
              : `After your ${TRIAL_DAYS}-day free trial, the launch offer takes 50% off your first 3 months. The plan is then ${money(plan.price_cents).replace(".00", "")} per month.`} You add a card on the next step, and your account is created once it is verified. Nothing is charged until the trial ends. Cancel any time before then.</>
          }</p>
        </div>
        {!hasSupabase && <div className="notice">Demo mode: no payment is taken.</div>}
        <Field label="Your name"><input className="input" autoComplete="name" value={yourName} onChange={(e) => setYourName(e.target.value)} placeholder="Jane Smith" required={hasSupabase} /></Field>
        <Field label="Business name"><input className="input" autoComplete="organization" value={biz} onChange={(e) => setBiz(e.target.value)} placeholder="Summit Home Services" required={hasSupabase} /></Field>
        <Field label="Email"><input className="input" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" required={hasSupabase} /></Field>
        <Field label="Password"><PasswordInput autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} minLength={MIN_PASSWORD} required={hasSupabase} placeholder="At least 8 characters" /></Field>
        <Field label="Confirm password"><PasswordInput autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} minLength={MIN_PASSWORD} required={hasSupabase} placeholder="Type it again" /></Field>
        <label className="check-row">
          <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
          <span>I agree to the <a href={PUBLIC_TERMS_URL} target="_blank" rel="noopener">Terms of Service</a> and <a href={PUBLIC_PRIVACY_URL} target="_blank" rel="noopener">Privacy Policy</a>.</span>
        </label>
        {err && <div className="error-banner" style={{ margin: 0 }}>{err}</div>}
        {info && <div className="notice">{info}</div>}
        <button className="btn primary block" disabled={busy || !agreed}>{busy ? "One moment..." : hasSupabase ? "Continue to card" : "Open the demo"}</button>
        <button type="button" className="btn block" onClick={() => nav("/plans")}>Back to plans</button>
      </form>
    </div>
  );
}
