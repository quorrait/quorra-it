import { useEffect, useMemo, useState } from "react";
import { OverlayPortal, useConfirm, useToast } from "../components/ui";
import { errMsg } from "../lib/errors";
import { supabase } from "../lib/supabase";
import { useHubAdmin } from "../lib/hub";

declare const __APP_VERSION__: string;
declare const __BUILT_AT__: string;

interface Row { owner_id: string; name: string; login: string; phone: string; created_at: string | null; last_sign_in: string | null; plan: string; status: string; access?: string; comped: boolean; amount_cents: number; interval: string; period_end: string | null; canceling: boolean; team: number; promo_fix?: boolean; promo_fix_detail?: string | null; comped_until?: string | null; offboarded_at?: string | null }
interface Ticket { id: string; business_name: string; user_email: string; category: string; subject: string; message: string; status: string; created_at: string }
const d = (s: string | null) => (s ? new Date(s).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "-");
const money = (c: number) => `$${(c / 100).toFixed(0)}`;

async function call<T>(body: Record<string, unknown>): Promise<T> {
  if (!supabase) throw new Error("Not connected");
  const { data, error } = await supabase.functions.invoke("hub", { body });
  if (error) { const ctx = (error as { context?: Response }).context; let m = error.message; try { const j = await ctx?.json(); if (j?.error) m = j.error; } catch { /* keep */ } throw new Error(m); }
  return data as T;
}

/** Quorra Dispatch Hub: every business, support requests, and sign in as. Platform admins only. */
export default function Hub() {
  const admin = useHubAdmin();
  const toast = useToast();
  const ask = useConfirm();
  const [compFor, setCompFor] = useState<Row | null>(null);
  const [compDays, setCompDays] = useState("30");
  const [tab, setTab] = useState<"biz" | "support" | "deploy">("biz");
  const [rows, setRows] = useState<Row[]>([]);
  const [tix, setTix] = useState<Ticket[]>([]);
  const [open, setOpen] = useState(0);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState("");
  const [link, setLink] = useState<{ name: string; url: string } | null>(null);

  async function load() {
    try {
      const o = await call<{ rows: Row[]; open_tickets: number }>({ action: "overview" }); setRows(o.rows); setOpen(o.open_tickets);
      const t = await call<{ tickets: Ticket[] }>({ action: "tickets" }); setTix(t.tickets);
    } catch (e) { toast(errMsg(e, "Could not load the Hub.")); }
  }
  useEffect(() => { if (admin) void load(); }, [admin]); // eslint-disable-line react-hooks/exhaustive-deps

  const list = useMemo(() => rows.filter((r) => !q || `${r.name} ${r.login} ${r.plan} ${r.promo_fix ? "promo" : ""}`.toLowerCase().includes(q.toLowerCase())), [rows, q]);
  const stats = useMemo(() => ({ total: rows.length, active: rows.filter((r) => r.status === "active").length, comped: rows.filter((r) => r.comped).length, pastDue: rows.filter((r) => r.status === "past_due").length, promo: rows.filter((r) => r.promo_fix).length }), [rows]);

  async function signInAs(r: Row) {
    setBusy(r.owner_id);
    try {
      const back = `${location.origin}${import.meta.env.BASE_URL}`;
      const j = await call<{ link: string }>({ action: "impersonate", owner_id: r.owner_id, return_to: back });
      setLink({ name: r.name, url: j.link });
    } catch (e) { toast(errMsg(e, "Could not make the link.")); } finally { setBusy(""); }
  }
  async function act(r: Row, body: Record<string, unknown>, done: string) {
    setBusy(r.owner_id);
    try { await call({ ...body, owner_id: r.owner_id }); toast(done); await load(); }
    catch (e) { toast(errMsg(e, "That did not work.")); } finally { setBusy(""); }
  }
  async function saveComp() {
    const r = compFor; const days = Number(compDays);
    if (!r) return;
    if (!Number.isFinite(days) || days < 0 || days > 3650) { toast("Enter 0 to 3650 days."); return; }
    setCompFor(null);
    await act(r, { action: "comp", days }, days === 0 ? "Free time removed." : `Free for ${days} days.`);
  }
  async function offboard(r: Row) {
    if (!(await ask({ title: `Offboard ${r.name}?`, message: "They keep view and export access for 30 days, then the account and its data are deleted. Their Stripe plan is canceled now.", confirmLabel: "Offboard", cancelLabel: "Keep", danger: true }))) return;
    await act(r, { action: "offboard" }, "Offboarding started. 30 days of view and export.");
  }
  async function setStatus(t: Ticket, status: string) {
    try { await call({ action: "ticket_update", id: t.id, status }); setTix(tix.map((x) => (x.id === t.id ? { ...x, status } : x))); setOpen(tix.filter((x) => (x.id === t.id ? status : x.status) === "open").length); }
    catch (e) { toast(errMsg(e, "Could not update.")); }
  }

  if (!admin) return <div className="stack"><h1>Hub</h1><div className="card muted">This page is for Quorra staff only.</div></div>;
  return (
    <div className="stack hub-dispatch">
      <div className="hub-banner"><div className="hub-title">Quorra Dispatch Hub</div><div className="small">Businesses, support and deploys for Dispatch</div></div>
      <div className="grid2 stack-sm">
        <div className="card"><div className="small muted">Businesses</div><b style={{ fontSize: 24 }}>{stats.total}</b></div>
        <div className="card"><div className="small muted">Paying or trialing</div><b style={{ fontSize: 24 }}>{stats.active}</b></div>
        <div className="card"><div className="small muted">Free (comped)</div><b style={{ fontSize: 24 }}>{stats.comped}</b></div>
        <div className="card"><div className="small muted">Open support requests</div><b style={{ fontSize: 24 }}>{open}</b></div>
        <div className="card"><div className="small muted">Launch promos to fix</div><b style={{ fontSize: 24 }}>{stats.promo}</b></div>
      </div>
      <div className="chips"><button className={`chip${tab === "biz" ? " on" : ""}`} onClick={() => setTab("biz")}>Businesses</button><button className={`chip${tab === "support" ? " on" : ""}`} onClick={() => setTab("support")}>Support{open ? ` (${open})` : ""}</button><button className={`chip${tab === "deploy" ? " on" : ""}`} onClick={() => setTab("deploy")}>Deploy</button></div>

      {tab === "biz" && (<>
        <input className="input" placeholder="Search business, email or plan" value={q} onChange={(e) => setQ(e.target.value)} />
        {list.map((r) => (
          <div key={r.owner_id} className="card stack">
            <div className="row between wrap"><b>{r.name}</b><span className={`badge ${r.access === "grace" || r.access === "reviewer" || r.access === "closed" || r.status === "past_due" ? "bad" : r.status === "active" ? "good" : ""}`}>{r.comped ? "Free" : (r.access || r.status)}{r.canceling && r.access === "active, canceling" ? "" : r.canceling ? ", canceling" : ""}</span></div>
            {r.promo_fix && <div className="badge bad" style={{ alignSelf: "flex-start" }}>Launch promo needs a fix</div>}
            {r.promo_fix && r.promo_fix_detail && <div className="small">{r.promo_fix_detail}</div>}
            <div className="small muted">{r.login} · {r.phone || "no phone"}</div>
            <div className="small">{r.plan}{r.comped ? "" : ` · ${money(r.amount_cents)}/${r.interval === "year" ? "yr" : "mo"}`} · {r.team} login{r.team === 1 ? "" : "s"} · joined {d(r.created_at)} · last seen {d(r.last_sign_in)}{r.period_end ? ` · renews ${d(r.period_end)}` : ""}</div>
            {r.comped && r.comped_until && <div className="small">Free until {d(r.comped_until)}</div>}
            {r.offboarded_at && <div className="small">Offboarding since {d(r.offboarded_at)}. Deleted {d(new Date(new Date(r.offboarded_at).getTime() + 30 * 86400000).toISOString())}.</div>}
            <div className="row wrap" style={{ gap: 8 }}>
              <button className="btn sm" disabled={busy === r.owner_id} onClick={() => void signInAs(r)}>{busy === r.owner_id ? "One moment..." : "Sign in as this user"}</button>
              {!r.offboarded_at && <button className="btn sm" disabled={busy === r.owner_id} onClick={() => { setCompDays("30"); setCompFor(r); }}>{r.comped ? "Change free time" : "Add free time"}</button>}
              {!r.offboarded_at && <button className="btn sm" disabled={busy === r.owner_id} onClick={() => void offboard(r)}>Offboard</button>}
              {r.offboarded_at && <button className="btn sm" disabled={busy === r.owner_id} onClick={() => void act(r, { action: "undo_offboard" }, "Offboarding undone.")}>Undo offboarding</button>}
            </div>
          </div>
        ))}
        {!list.length && <div className="card muted">No businesses found.</div>}
      </>)}

      {tab === "support" && (<>
        {tix.map((t) => (
          <div key={t.id} className="card stack">
            <div className="row between wrap"><b>{t.subject}</b><span className={`badge ${t.status === "open" ? "blue" : "good"}`}>{t.status}</span></div>
            <div className="small muted">{t.business_name} · {t.user_email} · {t.category} · {d(t.created_at)}</div>
            <div style={{ whiteSpace: "pre-wrap" }}>{t.message}</div>
            <div className="row wrap" style={{ gap: 8 }}>
              <a className="btn sm" href={`mailto:${t.user_email}?subject=${encodeURIComponent("Re: " + t.subject)}`}>Reply by email</a>
              <button className="btn sm" onClick={() => void setStatus(t, t.status === "open" ? "resolved" : "open")}>{t.status === "open" ? "Mark resolved" : "Reopen"}</button>
              {(() => { const r = rows.find((x) => x.login === t.user_email); return r ? <button className="btn sm" onClick={() => void signInAs(r)}>Sign in as them</button> : null; })()}
            </div>
          </div>
        ))}
        {!tix.length && <div className="card muted">No support requests yet.</div>}
      </>)}

      {tab === "deploy" && (
        <div className="card stack">
          <b>Quorra Dispatch deploy</b>
          <div className="small muted">This is separate from TrueFlow.</div>
          <div className="row between"><span>Version</span><b>{__APP_VERSION__}</b></div>
          <div className="row between"><span>Built</span><b>{new Date(__BUILT_AT__).toLocaleString("en-US")}</b></div>
          <div className="small muted">Web: run build-for-pages.sh and push. Database: run new files in supabase/migrations. Functions to redeploy after this update: hub, billing-webhook, account-lifecycle.</div>
        </div>
      )}

      {compFor && (
        <OverlayPortal>
        <div className="overlay" onClick={() => setCompFor(null)}>
          <div className="sheet stack" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-head"><h2>Free time for {compFor.name}</h2></div>
            <p className="small muted" style={{ margin: 0 }}>They are not charged during this time. Enter 0 to remove free time.</p>
            <div className="chips">{[30, 60, 90, 180, 365].map((n) => <button key={n} className={`chip${compDays === String(n) ? " on" : ""}`} onClick={() => setCompDays(String(n))}>{n} days</button>)}</div>
            <input className="input" type="number" min={0} max={3650} value={compDays} onChange={(e) => setCompDays(e.target.value)} aria-label="Days" />
            <button className="btn primary block" onClick={() => void saveComp()}>Save</button>
            <button className="btn block" onClick={() => setCompFor(null)}>Cancel</button>
          </div>
        </div>
        </OverlayPortal>
      )}

      {link && (
        <OverlayPortal>
        <div className="overlay" onClick={() => setLink(null)}>
          <div className="sheet stack" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-head"><h2>Sign in as {link.name}</h2></div>
            <p className="small muted" style={{ margin: 0 }}>This one-time link signs you in as the owner. Best: copy it and open it in a private window so your own login stays put. Opening it here replaces your login in this browser. If that owner is already signed in on 5 devices, the one used least recently is signed out. Every use is logged.</p>
            <button className="btn primary block" onClick={() => { void navigator.clipboard?.writeText(link.url); toast("Link copied. Paste it in a private window."); }}>Copy link</button>
            <a className="btn block" href={link.url}>Open here instead</a>
            <button className="btn block" onClick={() => setLink(null)}>Close</button>
          </div>
        </div>
        </OverlayPortal>
      )}
    </div>
  );
}
