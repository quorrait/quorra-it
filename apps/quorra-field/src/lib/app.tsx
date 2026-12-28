import { qboPending } from "./qboSync";
import { claimSession, signOutThisDevice, watchSession } from "./session";
import { disablePush, enablePush } from "./push";
import { errMsg } from "./errors";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Business, Customer, Estimate, Invoice, Job, Lead, Membership, MembershipPayment, MembershipPlan, MembershipPriceRule, Payment, PriceItem, DocTemplate, PurchaseOrder, Role, ServicePlan, Subscription, TeamMember, TierTemplate, TimeEntry, JobType, ChecklistTemplate, ChecklistTemplateItem, JobChecklist, JobReport } from "./types";
import { acceptInvite, pendingInviteCode, rememberInvite } from "./team";
import type { Store } from "./store";
import { canAccess, type Feature, type RoleAccess } from "./access";
import { accessReady } from "./accessGate";
import { createDemoStore, resetDemoData } from "./demoStore";
import { createSupabaseStore, setStoreWritesBlocked } from "./supabaseStore";
import { demoMode, hasSupabase, supabase } from "./supabase";
import { demoPlanPreview } from "./demoMode";
import { featureAllowed, planLabel, resolvePlanId, seatLimit, type GatedFeature, type PlanId } from "./plans";
import { isIOSNative } from "./platform";
import { billingView, nextBillingSnapshot, subscriptionFromReads, type BillingPhase, type BillingSnapshot } from "./billingAccess";
import { PUBLIC_APP_URL } from "./publicUrl";
import { passwordError } from "./safeUrl";
import { clearRecoveryRemembered, recoveryPending } from "./recovery";

/* ---------------- Auth ---------------- */

interface AuthCtx {
  ready: boolean;
  email: string | null;
  name: string;
  mode: "demo" | "supabase";
  recovery: boolean;
  signIn(email: string, password: string): Promise<void>;
  signUp(email: string, password: string, businessName?: string): Promise<{ needsConfirm: boolean }>;
  resetPassword(email: string): Promise<void>;
  setPassword(password: string): Promise<void>;
  changePassword(current: string, next: string): Promise<void>;
  signOut(): Promise<void>;
}

const AuthContext = createContext<AuthCtx | null>(null);
const DEMO_SESSION = "quorra-field-demo-session";

export function AuthProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [email, setEmail] = useState<string | null>(null);
  const [authName, setAuthName] = useState("");
  const [recovery, setRecovery] = useState(() => recoveryPending());

  useEffect(() => {
    if (!supabase) {
      let saved: string | null = null;
      try { saved = localStorage.getItem(DEMO_SESSION); } catch { /* ignore */ }
      // ?demo=1 should open the sample company immediately, not the sign-in form.
      if (demoMode) {
        const who = saved || "demo@quorrait.com";
        try { localStorage.setItem(DEMO_SESSION, who); } catch { /* ignore */ }
        setEmail(who);
      } else {
        setEmail(saved);
      }
      setReady(true);
      return;
    }
    supabase.auth.getSession().then(async ({ data }) => {
      // "Remember me" off: the sign-in only lasts until the browser is closed.
      try {
        if (data.session && localStorage.getItem("qd_no_remember") && !sessionStorage.getItem("qd_alive")) {
          await signOutThisDevice();
          localStorage.removeItem("qd_no_remember");
          setEmail(null); setReady(true); return;
        }
      } catch { /* storage blocked */ }
      setEmail(data.session?.user.email ?? null);
      setAuthName(String(data.session?.user.user_metadata?.name ?? ""));
      // PASSWORD_RECOVERY can fire before this listener is attached. The recovery
      // link itself is enough to keep the choose-password form on screen.
      if (data.session && recoveryPending()) setRecovery(true);
      else if (!data.session && recoveryPending()) { clearRecoveryRemembered(); setRecovery(false); }
      setReady(true);
    }).catch(() => { setEmail(null); setReady(true); });
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      setEmail(session?.user.email ?? null);
      setAuthName(String(session?.user.user_metadata?.name ?? ""));
      if (event === "PASSWORD_RECOVERY" || (session && recoveryPending())) setRecovery(true);
    });
    // Native only: register this phone once a session exists. The browser build never reaches enablePush.
    const stop = watchSession();
    return () => { sub.subscription.unsubscribe(); stop(); };
  }, []);

  useEffect(() => {
    if (email && !recovery) void enablePush().catch((e) => console.error("push", e));
  }, [email, recovery]);

  const value = useMemo<AuthCtx>(
    () => ({
      ready,
      email,
      name: authName,
      recovery,
      mode: hasSupabase ? "supabase" : "demo",
      async signIn(e, p) {
        if (!supabase) {
          try {
            localStorage.setItem(DEMO_SESSION, e || "demo@example.com");
          } catch {
            /* ignore */
          }
          setEmail(e || "demo@example.com");
          return;
        }
        const email = e.trim();
        const { data, error } = await supabase.functions.invoke("login", { body: { email, password: p } });
        if (error) throw await functionError(error, "Could not sign in.");
        const session = data as { access_token?: string; refresh_token?: string } | string | null;
        const tokens = typeof session === "string" ? safeJson(session) : session;
        if (!tokens?.access_token || !tokens.refresh_token) throw new Error("Could not sign in.");
        const { error: setErr } = await supabase.auth.setSession({ access_token: tokens.access_token, refresh_token: tokens.refresh_token });
        if (setErr) throw setErr;
        await claimSession().catch(() => undefined);
      },
      async resetPassword(address) {
        if (!supabase) throw new Error("Password reset is not available in the demo.");
        const { error } = await supabase.auth.resetPasswordForEmail(address.trim(), { redirectTo: `${PUBLIC_APP_URL}/` });
        if (error) throw error;
      },
      async setPassword(password) {
        if (!supabase) throw new Error("Password reset is not available in the demo.");
        const pw = passwordError(password);
        if (pw) throw new Error(pw);
        const { error } = await supabase.auth.updateUser({ password });
        if (error) throw error;
        const { error: clearError } = await supabase.functions.invoke("login", { body: { action: "clear" } });
        if (clearError) throw await functionError(clearError, "Your password was changed, but sign-in could not be unlocked. Sign in with the new password.");
        clearRecoveryRemembered();
        setRecovery(false);
        await claimSession().catch(() => undefined);
      },
      async changePassword(current, next) {
        if (!supabase) throw new Error("Password change is not available in the demo.");
        const pw = passwordError(next);
        if (pw) throw new Error(pw);
        const { data: userData, error: userError } = await supabase.auth.getUser();
        const address = userData.user?.email?.trim() ?? "";
        if (userError || !address) throw new Error("Sign in again, then change your password.");
        // Check the current password without counting a Settings typo toward the sign-in lock.
        const { error: reauth } = await supabase.auth.signInWithPassword({ email: address, password: current });
        if (reauth) throw new Error("Current password is incorrect.");
        const { error } = await supabase.auth.updateUser({ password: next, current_password: current });
        if (error) throw error;
        const { error: clearError } = await supabase.functions.invoke("login", { body: { action: "clear" } });
        if (clearError) throw await functionError(clearError, "Your password was changed, but sign-in could not be unlocked. Sign in with the new password.");
        await claimSession().catch(() => undefined);
      },
      async signUp(e, p, businessName) {
        if (!supabase) {
          await this.signIn(e, p);
          return { needsConfirm: false };
        }
        const { data, error } = await supabase.auth.signUp({ email: e, password: p, options: { data: { business_name: businessName ?? "" } } });
        if (error) throw /already registered/i.test(error.message) ? new Error("That email already has a login. Sign in instead, or use a different email.") : error;
        if (data.user && data.user.identities && data.user.identities.length === 0) throw new Error("That email already has a login. Sign in instead, or use a different email.");
        return { needsConfirm: !data.session };
      },
      async signOut() {
        if (!supabase) {
          try {
            localStorage.removeItem(DEMO_SESSION);
          } catch {
            /* ignore */
          }
          setEmail(null);
          return;
        }
        clearRecoveryRemembered();
        setRecovery(false);
        await disablePush().catch(() => undefined);
        await signOutThisDevice();
      },
    }),
    [ready, email, authName, recovery],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

function safeJson(raw: string): { access_token?: string; refresh_token?: string } | null {
  try { return JSON.parse(raw) as { access_token?: string; refresh_token?: string }; } catch { return null; }
}

async function functionError(error: unknown, fallback: string): Promise<Error> {
  const ctx = (error as { context?: Response }).context;
  try {
    const source = ctx && typeof ctx.clone === "function" ? ctx.clone() : ctx;
    const body = await source?.json();
    if (body && typeof body === "object" && "error" in body && body.error) return new Error(String(body.error));
  } catch { /* keep the fallback */ }
  const message = error instanceof Error ? error.message : "";
  if (message && !/non-2xx|Failed to send a request|Relay Error/i.test(message)) return new Error(message);
  return new Error(fallback);
}

export const useAuth = () => {
  const v = useContext(AuthContext);
  if (!v) throw new Error("AuthProvider missing");
  return v;
};

/* ---------------- Data ---------------- */

interface DataCtx {
  me: { id: string | null; name: string; email: string; role: Role; isOwner: boolean };
  subscription: Subscription | null;
  phase: BillingPhase;
  locked: boolean;
  planId: PlanId;
  allows(f: GatedFeature): boolean;
  activeLogins: number;
  loginDisabled(teamMemberId: string): boolean;
  setLoginActive(teamMemberId: string, active: boolean): Promise<string | null>;
  can(f: Feature): boolean;
  viewAs(memberId: string): void;
  store: Store;
  loading: boolean;
  /** False until this member's role is safe to enforce. Owner-only UI must not render before this. */
  roleReady: boolean;
  /** False until a subscription read has settled. A failed read stays false so it is not treated as unpaid. */
  billingReady: boolean;
  /** True when the latest read failed and no earlier read has settled. */
  billingError: boolean;
  /** Failed-payment banner. Stays false until a past-due row is actually loaded. */
  paymentFailed: boolean;
  /** Billing notice that the last charge failed. Stays false until a past-due row is loaded. */
  pastDueNotice: boolean;
  error: string | null;
  business: Business;
  customers: Customer[];
  jobs: Job[];
  invoices: Invoice[];
  payments: Payment[];
  priceItems: PriceItem[];
  estimates: Estimate[];
  leads: Lead[];
  plans: ServicePlan[];
  membershipPlans: MembershipPlan[];
  membershipRules: MembershipPriceRule[];
  memberships: Membership[];
  membershipPayments: MembershipPayment[];
  team: TeamMember[];
  timeEntries: TimeEntry[];
  purchaseOrders: PurchaseOrder[];
  docTemplates: DocTemplate[];
  tierTemplates: TierTemplate[];
  jobTypes: JobType[];
  checklistTemplates: ChecklistTemplate[];
  checklistTemplateItems: ChecklistTemplateItem[];
  jobChecklists: JobChecklist[];
  jobReports: JobReport[];
  /** False until the checklist tables load. A missing migration does not block existing jobs. */
  checklistReady: boolean;
  refresh(): Promise<void>;
  resetDemo(): void;
  customerById(id: string): Customer | undefined;
}

const DataContext = createContext<DataCtx | null>(null);

const EMPTY_BUSINESS: Business = {
  name: "",
  phone: "",
  email: "",
  tax_rate: 0,
  qbo_connected: false,
  qbo_company: null,
  stripe_connected: false,
  logo: null,
};

export function DataProvider({ children }: { children: ReactNode }) {
  const { email, name: authName, signOut } = useAuth();
  const [asId, setAsId] = useState<string | null>(() => { try { return localStorage.getItem("qf-view-as"); } catch { return null; } });
  const store = useMemo<Store>(() => (hasSupabase ? createSupabaseStore() : createDemoStore()), []);
  const [loading, setLoading] = useState(true);
  const [roleReady, setRoleReady] = useState(false);
  const [billingReady, setBillingReady] = useState(false);
  const [billingError, setBillingError] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [business, setBusiness] = useState<Business>(EMPTY_BUSINESS);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [priceItems, setPriceItems] = useState<PriceItem[]>([]);
  const [estimates, setEstimates] = useState<Estimate[]>([]);
  const [leads, setLeads] = useState<Lead[]>([]);
  const [plans, setPlans] = useState<ServicePlan[]>([]);
  const [membershipPlans, setMembershipPlans] = useState<MembershipPlan[]>([]);
  const [membershipRules, setMembershipRules] = useState<MembershipPriceRule[]>([]);
  const [memberships, setMemberships] = useState<Membership[]>([]);
  const [membershipPayments, setMembershipPayments] = useState<MembershipPayment[]>([]);
  const [team, setTeam] = useState<TeamMember[]>([]);
  const [timeEntries, setTimeEntries] = useState<TimeEntry[]>([]);
  const [purchaseOrders, setPurchaseOrders] = useState<PurchaseOrder[]>([]);
  const [docTemplates, setDocTemplates] = useState<DocTemplate[]>([]);
  const [tierTemplates, setTierTemplates] = useState<TierTemplate[]>([]);
  const [jobTypes, setJobTypes] = useState<JobType[]>([]);
  const [checklistTemplates, setChecklistTemplates] = useState<ChecklistTemplate[]>([]);
  const [checklistTemplateItems, setChecklistTemplateItems] = useState<ChecklistTemplateItem[]>([]);
  const [jobChecklists, setJobChecklists] = useState<JobChecklist[]>([]);
  const [jobReports, setJobReports] = useState<JobReport[]>([]);
  const [checklistReady, setChecklistReady] = useState(false);
  const [subscription, setSubscription] = useState<Subscription | null>(null);
  const [requireSub, setRequireSub] = useState(false);
  const [myMemberId, setMyMemberId] = useState<string | null>(null);
  const [myRole, setMyRole] = useState<string | null>(null);
  const [isStaff, setIsStaff] = useState(false);
  const [serverPlan, setServerPlan] = useState<PlanId | null>(null);
  const [platformStaff, setPlatformStaff] = useState(false);
  const [loginOff, setLoginOff] = useState(false);
  const [activeLogins, setActiveLogins] = useState(1);
  const [loginFlags, setLoginFlags] = useState<Record<string, boolean>>({});
  const [demoOff, setDemoOff] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem("qd-demo-login-off") || "[]"); } catch { return []; } });
  const refreshSeq = useRef(0);
  const billingSnap = useRef<BillingSnapshot<Subscription>>({ confirmed: false, failed: false, sub: null });
  const seenEmail = useRef<string | null>(null);
  const billingRetryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const billingRetryArmed = useRef(false);
  const refreshRef = useRef<() => Promise<void>>(async () => undefined);

  const applyBilling = (read: { load: "error" } | { load: "ready"; sub: Subscription | null }) => {
    const next = nextBillingSnapshot(billingSnap.current, read);
    billingSnap.current = next;
    setSubscription(next.sub);
    setBillingReady(next.confirmed);
    setBillingError(next.failed);
    if (next.failed) {
      // One quick retry, then the regular refresh keeps trying. A failure is not a lapsed plan.
      if (!billingRetryArmed.current) {
        billingRetryArmed.current = true;
        billingRetryTimer.current = setTimeout(() => {
          billingRetryTimer.current = null;
          void refreshRef.current();
        }, 3000);
      }
      return;
    }
    billingRetryArmed.current = false;
    if (billingRetryTimer.current != null) {
      clearTimeout(billingRetryTimer.current);
      billingRetryTimer.current = null;
    }
  };

  const refresh = useCallback(async () => {
    const mine = ++refreshSeq.current;
    if (seenEmail.current !== email) {
      seenEmail.current = email;
      billingSnap.current = { confirmed: false, failed: false, sub: null };
      billingRetryArmed.current = false;
      if (billingRetryTimer.current != null) clearTimeout(billingRetryTimer.current);
      billingRetryTimer.current = null;
      setSubscription(null);
      setBillingReady(false);
      setBillingError(false);
    }
    let staff = false;
    try {
      // Someone who opened an invite link joins that business before anything loads.
      if (hasSupabase && supabase) {
        const code = pendingInviteCode();
        if (code) {
          const err = await acceptInvite(code);
          rememberInvite(null);
          if (err) setError(err);
        }
        const { data: sessionData } = await supabase.auth.getSession();
        const sessionUserId = sessionData.session?.user?.id ?? "";
        let uid = sessionUserId;
        try {
          const got = await supabase.auth.getUser();
          if (got.data.user?.id) uid = got.data.user.id;
        } catch { /* a saved session is enough to try the read */ }
        if (!uid) {
          // Signed-out, or the session was cleared while this refresh was starting.
          // Do not treat the plan as missing.
          if (mine !== refreshSeq.current) return;
          applyBilling({ load: "error" });
          return;
        }
        let mem = await supabase.from("account_members").select("team_member_id, active").eq("user_id", uid).maybeSingle();
        if (mem.error) mem = await supabase.from("account_members").select("team_member_id").eq("user_id", uid).maybeSingle();
        if (mem.data && "active" in mem.data && mem.data.active === false) {
          setLoginOff(true);
          setLoading(false);
          return;
        }
        setLoginOff(false);
        const [sub, set, rol, planRes, staffRes, members] = await Promise.all([
          // Includes trial_used_at and stripe_subscription_id so a used trial is not offered again.
          supabase.from("subscriptions").select("*").maybeSingle(),
          supabase.from("platform_settings").select("require_subscription").maybeSingle(),
          supabase.rpc("my_role"),
          supabase.rpc("plan_id"),
          supabase.rpc("is_platform_admin"),
          supabase.from("account_members").select("team_member_id, active"),
        ]);
        if (mine !== refreshSeq.current) return;
        // Re-read after the query. A local sign-out (a device past the 5-device cap) or a
        // token refresh can drop the JWT for one request. Row level security then returns
        // no row and no error, the same shape as a business that never subscribed.
        const reads = [sub];
        let still = (await supabase.auth.getSession()).data.session?.user?.id ?? "";
        if (!sub.error && sub.data == null && still) {
          const again = await supabase.auth.getUser();
          if (!again.data.user?.id) still = "";
          else {
            reads.push(await supabase.from("subscriptions").select("*").maybeSingle());
            still = (await supabase.auth.getSession()).data.session?.user?.id ?? "";
          }
        }
        if (mine !== refreshSeq.current) return;
        staff = Boolean(mem.data);
        setMyRole(typeof rol.data === "string" ? rol.data : null);
        setIsStaff(staff);
        setMyMemberId((mem.data?.team_member_id as string | null | undefined) ?? null);
        applyBilling(subscriptionFromReads(reads, still));
        // Owners have no custom access list, so guarded screens can open before the directory loads.
        if (accessReady({ live: true, membershipSettled: true, directorySettled: false, isStaff: staff })) setRoleReady(true);
        setRequireSub(Boolean(set.data?.require_subscription));
        setPlatformStaff(staffRes.data === true);
        if (typeof planRes.data === "string" && (planRes.data === "basic" || planRes.data === "essentials" || planRes.data === "enterprise")) setServerPlan(planRes.data);
        if (!members.error && members.data) {
          const flags: Record<string, boolean> = {};
          let on = 0;
          for (const row of members.data as { team_member_id: string | null; active?: boolean }[]) {
            const live = row.active !== false;
            if (row.team_member_id) flags[row.team_member_id] = live;
            if (live) on++;
          }
          setLoginFlags(flags);
          setActiveLogins(1 + on);
        } else {
          const fallback = await supabase.from("account_members").select("team_member_id");
          setActiveLogins(1 + (fallback.data?.length ?? 0));
        }
      } else {
        applyBilling({ load: "ready", sub: { status: "active", plan: "Quorra Dispatch", amount_cents: 19000, billing_interval: "month", current_period_end: new Date(Date.now() + 19 * 86400_000).toISOString(), cancel_at_period_end: false, comped: false } });
      }
      // Load every list on its own so one missing table or column cannot blank the whole app,
      // and say exactly which one failed.
      const failed: string[] = [];
      let checklistOk = false;
      const part = <T,>(label: string, p: Promise<T>, fallback: T): Promise<T> =>
        p.catch((e) => { failed.push(`${label}: ${errMsg(e, "failed")}`); return fallback; });
      const [b, c, j, i, p, pi, es, ld, sp, mp, mr, ms, mpays, tm, te, po, dt, tt, jt, ct, cti, jc, jr] = await Promise.all([
        store.getBusiness(), // includes a fresh quo_public_status() read
        part("customers", store.listCustomers(), [] as Customer[]),
        part("jobs", store.listJobs(), [] as Job[]),
        part("invoices", store.listInvoices(), [] as Invoice[]),
        part("payments", store.listPayments(), [] as Payment[]),
        part("price book", store.listRows("price_items"), [] as PriceItem[]),
        part("estimates", store.listRows("estimates"), [] as Estimate[]),
        part("leads", store.listRows("leads"), [] as Lead[]),
        part("service plans", store.listRows("service_plans"), [] as ServicePlan[]),
        store.listRows("membership_plans").catch(() => [] as MembershipPlan[]),
        store.listRows("membership_price_rules").catch(() => [] as MembershipPriceRule[]),
        store.listRows("memberships").catch(() => [] as Membership[]),
        store.listRows("membership_payments").catch(() => [] as MembershipPayment[]), // table may not exist until migration 0071 is run
        part("team", store.listRows("team_members"), [] as TeamMember[]),
        part("time entries", store.listRows("time_entries"), [] as TimeEntry[]),
        part("purchase orders", store.listRows("purchase_orders"), [] as PurchaseOrder[]),
        store.listRows("doc_templates").catch(() => [] as DocTemplate[]), // table may not exist until migration 0004 is run
        store.listRows("tier_templates").catch(() => [] as TierTemplate[]), // table may not exist until migration 0074 is run
        store.listRows("job_types").catch(() => [] as JobType[]), // table may not exist until migration 0078 is run
        store.listRows("checklist_templates").catch(() => [] as ChecklistTemplate[]),
        store.listRows("checklist_template_items").catch(() => [] as ChecklistTemplateItem[]),
        store.listRows("job_checklists").then((rows) => { checklistOk = true; return rows; }).catch(() => [] as JobChecklist[]),
        store.listRows("job_reports").catch(() => [] as JobReport[]),
      ]);
      if (mine !== refreshSeq.current) return;
      setBusiness(b);
      setCustomers(c);
      setJobs(j);
      setInvoices(i);
      setPayments(p);
      setPriceItems(pi);
      setEstimates(es);
      setLeads(ld);
      setPlans(sp);
      setMembershipPlans(mp);
      setMembershipRules(mr);
      setMemberships(ms);
      setMembershipPayments(mpays);
      let teamRows = tm;
      // Existing accounts can still have an empty team until 0087 is applied. The owner login then
      // creates its own row so Team, Assign tech, and Online booking are not blank.
      if (hasSupabase && supabase && !staff && !teamRows.some((m) => m.account_owner)) {
        const ensured = await supabase.rpc("ensure_my_owner_team_member");
        if (!ensured.error) {
          try { teamRows = await store.listRows("team_members"); } catch { /* keep the list we already loaded */ }
        }
      }
      setTeam(teamRows);
      if (!hasSupabase) setActiveLogins(1 + teamRows.filter((t) => t.role !== "Owner" && t.active !== false && !demoOff.includes(t.id)).length);
      setTimeEntries(te);
      setPurchaseOrders(po);
      setDocTemplates(dt);
      setTierTemplates(tt);
      setJobTypes(jt);
      setChecklistTemplates(ct);
      setChecklistTemplateItems(cti);
      setJobChecklists(jc);
      setJobReports(jr);
      setChecklistReady(checklistOk);
      setError(failed.length ? `Could not load some data. ${failed.join("; ")}` : null);
      // Staff and offline sessions can enforce access only after role_access and the team directory are in.
      if (accessReady({ live: hasSupabase, membershipSettled: hasSupabase, directorySettled: true, isStaff: staff })) setRoleReady(true);
    } catch (e) {
      if (mine !== refreshSeq.current) return;
      setError(errMsg(e, "Could not load data"));
      // The lookup failed (offline). Stop waiting so guarded screens are not stuck on a spinner.
      // A failed read is not an unpaid plan. Keep a row we already confirmed.
      if (!billingSnap.current.confirmed) applyBilling({ load: "error" });
      setRoleReady(true);
    } finally {
      setLoading(false);
    }
  }, [store, demoOff, email]);

  refreshRef.current = refresh;

  useEffect(() => {
    void refresh();
    // Live accounts receive website leads and quote answers while the app is open.
    if (!hasSupabase) return;
    const t = setInterval(() => void refresh(), 20_000);
    const back = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("focus", back);
      if (billingRetryTimer.current != null) clearTimeout(billingRetryTimer.current);
      billingRetryTimer.current = null;
    };
  }, [refresh]);

  // Who is using the app. Real accounts: match the login email to a team member (no match = the account owner).
  // Demo: the "View as" switcher picks any team member so you can see each role's screens.
  const meMember = hasSupabase
    ? team.find((t) => t.id === myMemberId) ?? (isStaff ? team.find((t) => t.active && t.email.toLowerCase() === (email ?? "").toLowerCase()) : team.find((t) => t.account_owner) ?? team.find((t) => t.role === "Owner"))
    : team.find((t) => t.id === asId) ?? team.find((t) => t.account_owner) ?? team.find((t) => t.role === "Owner");
  const fromEmail = (email ?? "").split("@")[0].replace(/[._-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()) || "You";
  const role = (meMember?.role ?? (isStaff ? myRole ?? "Technician" : "Owner")) as Role;
  const me = { id: meMember?.id ?? null, name: meMember?.name ?? (authName || fromEmail), email: email ?? "", role, isOwner: role === "Owner" || (!isStaff && hasSupabase) };
  const loadState = !hasSupabase ? "ready" as const : billingReady ? "ready" as const : billingError ? "error" as const : "loading" as const;
  const view = billingView({ live: hasSupabase, load: loadState, sub: subscription });
  const phase: BillingPhase = view.phase;
  const paymentFailed = view.paymentFailed;
  const pastDueNotice = view.pastDueNotice;
  if (hasSupabase) setStoreWritesBlocked(phase === "reviewer");
  const locked = view.locked;
  const preview = demoMode ? demoPlanPreview() : null;
  const planId: PlanId = preview ?? serverPlan ?? resolvePlanId(subscription?.plan, { demo: demoMode, comped: Boolean(subscription?.comped), staff: platformStaff });
  const featureOverrides = business.feature_overrides;
  const featureOverrideKey = (featureOverrides ?? []).join(",");
  const allows = (f: GatedFeature) => featureAllowed(planId, f, featureOverrides);
  const visibleJobs = me.role === "Technician" ? jobs.filter((j) => j.assigned_to === me.name) : jobs;
  const visibleJobIds = new Set(visibleJobs.map((j) => j.id));
  const visibleChecklists = me.role === "Technician" ? jobChecklists.filter((c) => visibleJobIds.has(c.job_id)) : jobChecklists;
  const visibleReports = me.role === "Technician" ? jobReports.filter((r) => visibleJobIds.has(r.job_id)) : jobReports;

  // First time QuickBooks is linked: bring their existing customers, invoices and payments in, so the earnings numbers are right.
  const qboImporting = useRef(false);
  useEffect(() => {
    if (!hasSupabase || !allows("qbo") || !me.isOwner || !business.qbo_connected || business.qbo_imported_at || loading || qboImporting.current) return;
    qboImporting.current = true;
    void store.qboImport().then(() => refresh()).catch(() => undefined);
  }, [business.qbo_connected, business.qbo_imported_at, loading, me.isOwner, store, refresh, planId, featureOverrideKey]);

  // QuickBooks connected: send sent and paid invoices (and their payments) over automatically, once per change.
  const qboTried = useRef(new Set<string>());
  useEffect(() => {
    if (!hasSupabase || !allows("qbo") || !me.isOwner || !business.qbo_connected || loading) return;
    const todo = qboPending(invoices, payments).filter((x) => !qboTried.current.has(x.key));
    if (!todo.length) return;
    todo.forEach((x) => qboTried.current.add(x.key));
    void (async () => {
      let did = false;
      for (const x of todo.slice(0, 10)) { try { await store.qboSyncInvoice(x.id, { action: x.action, hash: x.hash }); did = true; } catch { /* Integrations has a Sync everything backup */ } }
      if (did) void refresh();
    })();
  }, [invoices, payments, business.qbo_connected, loading, me.isOwner, store, refresh, planId, featureOverrideKey]);

  const setLoginActive = useCallback(async (teamMemberId: string, active: boolean) => {
    if (!hasSupabase || !supabase) {
      const off = new Set(demoOff);
      if (active) off.delete(teamMemberId);
      else off.add(teamMemberId);
      const next = 1 + team.filter((t) => t.role !== "Owner" && t.active !== false && !off.has(t.id)).length;
      if (active && next > seatLimit(planId)) return isIOSNative() ? "This account cannot add another login. Contact your account administrator." : `Your ${planLabel(planId)} plan allows ${seatLimit(planId)} logins. Deactivate another login first.`;
      const list = [...off];
      try { localStorage.setItem("qd-demo-login-off", JSON.stringify(list)); } catch { /* ignore */ }
      setDemoOff(list);
      return null;
    }
    const { error } = await supabase.rpc("set_login_active", { p_member: teamMemberId, p_active: active });
    if (error) return error.message;
    await refresh();
    return null;
  }, [demoOff, team, planId, refresh]);

  const value = useMemo<DataCtx>(
    () => ({
      me,
      subscription,
      phase,
      locked,
      planId,
      allows,
      activeLogins,
      loginDisabled: (id) => (hasSupabase ? loginFlags[id] === false : demoOff.includes(id)),
      setLoginActive,
      can: (f) => roleReady && canAccess(me.role, f, business.role_access as RoleAccess | null | undefined, meMember?.access as Feature[] | null | undefined),
      viewAs(id) { try { localStorage.setItem("qf-view-as", id); } catch { /* ignore */ } setAsId(id); },
      store,
      loading,
      roleReady,
      billingReady,
      billingError,
      paymentFailed,
      pastDueNotice,
      error,
      business,
      customers,
      jobs: visibleJobs,
      invoices,
      payments,
      priceItems,
      estimates,
      leads,
      plans,
      membershipPlans,
      membershipRules,
      memberships,
      membershipPayments,
      team,
      timeEntries,
      purchaseOrders,
      docTemplates,
      tierTemplates,
      jobTypes,
      checklistTemplates,
      checklistTemplateItems,
      jobChecklists: visibleChecklists,
      jobReports: visibleReports,
      checklistReady,
      refresh,
      resetDemo() {
        resetDemoData();
        location.reload();
      },
      customerById: (id) => customers.find((c) => c.id === id),
    }),
    [store, subscription, phase, locked, planId, activeLogins, loginFlags, demoOff, setLoginActive, loading, roleReady, billingReady, billingError, paymentFailed, pastDueNotice, error, business, customers, jobs, invoices, payments, priceItems, estimates, leads, plans, membershipPlans, membershipRules, memberships, membershipPayments, team, timeEntries, purchaseOrders, docTemplates, tierTemplates, jobTypes, checklistTemplates, checklistTemplateItems, jobChecklists, jobReports, checklistReady, refresh, me.id, me.role, me.name, visibleJobs, visibleChecklists, visibleReports],
  );

  if (loginOff) {
    return (
      <div className="auth"><div className="auth-card stack">
        <h1>Login deactivated</h1>
        <p className="muted" style={{ margin: 0 }}>The account owner turned this login off. Your jobs and history are still there. You cannot sign in until they turn it back on.</p>
        <button className="btn block" onClick={() => void signOut()}>Sign out</button>
      </div></div>
    );
  }

  return <DataContext.Provider value={value}>{children}</DataContext.Provider>;
}

export const useData = () => {
  const v = useContext(DataContext);
  if (!v) throw new Error("DataProvider missing");
  return v;
};
