import { useHubAdmin } from "../lib/hub";
import AnnouncementBanner from "./AnnouncementBanner";
import TapToPayAwareness from "./TapToPayAwareness";
import FreeTimeNotice from "./FreeTimeNotice";
import Tour from "./Tour";
import { NavLink, Outlet, useNavigate, Link } from "react-router-dom";
import { useEffect } from "react";
import { applyStatusBar } from "../lib/native";
import { Icon, useConfirm } from "./ui";
import NotificationBell from "./NotificationBell";
import PublicFooter from "./PublicFooter";
import { canSaveUnsaved, clearUnsaved, hasUnsaved, saveUnsaved } from "../lib/unsaved";
import { APP_NAME } from "../lib/config";
import { PUBLIC_SITE_URL } from "../lib/publicUrl";
import { useData, useAuth } from "../lib/app";
import { graceDaysLeft, reviewerEndsAt } from "../lib/billingPhase";
import { IOS_ACCOUNT_ATTENTION, isIOSNative } from "../lib/platform";
import { isManager, type Feature } from "../lib/access";
import { showNavItem, sidebarRoleLine } from "../lib/accessGate";
import type { GatedFeature } from "../lib/plans";
import type { ReactNode } from "react";

interface NavItem { to: string; label: string; icon: ReactNode; end?: boolean; f?: Feature; gate?: GatedFeature; manager?: boolean }

/** Top bar only. The side menu keeps the Quorra mark. Blank until the business record loads, so the product logo does not flash first. */
function AppBarBrand({ loading, name, logo }: { loading: boolean; name: string; logo: string | null | undefined }) {
  if (loading) return <div className="appbar-brand" aria-hidden="true"><span className="appbar-brand-slot" /></div>;
  const label = name.trim();
  const mark = (logo ?? "").trim();
  if (!label && !mark) {
    return (
      <div className="appbar-brand">
        <img className="logo-mark" src={`${import.meta.env.BASE_URL}logo-mark-v2.png`} alt="" />
        <span>{APP_NAME}</span>
      </div>
    );
  }
  return (
    <div className="appbar-brand">
      {mark ? <img className="appbar-logo" src={mark} alt={label ? "" : "Business logo"} /> : null}
      {label ? <span title={label}>{label}</span> : null}
    </div>
  );
}

const LINKS: NavItem[] = [
  { to: "/", label: "Home", icon: Icon.home, end: true },
  { f: "calendar", to: "/calendar", label: "Calendar", icon: Icon.cal },
  { f: "jobs", to: "/jobs", label: "Jobs", icon: Icon.jobs },
  { f: "invoices", to: "/invoices", label: "Invoices", icon: Icon.invoice },
];

export const GROUPS: { title: string; links: NavItem[] }[] = [
  { title: "", links: LINKS.slice(0, 2) },
  { title: "Sales", links: [
    { f: "leads", to: "/leads", label: "Leads", icon: Icon.users, end: false },
    { f: "estimates", to: "/estimates", label: "Estimates", icon: Icon.invoice, end: false },
    { f: "pricebook", to: "/pricebook", label: "Price book", icon: Icon.card, end: false },
    { f: "templates", to: "/templates", label: "Templates", icon: Icon.invoice, end: false },
  ] },
  { title: "Work", links: [
    LINKS[2], LINKS[3],
    { f: "plans", gate: "service_plans", to: "/service-plans", label: "Service plans", icon: Icon.cal, end: false },
    { f: "plans", gate: "memberships", to: "/memberships", label: "Memberships", icon: Icon.card, end: false },
    { f: "purchase_orders", gate: "purchase_orders", to: "/purchase-orders", label: "Purchase orders", icon: Icon.jobs, end: false },
  ] },
  { title: "Manage", links: [
    { f: "customers", to: "/customers", label: "Customers", icon: Icon.users, end: false },
    { f: "team", to: "/team", label: "Team", icon: Icon.users, end: false },
    { f: "timesheets", gate: "timesheets", to: "/timesheets", label: "Timesheets", icon: Icon.cal, end: false },
    { f: "reports", gate: "reports", to: "/reports", label: "Reports", icon: Icon.invoice, end: false },
    { f: "import", to: "/import", label: "Import", icon: Icon.send, end: false },
    { f: "settings", to: "/integrations", label: "Integrations", icon: Icon.plug, end: false },
    { f: "settings", to: "/settings", label: "Settings", icon: Icon.gear, end: false },
    { f: "billing", to: "/billing", label: "Billing", icon: Icon.card, end: false },
    { to: "/export", label: "Export", icon: Icon.send, end: false, manager: true },
    { to: "/support", label: "Support", icon: Icon.headset, end: false },
  ] },
];

export default function Layout() {
  const { store, business, error, can, allows, me, viewAs, team, leads, locked, loading, roleReady, phase, subscription, paymentFailed, billingReady, billingError, refresh } = useData();
  const { signOut } = useAuth();
  const nav = useNavigate();
  const ask = useConfirm();
  useEffect(() => { void applyStatusBar("app"); }, []);
  useEffect(() => {
    // Leaving a screen with unsaved changes (tab bar, side menu or any in-app link) asks first.
    const onClick = async (e: MouseEvent) => {
      if (!hasUnsaved() || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey) return;
      const a = (e.target as HTMLElement).closest("a[href]") as HTMLAnchorElement | null;
      if (!a || a.target === "_blank" || a.hasAttribute("download")) return;
      const url = new URL(a.href, location.href);
      if (url.origin !== location.origin) return;
      const dest = url.hash.startsWith("#/") ? url.hash.slice(1) : url.pathname.replace(import.meta.env.BASE_URL.replace(/\/$/, ""), "") + url.search;
      if (dest === (location.hash.startsWith("#/") ? location.hash.slice(1) : location.pathname.replace(import.meta.env.BASE_URL.replace(/\/$/, ""), ""))) return;
      e.preventDefault(); e.stopPropagation();
      const canSave = canSaveUnsaved();
      const leave = await ask({ title: "Leave without saving?", message: "You have changes that are not saved. If you leave now they will be lost.", confirmLabel: "Leave without saving", cancelLabel: canSave ? "Save changes" : "Stay here", danger: true });
      if (leave) { clearUnsaved(); nav(dest || "/"); }
      else if (canSave) { try { await saveUnsaved(); clearUnsaved(); nav(dest || "/"); } catch { /* the save toast already explains; stay here */ } }
    };
    const onUnload = (e: BeforeUnloadEvent) => { if (hasUnsaved()) { e.preventDefault(); e.returnValue = ""; } };
    document.addEventListener("click", onClick, true);
    window.addEventListener("beforeunload", onUnload);
    return () => { document.removeEventListener("click", onClick, true); window.removeEventListener("beforeunload", onUnload); };
  }, [ask, nav]);
  const hubAdmin = useHubAdmin();
  const newLeads = leads.filter((l) => l.stage === "new").length;
  // Wait for the role to load before showing any menu, so the wrong menu never flashes.
  const mine = (l: NavItem) => showNavItem({
    roleReady,
    loading,
    locked,
    managerOnly: Boolean(l.manager),
    isManager: isManager(me.role),
    feature: l.f,
    allowed: l.f ? can(l.f) : true,
  });
  const planLocked = (l: NavItem) => Boolean(l.gate && !allows(l.gate));
  return (
    <div className="shell">
      <aside className="side">
        <div className="side-brand">
          <img className="logo-mark side-logo" src={`${import.meta.env.BASE_URL}logo-mark-v2.png`} alt="" />
          {APP_NAME}
        </div>
        {GROUPS.map((g) => ({ ...g, links: g.links.filter(mine) })).filter((g) => g.links.length).map((g) => (
          <div key={g.title}>
            {g.title && <div className="nav-sec">{g.title}</div>}
            {g.links.map((l) => (
              <NavLink key={l.to} to={l.to} end={l.end} className={({ isActive }) => `side-link${isActive ? " active" : ""}${planLocked(l) ? " locked" : ""}`}>
                {l.icon}
                {l.label}
                {l.to === "/leads" && newLeads > 0 && <span className="nav-badge">{newLeads}</span>}
                {planLocked(l) && <span className="nav-lock" title={isIOSNative() ? "Unavailable" : "Upgrade"}>{Icon.lock}</span>}
              </NavLink>
            ))}
          </div>
        ))}
        {hubAdmin && <NavLink to="/hub" className={({ isActive }) => `side-link${isActive ? " active" : ""}`}>{Icon.gear}Hub</NavLink>}
        {store.mode === "demo" && !isIOSNative() && <a className="side-link" href={PUBLIC_SITE_URL}>‹ Back to website</a>}
        <div className="side-foot">
          <div style={{ color: "#fff", fontWeight: 800, fontSize: 14 }}>{me.name}</div>
          <div>{sidebarRoleLine(roleReady, me.role, me.email)}</div>
          <div style={{ marginTop: 2 }}>{business.name}</div>
          {store.mode === "demo" && (
            <select className="select" style={{ marginTop: 8, height: 34, fontSize: 12 }} value={me.id ?? ""} onChange={(e) => viewAs(e.target.value)} aria-label="View as">
              {team.filter((t) => t.active).map((t) => <option key={t.id} value={t.id}>View as: {t.name} ({t.role})</option>)}
            </select>
          )}
          <button className="side-out" onClick={() => void signOut()}>Sign out</button>
        </div>
      </aside>

      <div className="stage">
        <header className="appbar">
          <AppBarBrand loading={loading} name={business.name} logo={business.logo} />
          <NotificationBell />
        </header>
        <main className="main">
          <AnnouncementBanner />
          {billingError && !billingReady && <div className="notice">Could not load your plan. <button className="btn sm" type="button" onClick={() => void refresh()}>Try again</button></div>}
          {(paymentFailed || phase === "reviewer") && subscription?.status === "past_due" && isIOSNative() && <div className="error-banner">{IOS_ACCOUNT_ATTENTION}</div>}
          {paymentFailed && subscription?.status === "past_due" && !isIOSNative() && <div className="error-banner">Payment failed. You have {graceDaysLeft(subscription?.past_due_since ?? null)} days of full access left, then 30 days to view and export, then the account is deleted. <Link to="/billing">Update billing</Link>.</div>}
          {phase === "reviewer" && subscription?.status === "past_due" && !isIOSNative() && <div className="error-banner">You can view and export your data until {reviewerEndsAt(subscription?.past_due_since ?? null).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}. Then the account and its data will be deleted. Pay to restore full access. <Link to="/billing">Update billing</Link>{isManager(me.role) && <> · <Link to="/export">Export</Link></>}.</div>}
          {error && <div className="error-banner">{error}</div>}
          <Outlet />
          <FreeTimeNotice />
          <TapToPayAwareness />
          <Tour />
          <div className="appfoot"><PublicFooter /></div>
        </main>
      </div>

      <nav className="tabbar" aria-label="Main">
        {LINKS.filter(mine).map((l) => (
          <NavLink key={l.to} to={l.to} end={l.end} className={({ isActive }) => `tab${isActive ? " active" : ""}`}>
            {l.icon}
            {l.label}
          </NavLink>
        ))}
        {!locked && (
          <NavLink to="/more" className={({ isActive }) => `tab${isActive ? " active" : ""}`}>
            {Icon.more}
            More
          </NavLink>
        )}
      </nav>
    </div>
  );
}
