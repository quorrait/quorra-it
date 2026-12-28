import { useEffect } from "react";
import { Link, Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { applyStatusBar } from "./lib/native";
import { IOS_ACCOUNT_ATTENTION, isIOSNative, isIosBlockedSignupPath } from "./lib/platform";
import { AuthProvider, DataProvider, useAuth } from "./lib/app";
import { exitDemo, leaveDemoForTrial } from "./lib/demoMode";
import { demoMode } from "./lib/supabase";
import { ConfirmProvider, Spinner, ToastProvider } from "./components/ui";
import Layout from "./components/Layout";
import Login from "./pages/Login";
import Contact from "./pages/Contact";
import PublicFooter from "./components/PublicFooter";
import Dashboard from "./pages/Dashboard";
import Calendar from "./pages/Calendar";
import Jobs from "./pages/Jobs";
import JobDetail from "./pages/JobDetail";
import JobChecklist from "./pages/JobChecklist";
import Invoices from "./pages/Invoices";
import InvoiceDetail from "./pages/InvoiceDetail";
import Customers from "./pages/Customers";
import Leads from "./pages/Leads";
import Estimates from "./pages/Estimates";
import EstimateDetail from "./pages/EstimateDetail";
import PriceBook from "./pages/PriceBook";
import ServicePlans from "./pages/ServicePlans";
import Memberships from "./pages/Memberships";
import PurchaseOrders from "./pages/PurchaseOrders";
import Team from "./pages/Team";
import Timesheets from "./pages/Timesheets";
import Reports from "./pages/Reports";
import { useData } from "./lib/app";
import { isManager, ROUTE_FEATURE, type Feature } from "./lib/access";
import { guardDecision } from "./lib/accessGate";
import type { GatedFeature } from "./lib/plans";
import UpgradePrompt from "./components/UpgradePrompt";
import Templates from "./pages/Templates";
import Import from "./pages/Import";
import Plans from "./pages/Plans";
import Start from "./pages/Start";
import Billing from "./pages/Billing";
import Join from "./pages/Join";
import Settings, { More } from "./pages/Settings";
import Account from "./pages/Account";
import Integrations from "./pages/Integrations";
import TapToPaySettings from "./pages/TapToPaySettings";
import Support from "./pages/Support";
import ExportData from "./pages/ExportData";
import Hub from "./pages/Hub";

function BillingPlansRedirect() {
  const { search } = useLocation();
  return <Navigate to={`/billing${search}`} replace />;
}

/** Native iOS has no business signup and no plan picker. Those links open sign-in. */
function IosSignupGate({ path, children }: { path: string; children: JSX.Element }) {
  if (isIOSNative() && isIosBlockedSignupPath(path)) return <Navigate to="/" replace />;
  return children;
}

function Guard({ path, anyOf, children }: { path?: string; anyOf?: Feature[]; children: JSX.Element }) {
  const { can, roleReady } = useData();
  const needed = anyOf ?? (path && ROUTE_FEATURE[path] ? [ROUTE_FEATURE[path]] : []);
  const allowed = needed.length === 0 || needed.some((f) => can(f));
  const decision = guardDecision(roleReady, allowed);
  if (decision === "wait") return <Spinner />;
  if (decision === "allow") return children;
  return <Navigate to="/" replace />;
}

function ManagerGuard({ children }: { children: JSX.Element }) {
  const { me, roleReady } = useData();
  const decision = guardDecision(roleReady, isManager(me.role));
  if (decision === "wait") return <Spinner />;
  if (decision === "allow") return children;
  return <Navigate to="/" replace />;
}

function PlanGate({ feature, children }: { feature: GatedFeature; children: JSX.Element }) {
  const { allows, loading, roleReady } = useData();
  if (!roleReady) return <Spinner />;
  if (loading || allows(feature)) return children;
  return <div className="upgrade-screen"><UpgradePrompt feature={feature} /></div>;
}

function Locked({ children }: { children: JSX.Element }) {
  const { locked, me, loading } = useData();
  if (loading || !locked) return children;
  if (!me.isOwner) return <div className="auth"><div className="auth-card stack"><h1>{isIOSNative() ? "Account" : "Plan not active"}</h1><p className="muted">{isIOSNative() ? IOS_ACCOUNT_ATTENTION : "Your company's Quorra Dispatch plan is not active. Ask the account owner to restart it under Billing."}</p></div></div>;
  return <LockedOwner>{children}</LockedOwner>;
}

/** Owner of a business with no active plan: every screen except Billing sends them to Billing. */
function LockedOwner({ children }: { children: JSX.Element }) {
  const { pathname } = useLocation();
  if (pathname !== "/billing") return <Navigate to="/billing" replace />;
  return children;
}

/** Someone already signed in opens the public signup link. Do not offer them another free trial. */
function AlreadySignedIn() {
  const { email, signOut } = useAuth();
  const nav = useNavigate();
  useEffect(() => { void applyStatusBar("login"); }, []);
  return (
    <div className="auth"><div className="auth-card stack">
      <h1>You are already signed in</h1>
      <p className="muted" style={{ margin: 0 }}>You are signed in as {email}. Sign out if you want to use a different account.</p>
      <Link className="btn primary block" to="/">Go to my dashboard</Link>
      <button className="btn block" onClick={() => { void signOut().then(() => nav("/start", { replace: true })); }}>Sign out</button>
    </div></div>
  );
}

function DemoBanner() {
  return (
    <div className="demo-banner" role="status">
      {!isIOSNative() && <button type="button" onClick={leaveDemoForTrial}>Demo — start free trial</button>}
      <button type="button" className="demo-exit" onClick={exitDemo}>Exit</button>
    </div>
  );
}

function Gate() {
  const { ready, email, recovery } = useAuth();
  useEffect(() => { if (!email || recovery) void applyStatusBar("login"); }, [email, recovery]);
  let body: JSX.Element;
  if (!ready) body = <div className="auth"><Spinner /></div>;
  else if (recovery) body = <Login />;
  else if (!email) body = (
    <div className="pub">
    <Routes>
      <Route path="plans" element={<IosSignupGate path="plans"><Plans /></IosSignupGate>} />
      <Route path="contact" element={<Contact />} />
      <Route path="start" element={<IosSignupGate path="start"><Start /></IosSignupGate>} />
      <Route path="signup" element={<Login />} />
      <Route path="join" element={<Login />} />
      <Route path="*" element={<Login />} />
    </Routes>
    <PublicFooter />
    </div>
  );
  else body = (
    <DataProvider>
      <Locked>
      <Routes>
        <Route path="contact" element={<Contact />} />
        <Route path="start" element={<IosSignupGate path="start"><AlreadySignedIn /></IosSignupGate>} />
        <Route path="signup" element={<Navigate to="/" replace />} />
        <Route element={<Layout />}>
          <Route index element={<Dashboard />} />
          <Route path="calendar" element={<Guard path="/calendar"><Calendar /></Guard>} />
          <Route path="jobs" element={<Guard path="/jobs"><Jobs /></Guard>} />
          <Route path="jobs/:id" element={<Guard anyOf={["jobs", "calendar"]}><JobDetail /></Guard>} />
          <Route path="jobs/:id/checklist" element={<Guard anyOf={["jobs", "calendar"]}><JobChecklist /></Guard>} />
          <Route path="invoices" element={<Guard path="/invoices"><Invoices /></Guard>} />
          <Route path="invoices/:id" element={<Guard path="/invoices"><InvoiceDetail /></Guard>} />
          <Route path="customers" element={<Guard path="/customers"><Customers /></Guard>} />
          <Route path="leads" element={<Guard path="/leads"><Leads /></Guard>} />
          <Route path="estimates" element={<Guard path="/estimates"><Estimates /></Guard>} />
          <Route path="estimates/:id" element={<Guard path="/estimates"><EstimateDetail /></Guard>} />
          <Route path="pricebook" element={<Guard path="/pricebook"><PriceBook /></Guard>} />
          <Route path="templates" element={<Guard path="/templates"><Templates /></Guard>} />
          <Route path="import" element={<Guard path="/import"><Import /></Guard>} />
          <Route path="service-plans" element={<Guard path="/service-plans"><PlanGate feature="service_plans"><ServicePlans /></PlanGate></Guard>} />
          <Route path="memberships" element={<Guard path="/memberships"><PlanGate feature="memberships"><Memberships /></PlanGate></Guard>} />
          <Route path="plans" element={<IosSignupGate path="plans"><BillingPlansRedirect /></IosSignupGate>} />
          <Route path="purchase-orders" element={<Guard path="/purchase-orders"><PlanGate feature="purchase_orders"><PurchaseOrders /></PlanGate></Guard>} />
          <Route path="team" element={<Guard path="/team"><Team /></Guard>} />
          <Route path="timesheets" element={<Guard path="/timesheets"><PlanGate feature="timesheets"><Timesheets /></PlanGate></Guard>} />
          <Route path="reports" element={<Guard path="/reports"><PlanGate feature="reports"><Reports /></PlanGate></Guard>} />
          <Route path="settings" element={<Guard path="/settings"><Settings /></Guard>} />
          <Route path="settings/:section" element={<Guard path="/settings"><Settings /></Guard>} />
          <Route path="account" element={<Account />} />
          <Route path="hub" element={<Hub />} />
          <Route path="support" element={<Support />} />
          <Route path="integrations" element={<Guard path="/integrations"><Integrations /></Guard>} />
          <Route path="tap-to-pay" element={<TapToPaySettings />} />
          <Route path="billing" element={<Guard path="/billing"><Billing /></Guard>} />
          <Route path="export" element={<ManagerGuard><ExportData /></ManagerGuard>} />
          <Route path="join" element={<Join />} />
          <Route path="more" element={<More />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
      </Locked>
    </DataProvider>
  );
  return (
    <div className="app-root">
      {demoMode && <DemoBanner />}
      <div className="app-fill">{body}</div>
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <ToastProvider>
        <ConfirmProvider>
          <Gate />
        </ConfirmProvider>
      </ToastProvider>
    </AuthProvider>
  );
}
