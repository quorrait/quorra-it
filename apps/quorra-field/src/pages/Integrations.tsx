import { useEffect, useState, type ReactNode } from "react";
import { Capacitor } from "@capacitor/core";
import { Link, useSearchParams } from "react-router-dom";
import { qboPending } from "../lib/qboSync";
import { useData } from "../lib/app";
import { Field, Icon, PasswordInput, Sheet, useToast } from "../components/ui";
import { hasSupabase, supabase } from "../lib/supabase";
import CalendarSync from "../components/CalendarSync";
import GoogleCalendarCard from "../components/GoogleCalendarCard";
import { errMsg } from "../lib/errors";
import UpgradePrompt from "../components/UpgradePrompt";
import { TapToPayOnboarding } from "../components/TapToPayOnboarding";
import { markTapToPayIntroduce, tapToPayOffer } from "../lib/tapToPay";
import { isManager } from "../lib/access";
import { invokeEdge } from "../lib/edge";
import { integrationCardClass, integrationGated } from "../lib/integrationCard";
import quoIcon from "../assets/quo-icon.png";
import adpIcon from "../assets/adp-icon.svg";
import { adpRows } from "../lib/payrollExport";
import { downloadCsv } from "../lib/csv";

interface Item { id: string; name: string; what: string; color: string; mark: string; live: boolean; slug?: string; cat: string }

/** Set to true to show integrations that are not connected yet. */
const SHOW_COMING_SOON = true;

const ITEMS: Item[] = [
  { id: "stripe", name: "Stripe", what: "Take card and Apple Pay payments. Money goes straight to your bank.", color: "#635bff", mark: "S", live: true, slug: "stripe", cat: "Payments" },
  { id: "qbo", name: "QuickBooks Online", what: "Send customers, invoices and payments to your books.", color: "#2ca01c", mark: "Qb", live: true, slug: "quickbooks", cat: "Accounting" },
  { id: "cal", name: "Phone calendar", what: "See your jobs in Apple, Google or Outlook calendar.", color: "#4285f4", mark: "31", live: true, slug: "googlecalendar", cat: "Scheduling" },
  { id: "gcal", name: "Google Calendar", what: "Write jobs into the Google calendar your team already uses.", color: "#4285f4", mark: "G", live: true, slug: "googlecalendar", cat: "Scheduling" },
  { id: "xero", name: "Xero", what: "Accounting sync for Xero users.", color: "#13b5ea", mark: "X", live: false, slug: "xero", cat: "Accounting" },
  { id: "zapier", name: "Zapier", what: "Connect Quorra Dispatch to thousands of other apps.", color: "#ff4a00", mark: "Z", live: false, slug: "zapier", cat: "Automation" },
  { id: "gads", name: "Google Ads", what: "See which ads bring in leads and paid jobs.", color: "#4285f4", mark: "Ad", live: false, slug: "googleads", cat: "Marketing" },
  { id: "gbp", name: "Google Business Profile", what: "Ask for reviews and answer them from the app.", color: "#4285f4", mark: "G", live: false, slug: "google", cat: "Marketing" },
  { id: "adp", name: "ADP", what: "Export employee hours for ADP payroll.", color: "#d0271d", mark: "ADP", live: false, cat: "Payroll" },
  { id: "gusto", name: "Gusto", what: "Send timesheets to payroll.", color: "#f45d48", mark: "g", live: false, slug: "gusto", cat: "Payroll" },
  { id: "mailchimp", name: "Mailchimp", what: "Add customers to email campaigns.", color: "#ffe01b", mark: "M", live: false, slug: "mailchimp", cat: "Marketing" },
  { id: "sheets", name: "Google Sheets", what: "Export customers, jobs and invoices automatically.", color: "#0f9d58", mark: "Sh", live: false, slug: "googlesheets", cat: "Reporting" },
  { id: "quo", name: "Quo", what: "Text customers from your Quo number and keep their contacts in sync.", color: "#5B4DFF", mark: "Q", live: true, cat: "Texting" },
];

/** Every app Quorra Dispatch connects to, as a grid. Tap a card to connect it. */
export default function Integrations() {
  const { business, invoices, payments, store, refresh, allows, me, can } = useData();
  const toast = useToast();
  const [open, setOpen] = useState<Item | null>(null);
  const [ask, setAsk] = useState(false);
  const [tap, setTap] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [params, setParams] = useSearchParams();

  // Back from Stripe. "done" re-checks the account (Stripe can take a few seconds to confirm), "retry" reopens the Stripe card.
  useEffect(() => {
    const gcal = params.get("gcal");
    if (gcal) {
      setParams((p) => { p.delete("gcal"); return p; }, { replace: true });
      setOpen(ITEMS.find((i) => i.id === "gcal") ?? null);
      toast(gcal === "connected" ? "Google Calendar connected. Pick the calendar to write jobs into." : gcal === "setup" ? "Google Calendar needs server credentials before it can connect." : "Google Calendar connection failed");
      void refresh();
      return;
    }
    const result = params.get("stripe");
    if (!result) return;
    setParams((p) => { p.delete("stripe"); return p; }, { replace: true });
    const stripeItem = ITEMS.find((i) => i.id === "stripe") ?? null;
    if (result === "retry") { setOpen(stripeItem); toast("Stripe setup was not finished. Tap Connect Stripe to pick up where you left off."); return; }
    if (result !== "done") return;
    markTapToPayIntroduce();
    void (async () => {
      for (const wait of [0, 3000, 6000]) {
        if (wait) await new Promise((r) => setTimeout(r, wait));
        try { await refresh(); } catch { /* try again on the next pass */ }
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function run(key: string, fn: () => Promise<void>, done?: string) {
    setBusy(key);
    try { await fn(); await refresh(); if (done) toast(done); } catch (e) { toast(errMsg(e, "Something went wrong. Please try again.")); } finally { setBusy(null); }
  }
  const connected = (id: string) => (id === "stripe" ? business.stripe_connected : id === "qbo" ? business.qbo_connected : id === "quo" ? Boolean(business.quo_connected) : id === "gcal" ? Boolean(business.gcal_connected) : false);

  const integrationsOk = allows("integrations");
  let body: ReactNode = null;
  if (open && integrationGated(open.id) && !integrationsOk) body = <UpgradePrompt feature="integrations" title={open.name} />;
  else if (open?.id === "stripe") body = (
    <div className="stack">
      <p className="small muted">Customers pay invoices by card or Apple and Google Pay, and the money goes straight to your own Stripe account.</p>
      {business.stripe_connected ? <div className="badge good" style={{ alignSelf: "flex-start" }}>Connected</div> : <button className="btn dark" disabled={busy === "stripe"} onClick={() => run("stripe", () => store.stripeConnect())}>{Icon.card} Connect Stripe</button>}
      {tapToPayOffer() === "ready" && <button className="btn block" type="button" onClick={() => setTap(true)}>{Capacitor.getPlatform() === "ios" ? "Set up Tap to Pay on iPhone" : "Set up Tap to Pay"}</button>}
    </div>
  )
  else if (open?.id === "qbo" && !allows("qbo")) body = <UpgradePrompt feature="qbo" title="QuickBooks Online" />
  else if (open?.id === "qbo") body = business.qbo_connected ? (
    <div className="stack">
      <p className="small muted">Linked to <b>{business.qbo_company ?? "your company"}</b>. Sent and paid invoices, their customers and their payments go over automatically.</p>
      <div className="card stack" style={{ background: "#f8fafc" }}>
        <div className="bold">Sync everything now</div>
        <p className="small muted" style={{ margin: 0 }}>A backup. Sends every sent or paid invoice and any payments that have not reached QuickBooks yet.</p>
        <button className="btn" disabled={busy === "qbo-sync"} onClick={() => run("qbo-sync", async () => {
          const todo = qboPending(invoices, payments);
          if (!todo.length) { toast("Everything is already in QuickBooks"); return; }
          let ok = 0, bad = 0, why = "";
          for (const i of todo) { try { await store.qboSyncInvoice(i.id, { action: i.action, hash: i.hash }); ok++; } catch (e) { bad++; why = errMsg(e, ""); } }
          toast(bad ? `Synced ${ok}, ${bad} failed${why ? `: ${why}` : ""}` : `Synced ${ok} invoice${ok === 1 ? "" : "s"} to QuickBooks`);
        })}>{busy === "qbo-sync" ? "Syncing…" : "Sync everything"}</button>
      </div>
      <DepositCard />
      <div className="card stack" style={{ background: "#f8fafc" }}>
        <div className="bold">Bring in my QuickBooks history</div>
        <p className="small muted" style={{ margin: 0 }}>Customers, invoices and payments from the last 12 months, so your earnings numbers include them. It runs automatically when you first connect, and nothing in QuickBooks is changed.</p>
        <button className="btn" disabled={busy === "qbo-import"} onClick={() => run("qbo-import", async () => { const r = await store.qboImport(); toast(`Imported ${r.customers} customers, ${r.invoices} invoices, ${r.payments} payments`); })}>{busy === "qbo-import" ? "Importing…" : "Import now"}</button>
      </div>
      <button className="btn danger" disabled={busy === "qbo"} onClick={() => run("qbo", () => store.qboDisconnect(), "QuickBooks disconnected")}>Disconnect</button>
    </div>
  ) : (
    <div className="stack">
      <p className="small muted">Send customers, invoices and payments to QuickBooks so your books stay current without double entry.</p>
      <button className="btn dark" disabled={busy === "qbo"} onClick={() => run("qbo", () => store.qboConnect(), "QuickBooks connected")}>Connect QuickBooks</button>
    </div>
  )
  else if (open?.id === "cal") body = <CalendarSync />
  else if (open?.id === "gcal") body = <GoogleCalendarCard />
  else if (open?.id === "quo") body = <QuoPanel manager={isManager(me.role)} />;

  const live = ITEMS.filter((i) => i.live), soon = SHOW_COMING_SOON ? ITEMS.filter((i) => !i.live) : [];
  const row = (i: Item) => {
    const locked = integrationGated(i.id) && !integrationsOk;
    const isConnected = connected(i.id) && !locked;
    return (
      <button key={i.id} type="button" className="int-row" onClick={() => setOpen(i)}>
        <span className="int-logo"><Logo item={i} /></span>
        <span className="grow"><span className="int-name">{i.name}</span><span className="int-what">{i.what}</span></span>
        {locked ? <span className="int-cta">{Icon.lock} Enterprise</span> : <span className={`int-cta${isConnected ? " on" : ""}`}>{isConnected ? "Connected" : "Set up"}</span>}
      </button>
    );
  };

  return (
    <div className="stack">
      <Link to="/settings/connections" className="back-link">‹ Settings</Link>
      <div className="page-head"><div><h1 className="page-title">Integrations</h1><p className="page-sub">Connect the apps you already use, so you enter things once.</p></div></div>
      <div className="card flush">
        {live.map(row)}
        {can("import") && <Link to="/import" className="row-link"><span className="grow"><span className="int-name">Import</span><span className="int-what">Bring in customers and jobs from a file</span></span>›</Link>}
        {isManager(me.role) && <Link to="/export" className="row-link"><span className="grow"><span className="int-name">Export</span><span className="int-what">Download your data</span></span>›</Link>}
      </div>
      {soon.length > 0 && (
        <details className="card fold fold-row">
          <summary><span><span className="tt">Coming soon</span><span className="ts">{soon.length} more: {soon.map((i) => i.name).slice(0, 4).join(", ")} and others</span></span></summary>
          <div className="stack">{soon.map((i) => <div key={i.id} className="small"><b>{i.name}</b> <span className="muted">· {i.what}</span></div>)}</div>
        </details>
      )}
      <button className="btn block" style={{ minHeight: 48 }} onClick={() => setAsk(true)}>Request another integration</button>
      {open && body && <Sheet title={open.name} onClose={() => setOpen(null)}>{body}</Sheet>}
      {tap && tapToPayOffer() === "ready" && <Sheet title={Capacitor.getPlatform() === "ios" ? "Tap to Pay on iPhone" : "Tap to Pay"} onClose={() => setTap(false)}><TapToPayOnboarding stripeConnected={Boolean(business.stripe_connected)} address={business.address} canTakePayment={false} canAcceptTerms={isManager(me.role)} onStart={() => setTap(false)} /></Sheet>}
      {ask && <RequestSheet onClose={() => setAsk(false)} />}
    </div>
  );
}

interface QuoNumber { id: string; name: string; phoneNumber: string; formattedNumber: string | null }
interface QuoStatus { connected: boolean; phoneNumber: string | null; phoneNumberId: string | null; numbers?: QuoNumber[] }
interface QuoSyncBatch { synced?: number; failed?: number; done?: boolean; cursor?: string | null; wait?: boolean }
interface QuoSyncStatus { pending?: number; failed?: number }

/** Paste a Quo API key, pick one of that account's numbers, or disconnect. Available on every plan. */
function QuoPanel({ manager }: { manager: boolean }) {
  const { refresh } = useData();
  const toast = useToast();
  const [key, setKey] = useState("");
  const [status, setStatus] = useState<QuoStatus | null>(null);
  const [numbers, setNumbers] = useState<QuoNumber[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [failedSync, setFailedSync] = useState(0);
  const [pendingSync, setPendingSync] = useState(0);

  async function call(action: string, extra?: object) {
    return invokeEdge<QuoStatus>("quo-connect", { action, ...extra });
  }
  function syncCall<T>(action: string, extra?: object) {
    return invokeEdge<T>("quo-sync-contact", { action, ...extra });
  }
  useEffect(() => {
    if (!hasSupabase || !supabase) { setStatus({ connected: false, phoneNumber: null, phoneNumberId: null }); return; }
    void call("status").then(setStatus).catch((e) => setProblem(errMsg(e, "Could not check Quo.")));
  }, []);
  useEffect(() => {
    if (!status?.connected) return;
    void syncCall<QuoSyncStatus>("status").then((r) => { setFailedSync(r.failed ?? 0); setPendingSync(r.pending ?? 0); }).catch(() => { setFailedSync(0); setPendingSync(0); });
  }, [status?.connected]);

  async function run(id: string, fn: () => Promise<void>) {
    setBusy(id); setProblem(null);
    try { await fn(); await refresh(); } catch (e) { setProblem(errMsg(e, "Something went wrong. Please try again.")); } finally { setBusy(null); }
  }

  if (!hasSupabase || !supabase) return <p className="small muted">Quo connects on a live account. This sample does not send texts.</p>;
  if (!manager) return <p className="small muted">Only an owner or manager can connect Quo.{status?.connected && status.phoneNumber ? ` Texts can go out from ${status.phoneNumber}.` : ""}</p>;

  return (
    <div className="stack">
      <p className="small muted">Texts you start ask whether to use this phone or your Quo number. Reminders, booking confirmations, nudges and reschedule texts use the Quo number when it is connected. Adding or editing a customer also creates or updates that person in Quo.</p>
      {problem && <div className="error-banner" style={{ margin: 0 }}>{problem}</div>}
      {status?.connected && status.phoneNumber && !numbers && (
        <div className="stack">
          <div className="badge good" style={{ alignSelf: "flex-start" }}>Connected</div>
          <div>Sending from <b>{status.phoneNumber}</b></div>
          <div className="card stack" style={{ background: "#f8fafc" }}>
            <div className="bold">Customer names in Quo</div>
            <p className="small muted" style={{ margin: 0 }}>Adding or editing a customer updates their first name, last name, phone and email on the matching Quo contact. This sends people already in Quorra.</p>
            {(pendingSync > 0 || failedSync > 0) && <p className="small muted" style={{ margin: 0 }}>{pendingSync > 0 ? `${pendingSync} still waiting to update in Quo. ` : ""}{failedSync > 0 ? `${failedSync} could not be updated. Saving them again tries once more.` : ""}</p>}
            <button className="btn" disabled={busy === "quo-sync"} onClick={() => void run("quo-sync", async () => {
              let cursor: string | null = null;
              let synced = 0;
              let failed = 0;
              let stalls = 0;
              for (let page = 0; page < 400; page++) {
                const batch: QuoSyncBatch = await syncCall<QuoSyncBatch>("backfill", cursor ? { cursor } : {});
                synced += batch.synced ?? 0;
                failed += batch.failed ?? 0;
                if (batch.done) break;
                if (batch.wait) {
                  stalls += 1;
                  if (stalls > 15) break;
                  await new Promise((res) => setTimeout(res, 2000));
                } else stalls = 0;
                const next = typeof batch.cursor === "string" ? batch.cursor : "";
                if (!next || next === cursor) {
                  if (!batch.wait) break;
                } else cursor = next;
              }
              const again = await syncCall<QuoSyncStatus>("status").catch(() => ({ failed: failedSync, pending: pendingSync }));
              setFailedSync(again.failed ?? 0);
              setPendingSync(again.pending ?? 0);
              toast(failed
                ? `Updated ${synced} in Quo. ${failed} could not be updated.`
                : stalls > 15
                  ? `Quo is busy. Updated ${synced}. Try the rest in a minute.`
                  : `Updated ${synced} customer${synced === 1 ? "" : "s"} in Quo`);
            })}>{busy === "quo-sync" ? "Syncing…" : "Sync customers to Quo"}</button>
          </div>
          <button className="btn" disabled={busy === "numbers"} onClick={() => void run("numbers", async () => { const r = await call("numbers"); setNumbers(r.numbers ?? []); })}>{busy === "numbers" ? "Loading…" : "Use a different number"}</button>
          <button className="btn danger" disabled={busy === "off"} onClick={() => void run("off", async () => { await call("disconnect"); setStatus({ connected: false, phoneNumber: null, phoneNumberId: null }); setKey(""); toast("Quo disconnected"); })}>Disconnect</button>
        </div>
      )}
      {numbers && (
        <div className="stack">
          <div className="bold">Which Quo number should texts come from?</div>
          {numbers.length === 0 && <p className="small muted">That Quo account has no phone numbers.</p>}
          {numbers.map((n) => (
            <button key={n.id} className="send-pick" style={{ textAlign: "left" }} disabled={busy === n.id} onClick={() => void run(n.id, async () => {
              const r = await call("select", { phoneNumberId: n.id });
              setStatus({ connected: true, phoneNumber: r.phoneNumber, phoneNumberId: r.phoneNumberId });
              setNumbers(null); setKey("");
              toast("Quo number saved");
            })}>
              <span><b>{n.formattedNumber || n.phoneNumber}</b>{n.name ? <><br /><span className="small muted">{n.name}</span></> : null}</span>
            </button>
          ))}
          <button className="btn" onClick={() => setNumbers(null)}>Back</button>
        </div>
      )}
      {!status?.connected && !numbers && (
        <div className="stack">
          <Field label="Quo API key">
            <PasswordInput data-nodirty value={key} onChange={(e) => setKey(e.target.value)} placeholder="Paste the key from Quo" autoComplete="off" />
          </Field>
          <p className="small muted" style={{ margin: 0 }}>In Quo, open Settings, then API, and create a key. It is saved encrypted and is not shown again.</p>
          <button className="btn dark" disabled={busy === "connect" || !key.trim()} onClick={() => void run("connect", async () => {
            const r = await call("connect", { apiKey: key.trim() });
            setNumbers(r.numbers ?? []);
            setKey("");
          })}>{busy === "connect" ? "Checking…" : "Connect"}</button>
        </div>
      )}
    </div>
  );
}

function Logo({ item }: { item: Item }) {
  const [bad, setBad] = useState(!item.slug);
  if (item.id === "quo") return <img src={quoIcon} alt="Quo" width={36} height={36} />;
  if (item.id === "adp") return <img src={adpIcon} alt="ADP" width={36} height={36} />;
  if (bad) return <span style={{ color: item.color, fontWeight: 800, fontSize: 24 }}>{item.mark}</span>;
  return <img src={`https://cdn.simpleicons.org/${item.slug}`} alt={item.name} width={36} height={36} onError={() => setBad(true)} />;
}

function RequestSheet({ onClose }: { onClose(): void }) {
  const toast = useToast();
  const [app, setApp] = useState("");
  const [what, setWhat] = useState("");
  const [busy, setBusy] = useState(false);
  async function send() {
    if (!app.trim()) return toast("Tell us which app you want");
    setBusy(true);
    try {
      if (hasSupabase && supabase) {
        const { error } = await supabase.functions.invoke("integration-request", { body: { app: app.trim(), what: what.trim() } });
        if (error) throw error;
      }
      toast("Thanks. We got your request");
      onClose();
    } catch (e) { toast(errMsg(e, "Could not send. Please try again.")); } finally { setBusy(false); }
  }
  return (
    <Sheet title="Request an integration" onClose={onClose}>
      <div className="stack">
        <Field label="Which app?"><input className="input" value={app} onChange={(e) => setApp(e.target.value)} placeholder="For example, Jobber or Slack" /></Field>
        <Field label="What should it do?"><textarea className="textarea" rows={4} value={what} onChange={(e) => setWhat(e.target.value)} placeholder="Tell us how you would use it" /></Field>
        <button className="btn primary block" disabled={busy} onClick={() => void send()}>{busy ? "Sending..." : "Send request"}</button>
      </div>
    </Sheet>
  );
}

/** Picks the QuickBooks account that payments from the app are deposited into. */
function DepositCard() {
  const { business, store, refresh } = useData();
  const toast = useToast();
  const [accts, setAccts] = useState<{ id: string; name: string; type: string }[] | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { void store.qboAccounts().then(setAccts).catch(() => setAccts([])); }, [store]);
  async function pick(id: string) {
    const a = accts?.find((x) => x.id === id);
    setBusy(true);
    try { await store.saveBusiness({ qbo_deposit_account: a && a.type !== "undeposited" ? a.id : null, qbo_deposit_name: a && a.type !== "undeposited" ? a.name : null }); await refresh(); toast("Saved. New payments will go there"); }
    catch (e) { toast(errMsg(e, "Could not save. Run the latest database update first.")); } finally { setBusy(false); }
  }
  return (
    <div className="card stack" style={{ background: "#f8fafc" }}>
      <div className="bold">Deposit payments into</div>
      <p className="small muted" style={{ margin: 0 }}>Where QuickBooks records money from payments taken in the app. Pick your bank account to skip the matching step, or leave it on Undeposited Funds and match deposits yourself.</p>
      <select className="select" disabled={busy || !accts} value={business.qbo_deposit_account ?? accts?.find((a) => a.type === "undeposited")?.id ?? ""} onChange={(e) => void pick(e.target.value)}>
        {!accts && <option>Loading accounts…</option>}
        {accts?.length === 0 && <option value="">Undeposited Funds (default)</option>}
        {accts?.map((a) => <option key={a.id} value={a.id}>{a.name}{a.type === "undeposited" ? " (default)" : ""}</option>)}
      </select>
    </div>
  );
}

/** Hours export for ADP. Kept for when the integration is finished. Not opened from the UI. */
function AdpExport() {
  const { team, timeEntries } = useData();
  const toast = useToast();
  const today = new Date();
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const [from, setFrom] = useState(iso(new Date(today.getTime() - 13 * 864e5)));
  const [to, setTo] = useState(iso(today));
  function go() {
    const rows = adpRows(team, timeEntries, from, to);
    if (rows.length < 2) return toast("No finished time entries in those dates");
    downloadCsv(`adp-hours-${from}-to-${to}.csv`, rows);
    toast(`Downloaded ${rows.length - 1} rows`);
  }
  return (
    <div className="stack">
      <p className="small muted">Pick the pay period and download the hours. Then import the file into ADP as a timecard upload.</p>
      <div className="grid2">
        <Field label="From"><input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="To"><input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
      </div>
      <button className="btn dark" onClick={go}>Download hours for ADP</button>
      <p className="small muted" style={{ margin: 0 }}>One row per person per day, with regular and overtime hours. People still clocked in are left out.</p>
    </div>
  );
}
