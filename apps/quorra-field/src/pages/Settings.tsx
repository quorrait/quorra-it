import { takeTourTab } from "../lib/tourBus";
import { useHubAdmin } from "../lib/hub";
import EmailTemplatesCard from "../components/EmailTemplatesCard";
import RoleAccessCard from "../components/RoleAccessCard";
import { STATE_TAX, taxRateAfterStateChange } from "../lib/stateTax";
import { taxPercent } from "../lib/money";
import { errMsg } from "../lib/errors";
import LeadFormCard from "../components/LeadFormCard";
import { HoursCard, NotifyCard, VendorsCard } from "../components/BusinessSetupCards";
import InvoiceLayoutCard from "../components/InvoiceLayoutCard";
import InvoiceNumberCard from "../components/InvoiceNumberCard";
import { STATE_NAMES } from "../lib/priceGuide";
import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useAuth, useData } from "../lib/app";
import { sidebarRoleLine } from "../lib/accessGate";
import { Field, Icon, Sheet, Spinner, useToast, useConfirm } from "../components/ui";
import { friendlyManageUrl, portalSlugError, suggestPortalSlug, validPortalSlug } from "../../supabase/functions/_shared/managePlan";
import { leadFormUrl } from "../lib/publicLinks";
import { APP_NAME } from "../lib/config";
import { PUBLIC_PRIVACY_URL, PUBLIC_SITE_URL, PUBLIC_TERMS_URL } from "../lib/publicUrl";
import { isIOSNative } from "../lib/platform";
import { hasSupabase, supabase } from "../lib/supabase";
import DeleteCompanySheet from "../components/DeleteCompanySheet";
import UpgradePrompt from "../components/UpgradePrompt";
import { SaveAllProvider, useRegisterSave } from "../lib/saveAll";

import ActivityLog from "../components/ActivityLog";
import JobTypesCard from "../components/JobTypesCard";
import OnlineBookingCard from "../components/OnlineBookingCard";
import { closeoutEnabled } from "../lib/checklist";
import ChangePasswordCard from "../components/ChangePasswordCard";
import { tapToPayOffer, tapToPayProductName } from "../lib/tapToPay";

export function More() {
  const { email, signOut } = useAuth();
  const { can, allows, me, viewAs, team, store, roleReady } = useData();
  const hubAdmin = useHubAdmin();
  return (
    <div className="stack">
      <h1 className="page-title">More</h1>
      {store.mode === "demo" && !isIOSNative() && <a className="btn block" href={PUBLIC_SITE_URL}>‹ Back to website</a>}
      <div className="card flush">
        <div className="list">
          {can("leads") && <Link to="/leads" className="list-item">{Icon.users}<div className="grow title">Leads</div>›</Link>}
          {can("estimates") && <Link to="/estimates" className="list-item">{Icon.invoice}<div className="grow title">Estimates</div>›</Link>}
          {can("pricebook") && <Link to="/pricebook" className="list-item">{Icon.card}<div className="grow title">Price book</div>›</Link>}
          {can("templates") && <Link to="/templates" className="list-item">{Icon.invoice}<div className="grow title">Templates</div>›</Link>}
          {can("plans") && <Link to="/service-plans" className="list-item">{Icon.cal}<div className="grow title">Service plans</div>{!allows("service_plans") && Icon.lock}›</Link>}
          {can("plans") && <Link to="/memberships" className="list-item">{Icon.card}<div className="grow title">Memberships</div>{!allows("memberships") && Icon.lock}›</Link>}
          {can("purchase_orders") && <Link to="/purchase-orders" className="list-item">{Icon.jobs}<div className="grow title">Purchase orders</div>{!allows("purchase_orders") && Icon.lock}›</Link>}
          {can("customers") && <Link to="/customers" className="list-item">{Icon.users}<div className="grow title">Customers</div>›</Link>}
          {can("team") && <Link to="/team" className="list-item">{Icon.users}<div className="grow title">Team</div>›</Link>}
          {can("timesheets") && <Link to="/timesheets" className="list-item">{Icon.cal}<div className="grow title">Timesheets</div>{!allows("timesheets") && Icon.lock}›</Link>}
          {can("reports") && <Link to="/reports" className="list-item">{Icon.invoice}<div className="grow title">Reports</div>{!allows("reports") && Icon.lock}›</Link>}
          {can("import") && <Link to="/import" className="list-item">{Icon.send}<div className="grow title">Import</div>›</Link>}
          <Link to="/account" className="list-item">{Icon.lock}<div className="grow title">Account and password</div>›</Link>
          {can("settings") && <Link to="/settings" className="list-item">{Icon.gear}<div className="grow title">Settings</div>›</Link>}
          {can("settings") && <Link to="/integrations" className="list-item">{Icon.plug}<div className="grow title">Integrations</div>›</Link>}
          {tapToPayOffer() === "ready" && <Link to="/tap-to-pay" className="list-item">{Icon.card}<div className="grow title">{tapToPayProductName()}</div>›</Link>}
          {can("billing") && <Link to="/billing" className="list-item">{Icon.card}<div className="grow title">Billing</div>›</Link>}
          <Link to="/support" className="list-item">{Icon.headset}<div className="grow title">Support</div>›</Link>
          {hubAdmin && <Link to="/hub" className="list-item">{Icon.gear}<div className="grow title">Hub</div>›</Link>}
        </div>
      </div>
      <div className="card stack">
        <div><div className="bold">{me.name}</div><div className="small muted">{sidebarRoleLine(roleReady, me.role, email ?? "")}</div></div>
        {store.mode === "demo" && (
          <select className="select" value={me.id ?? ""} onChange={(e) => viewAs(e.target.value)} aria-label="View as">
            {team.filter((t) => t.active).map((t) => <option key={t.id} value={t.id}>Demo: view as {t.name} ({t.role})</option>)}
          </select>
        )}
        <button className="btn block" onClick={signOut}>Sign out</button>
      </div>
    </div>
  );
}

export default function Settings() {
  return <SaveAllProvider><SettingsInner /></SaveAllProvider>;
}

function SettingsInner() {
  const { loading, store, business, refresh, resetDemo, me, allows } = useData();
  const { signOut, email } = useAuth();
  const [delOpen, setDelOpen] = useState(false);
  const toast = useToast();
  const ask = useConfirm();
  const [params, setParams] = useSearchParams();
  const [f, setF] = useState({ name: "", phone: "", email: "", tax_rate: "0", text_number: "", state: "", address: "", review_url: "", yelp_url: "" });
  const [slug, setSlug] = useState(business.portal_slug ?? "");
  const [busy, setBusy] = useState<string | null>(null);
  const [demoForm, setDemoForm] = useState(false);
  type SettingsTab = "business" | "documents" | "emails" | "schedule" | "access" | "log" | "account";
  const [tab, setTab] = useState<SettingsTab>((takeTourTab() as SettingsTab | null) ?? "business");
  useEffect(() => {
    const on = (e: Event) => { const t = (e as CustomEvent<string | null>).detail; if (t) setTab(t as SettingsTab); };
    window.addEventListener("qd-settings-tab", on);
    return () => window.removeEventListener("qd-settings-tab", on);
  }, []);
  const nav = useNavigate();


  async function uploadLogo(file: File) {
    const img = new Image();
    const url = URL.createObjectURL(file);
    await new Promise<void>((res, rej) => { img.onload = () => res(); img.onerror = () => rej(new Error("Not an image")); img.src = url; }).catch(() => toast("Could not read that image"));
    const scale = Math.min(1, 400 / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.width * scale)); c.height = Math.max(1, Math.round(img.height * scale));
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    URL.revokeObjectURL(url);
    await run("logo", async () => { await store.saveBusiness({ logo: c.toDataURL("image/png") }); }, "Logo saved");
  }

  useEffect(() => {
    setF({ name: business.name, phone: business.phone, email: business.email, tax_rate: String(taxPercent(business.tax_rate)), text_number: business.text_number ?? "", state: business.state ?? "", address: business.address ?? "", review_url: business.review_url ?? "", yelp_url: business.yelp_url ?? "" });
    // Only when the saved values really change. The background refresh hands over a fresh object every few seconds,
    // and resetting on that would wipe what is being typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [business.name, business.phone, business.email, business.tax_rate, business.text_number, business.state, business.address, business.review_url, business.yelp_url]);

  useEffect(() => { setSlug(business.portal_slug ?? ""); }, [business.portal_slug]);

  useEffect(() => {
    const q = params.get("qbo");
    const s = params.get("stripe");
    const g = params.get("gcal");
    if (q || s || g) {
      void refresh();
      toast(g === "connected" ? "Google Calendar connected. Pick the calendar to write jobs into." : g === "setup" ? "Google Calendar needs server credentials before it can connect." : g ? "Google Calendar connection failed" : q === "connected" ? "QuickBooks connected" : q === "plan" ? "QuickBooks is on the Enterprise plan." : q ? "QuickBooks connection failed" : s === "done" ? "Back from Stripe. If it still says not connected, give it a minute." : "Stripe setup not finished");
      setParams({}, { replace: true });
      nav("/integrations", { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const draftTax = taxPercent(f.tax_rate);
  const bizDirty = f.name !== business.name || f.phone !== business.phone || f.email !== business.email || draftTax !== taxPercent(business.tax_rate) || f.text_number.trim() !== (business.text_number ?? "") || (f.state || "") !== (business.state ?? "") || f.address !== (business.address ?? "") || f.review_url.trim() !== (business.review_url ?? "") || f.yelp_url.trim() !== (business.yelp_url ?? "");
  useRegisterSave("business", !loading && bizDirty, () => run("save", async () => { await store.saveBusiness({ name: f.name, phone: f.phone, email: f.email, tax_rate: draftTax, state: f.state || null, text_number: f.text_number.trim(), address: f.address, review_url: f.review_url.trim(), yelp_url: f.yelp_url.trim() }); }, "Business details saved"));
  const slugDirty = slug !== (business.portal_slug ?? "");
  const suggestion = suggestPortalSlug(f.name || business.name);
  const slugPreview = friendlyManageUrl(PUBLIC_SITE_URL, slug);
  useRegisterSave("portal-slug", !loading && slugDirty, () => persistSlug());

  if (loading) return <Spinner />;

  function onSlug(value: string) {
    setSlug(value.toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9-]/g, "").slice(0, 40));
  }

  function slugSaveMessage(e: unknown): string {
    const code = typeof e === "object" && e && "code" in e ? String((e as { code: unknown }).code) : "";
    const message = e instanceof Error ? e.message : typeof e === "object" && e && "message" in e ? String((e as { message: unknown }).message) : "";
    if (code === "23505" || /duplicate key|unique constraint/i.test(message)) return "That link is already taken. Try another.";
    if (code === "23514" || /business_portal_slug/i.test(message)) return "Use 3 to 40 lowercase letters, numbers, and hyphens.";
    if (/portal_slug/i.test(message) && /schema cache|column/i.test(message)) return "Run the latest database update, then save the link again.";
    return message || "Could not save the link.";
  }

  async function persistSlug() {
    const problem = portalSlugError(slug);
    if (problem) { toast(problem); return; }
    const next = slug ? validPortalSlug(slug) : null;
    await run("slug", async () => {
      try { await store.saveBusiness({ portal_slug: next }); }
      catch (e) { throw new Error(slugSaveMessage(e)); }
    }, next ? "Short link saved" : "Short link removed");
  }

  async function run(key: string, fn: () => Promise<void>, done?: string) {
    setBusy(key);
    try {
      await fn();
      await refresh();
      if (done) toast(done);
    } catch (e) {
      toast(errMsg(e, "Something went wrong. Please try again."));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="stack">
      <h1 className="page-title">Settings</h1>
      <div className="chips" style={{ flexWrap: "wrap" }}>
        {([["business", "Business"], ["documents", "Documents"], ["emails", "Emails"], ["schedule", "Schedule and alerts"], ...(hasSupabase && me.isOwner ? [["access", "Access"], ["log", "Log"]] : []), ["account", "Account"]] as [typeof tab, string][]).map(([k, l]) => (
          <button key={k} className={`chip${tab === k ? " on" : ""}`} style={{ minHeight: 40 }} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>

      {tab === "business" && tapToPayOffer() === "ready" && (
        <div className="card stack">
          <div className="card-title" style={{ margin: 0 }}>{tapToPayProductName()}</div>
          <p className="small muted" style={{ margin: 0 }}>Enable {tapToPayProductName()}, accept Apple's terms on iPhone, and review how a customer pays.</p>
          <Link to="/tap-to-pay" className="btn block">Open {tapToPayProductName()}</Link>
        </div>
      )}
      {tab === "business" && <JobTypesCard />}
      {tab === "business" && <div className="card stack">
        <div className="card-title" style={{ margin: 0 }}>Business</div>
        <Field label="Logo (shows on invoices, estimates, and the pages customers open)">
          <div className="row">
            {business.logo && <img src={business.logo} alt="Logo" style={{ height: 48, maxWidth: 140, objectFit: "contain" }} />}
            <input type="file" accept="image/*" onChange={(e) => { const file = e.target.files?.[0]; if (file) void uploadLogo(file); }} />
            {business.logo && <button className="btn sm danger" onClick={() => run("logo", async () => { await store.saveBusiness({ logo: null }); }, "Logo removed")}>Remove</button>}
          </div>
        </Field>
        <Field label="Business name"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Short link for Manage my plan">
          <input className="input" value={slug} onChange={(e) => onSlug(e.target.value)} placeholder={suggestion || "sierra-valley"} autoCapitalize="off" autoCorrect="off" spellCheck={false} maxLength={40} aria-label="Short link" />
        </Field>
        <div className="small muted" style={{ marginTop: -6 }}>Customers open {slugPreview || `${PUBLIC_SITE_URL}/p/your-name`}. Use lowercase letters, numbers, and hyphens. Changing it replaces the short link. Links that use your key still work.</div>
        {suggestion && suggestion !== slug && <button className="btn sm" type="button" onClick={() => setSlug(suggestion)}>Use {suggestion}</button>}
        {portalSlugError(slug) && <div className="small" style={{ color: "#b42318" }}>{portalSlugError(slug)}</div>}
        {!slugDirty && friendlyManageUrl(PUBLIC_SITE_URL, business.portal_slug) && (
          <button className="btn sm" type="button" onClick={async () => { const url = friendlyManageUrl(PUBLIC_SITE_URL, business.portal_slug); try { await navigator.clipboard.writeText(url); toast("Link copied"); } catch { toast("Copy failed"); } }}>Copy short link</button>
        )}
        {!hasSupabase && <div className="small muted">On a live account this is the link you put on your website. The demo keeps it on this device.</div>}
        <div className="grid2 stack-sm">
          <Field label="Phone"><input className="input" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
          <Field label="Email"><input className="input" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        </div>
        <Field label="Business address (printed on invoices)"><textarea className="textarea" rows={2} value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} placeholder="123 Main St, Roseville, CA 95678" /></Field>
        <div className="grid2 stack-sm">
          <Field label="Business number"><input className="input" type="tel" value={f.text_number} onChange={(e) => setF({ ...f, text_number: e.target.value })} placeholder="(916) 555-0100" />
            <div className="small muted" style={{ marginTop: 4 }}>The number you text customers from. It shows on the send screen. Sending from it automatically comes later.</div></Field>
          <Field label="Default sales tax %">
            <input className="input" inputMode="decimal" value={f.tax_rate} onChange={(e) => setF({ ...f, tax_rate: e.target.value })} />
            {draftTax === 0 && <div className="small muted" style={{ marginTop: 4 }}>No sales tax. New estimates and invoices start at 0%. You can still set a rate on one estimate or invoice.{STATE_TAX[f.state.toUpperCase()] > 0 ? ` ${STATE_NAMES[f.state.toUpperCase()] ?? f.state}'s base rate is ${STATE_TAX[f.state.toUpperCase()]}% if you charge sales tax — type it here to use it.` : ""}</div>}
          </Field>
          <Field label="State you work in (for the price guide)">
            <select className="select" value={f.state} onChange={(e) => { const ns = e.target.value; const next = taxRateAfterStateChange(f.tax_rate, f.state, ns); setF({ ...f, state: ns, tax_rate: next === draftTax ? f.tax_rate : String(next) }); }}>
              <option value="">Not set</option>
              {Object.entries(STATE_NAMES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Field>
        </div>
        <Field label="Google review link (for Ask for a review)"><input className="input" inputMode="url" value={f.review_url} onChange={(e) => setF({ ...f, review_url: e.target.value })} placeholder="https://g.page/r/your-business/review" /></Field>
        <div className="small muted" style={{ marginTop: -6 }}>In Google Business Profile, choose "Ask for reviews" and copy the link here.</div>
        <Field label="Yelp review link (optional)"><input className="input" inputMode="url" value={f.yelp_url} onChange={(e) => setF({ ...f, yelp_url: e.target.value })} placeholder="https://www.yelp.com/writeareview/biz/your-business" /></Field>
        <div className="small muted" style={{ marginTop: -6 }}>Open your Yelp business page and copy the "Write a review" link. Both links go out together when you ask for a review.</div>
      </div>}


      {tab === "schedule" && <>{allows("booking_rules") ? <HoursCard /> : <UpgradePrompt feature="booking_rules" title="Open hours and booking rules" />}<OnlineBookingCard /><VisitCloseoutCard /><NotifyCard /></>}
      {tab === "emails" && <EmailTemplatesCard />}
      {tab === "documents" && <>{allows("custom_layout") ? <InvoiceLayoutCard /> : <UpgradePrompt feature="custom_layout" title="Invoice layout" />}<InvoiceNumberCard />{allows("purchase_orders") ? <VendorsCard /> : <UpgradePrompt feature="purchase_orders" title="Vendors" />}{allows("custom_layout") ? <LeadFormCard /> : <UpgradePrompt feature="custom_layout" title="Lead form design" />}</>}

      {tab === "access" && hasSupabase && me.isOwner && <RoleAccessCard />}
      {tab === "log" && hasSupabase && me.isOwner && <ActivityLog />}

      {tab === "account" && <>
      <div className="card stack">
        <div className="card-title" style={{ margin: 0 }}>Account</div>
        <div className="small muted">{APP_NAME} · signed in as {email}{store.mode === "demo" && " · demo mode"}</div>
        <div className="row wrap" style={{ gap: 14 }}>
          <a className="small" href={PUBLIC_TERMS_URL} target="_blank" rel="noopener">Terms</a>
          <a className="small" href={PUBLIC_PRIVACY_URL} target="_blank" rel="noopener">Privacy policy</a>
        </div>
        {hasSupabase && me.isOwner && <button className="btn block" onClick={async () => { const { data, error } = await supabase!.functions.invoke("send-test-email"); toast(error ? "Could not send. Deploy the send-test-email function." : data?.ok ? `Sample customer emails sent to ${data.to}` : data?.reason || "Could not send"); }}>Email me samples of customer emails</button>}
        <div className="row wrap">
          <button className="btn grow" onClick={signOut}>Sign out</button>
          {hasSupabase && me.isOwner && <button className="btn danger grow" onClick={() => setDelOpen(true)}>Delete my company</button>}
          {store.mode === "demo" && <button className="btn danger grow" onClick={async () => { if (await ask({ title: "Reset all demo data?", message: "Everything you added in the demo will be removed.", confirmLabel: "Reset", danger: true })) resetDemo(); }}>Reset demo data</button>}
        </div>
      </div>
      <ChangePasswordCard />
      </>}
      {delOpen && <DeleteCompanySheet onClose={() => setDelOpen(false)} />}
    </div>
  );
}

function VisitCloseoutCard() {
  const { business, store, refresh, checklistReady } = useData();
  const toast = useToast();
  const enabled = closeoutEnabled(business);
  const required = business.visit_closeout_required === true;
  async function save(patch: { visit_closeout_enabled?: boolean; visit_closeout_required?: boolean }) {
    try {
      await store.saveBusiness(patch);
      await refresh();
    } catch (e) {
      toast(errMsg(e, "Could not save. Apply the latest database update first."));
    }
  }
  return (
    <div className="card stack">
      <div className="card-title" style={{ margin: 0 }}>End of every job</div>
      <p className="small muted" style={{ margin: 0 }}>When a job is completed, Report Card left is asked only if that job’s checklist builds a Report Card. Care Plan offered is asked only when the customer is not an active member. If neither applies, the job completes without these questions.</p>
      <label className="check-row"><input type="checkbox" checked={enabled} disabled={!checklistReady} onChange={(e) => void save({ visit_closeout_enabled: e.target.checked, visit_closeout_required: e.target.checked ? required : false })} /> Ask the end-of-job questions</label>
      <label className="check-row"><input type="checkbox" checked={enabled && required} disabled={!checklistReady || !enabled} onChange={(e) => void save({ visit_closeout_required: e.target.checked })} /> Require an answer to each question that applies</label>
      {!checklistReady && <div className="small muted">The questions are saved after the latest database update is applied.</div>}
    </div>
  );
}
