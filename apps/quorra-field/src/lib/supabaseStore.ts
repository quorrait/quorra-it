import { stripBookingOpsJob, stripBookingOpsLead } from "./bookingOps";
import { brandingChanged } from "./brandAccent";
import { customerWithoutQuoId, setQuoContactWarning } from "./quoSync";
import { normalizeCustomerNames } from "./customerName";
import type { Business, CollectionName, Collections, Customer, Invoice, Job, New, Payment } from "./types";
import { quoConnectedFromRpc } from "./integrationCard";
import type { Store } from "./store";
import { IOS_ACCOUNT_ATTENTION, isIOSNative } from "./platform";
import { supabase } from "./supabase";

const sb = () => {
  if (!supabase) throw new Error("Supabase is not configured");
  return supabase;
};

let writesBlocked = false;

/** Reviewer mode can read and export. Saves go through here, so the screen matches the database. */
export function setStoreWritesBlocked(blocked: boolean) {
  writesBlocked = blocked;
}

function guardWrite() {
  if (writesBlocked) throw new Error(isIOSNative() ? IOS_ACCOUNT_ATTENTION : "This account is view-only until billing is updated. You can still export your data.");
}

async function list<T>(table: string, orderBy: string, ascending = false): Promise<T[]> {
  const { data, error } = await sb().from(table).select("*").order(orderBy, { ascending });
  if (error) throw error;
  return (data ?? []) as T[];
}

async function upsert<T>(table: string, row: object): Promise<T> {
  const { data, error } = await sb().from(table).upsert(row).select().single();
  if (!error) return data as T;
  // Scheduling a job also files a lead. A technician may insert that lead and
  // still not be allowed to read the pipeline. Asking for the new row rolls
  // the write back, so save it once more without reading it.
  if (error.code === "42501") {
    const retry = await sb().from(table).upsert(row);
    if (!retry.error) return row as T;
    throw retry.error;
  }
  throw error;
}

const DEFAULT_BUSINESS: Business = {
  name: "My Business",
  phone: "",
  email: "",
  tax_rate: 0,
  qbo_connected: false,
  qbo_company: null,
  stripe_connected: false,
  logo: null,
};

async function invoke<T>(fn: string, body: object): Promise<T> {
  const { data, error } = await sb().functions.invoke(fn, { body });
  if (error) {
    // Edge Function failures arrive as a generic message; the real reason is in the response body.
    let m = "";
    try { const ctx = (error as { context?: Response }).context; if (ctx) m = (await ctx.json()).error ?? ""; } catch { /* ignore */ }
    throw m ? new Error(m) : error;
  }
  if (data && typeof data === "object" && "error" in data) throw new Error(String((data as { error: unknown }).error));
  return data as T;
}

/** Connected Quo number, if the migration has been applied. Never includes the API key. Re-reads quo_public_status on every business load. */
async function quoStatus(): Promise<Pick<Business, "quo_connected" | "quo_phone_number">> {
  const rpc = await sb().rpc("quo_public_status");
  if (!rpc.error) return quoConnectedFromRpc(rpc.data);
  // The connect action already succeeded through the edge function. Use that status if the SQL function is not in the API cache yet.
  const { data, error } = await sb().functions.invoke("quo-connect", { body: { action: "status" } });
  if (error || !data || typeof data !== "object") return { quo_connected: false, quo_phone_number: "" };
  const body = data as { connected?: unknown; phoneNumber?: unknown };
  const phone = typeof body.phoneNumber === "string" ? body.phoneNumber.trim() : "";
  return { quo_connected: Boolean(body.connected && phone), quo_phone_number: body.connected && phone ? phone : "" };
}

export function createSupabaseStore(): Store {
  return {
    mode: "supabase",

    async getBusiness() {
      const { data, error } = await sb().from("business").select("*").maybeSingle();
      if (error) throw error;
      if (data) return { ...(data as Business), ...(await quoStatus()) };
      // Only profile columns are writable by the client; connection flags come from server functions.
      const { phone, email, tax_rate } = DEFAULT_BUSINESS;
      const { data: u } = await sb().auth.getUser();
      const name = String(u.user?.user_metadata?.business_name || "").trim() || DEFAULT_BUSINESS.name;
      return upsert<Business>("business", { name, phone, email: u.user?.email ?? email, tax_rate });
    },
    async saveBusiness(patch) {
      guardWrite();
      const current = await this.getBusiness();
      // Connection flags are only ever changed by the server-side functions.
      const { qbo_connected: _q, qbo_company: _c, stripe_connected: _s, quo_connected: _qc, quo_phone_number: _qp, feature_overrides: _fo, membership_portal_config_id: _mp, gcal_connected: _g, gcal_calendar_id: _gi, gcal_calendar_name: _gn, ...safe } = patch as Partial<Business> & { membership_portal_config_id?: unknown };
      void _q; void _c; void _s; void _qc; void _qp; void _fo; void _mp; void _g; void _gi; void _gn;
      const { data, error } = await sb()
        .from("business")
        .update({ ...safe })
        .not("owner_id", "is", null)
        .select()
        .single();
      if (error) throw error;
      const saved = data as Business & { stripe_account_id?: string | null };
      const linked = Boolean(saved.stripe_account_id) || saved.stripe_connected || current.stripe_connected;
      // Checkout and invoices read branding from Stripe. A failure must not undo the save.
      if (linked && brandingChanged(current, saved)) {
        try { await invoke("stripe-connect-branding", {}); } catch (e) { console.error("stripe branding", e); }
      }
      return { ...current, ...saved, ...(await quoStatus()) };
    },

    listCustomers: () => list<Customer>("customers", "name", true),
    async saveCustomer(c: New<Customer>) {
      guardWrite();
      const saved = await upsert<Customer>("customers", customerWithoutQuoId(normalizeCustomerNames(c)));
      // Quo learns the name after the save. A failure here does not undo the customer.
      const id = saved?.id;
      if (id) {
        try {
          const result = await invoke<{ ok?: boolean; warning?: string }>("quo-sync-contact", { action: "sync", customerId: id });
          if (result?.warning) setQuoContactWarning(result.warning);
        } catch (e) {
          console.error("quo contact", e);
          setQuoContactWarning("Quo could not be updated. The customer is saved.");
        }
      }
      return saved;
    },

    listJobs: () => list<Job>("jobs", "start_at", true),
    async saveJob(j: New<Job>) {
      guardWrite();
      let prev = "";
      if (j.id) {
        const { data } = await sb().from("jobs").select("assigned_to").eq("id", j.id).maybeSingle();
        prev = String(data?.assigned_to ?? "").trim();
      }
      const saved = await upsert<Job>("jobs", j.id ? stripBookingOpsJob(j as unknown as Record<string, unknown>) : j);
      const next = String(saved.assigned_to ?? "").trim();
      if (next && next !== prev) {
        try { await invoke("job-assigned", { job_id: saved.id }); } catch (e) { console.error("job assigned notice", e); }
      }
      try { await invoke("gcal-sync", { job_id: saved.id, action: saved.status === "canceled" ? "delete" : "upsert" }); } catch (e) { console.error("google calendar", e); }
      return saved;
    },
    async deleteJob(id) {
      guardWrite();
      try { await invoke("gcal-sync", { job_id: id, action: "delete" }); } catch (e) { console.error("google calendar", e); }
      const { error } = await sb().from("jobs").delete().eq("id", id);
      if (error) throw error;
    },

    async deleteCustomer(id) {
      guardWrite();
      const { error } = await sb().from("customers").delete().eq("id", id);
      if (error) throw error;
    },
    async deleteInvoice(id) {
      guardWrite();
      const { error } = await sb().from("invoices").delete().eq("id", id);
      if (error) throw error;
    },
    listInvoices: () => list<Invoice>("invoices", "number", false),
    saveInvoice: (i: New<Invoice>) => { guardWrite(); return upsert<Invoice>("invoices", i); },

    listPayments: () => list<Payment>("payments", "paid_at", false),
    // Manual payments (cash/check). Card payments are recorded by the Stripe webhook.
    async recordPayment(p) {
      guardWrite();
      const { data, error } = await sb().rpc("record_payment", {
        p_invoice_id: p.invoice_id,
        p_amount_cents: p.amount_cents,
        p_method: p.method,
        ...(p.paid_at ? { p_paid_at: p.paid_at } : {}),
      });
      if (error) throw error;
      return data as Payment;
    },

    async listRows<K extends CollectionName>(name: K) {
      const { data, error } = await sb().from(name).select("*");
      if (error) throw error;
      return (data ?? []) as Collections[K][];
    },
    saveRow: <K extends CollectionName>(name: K, row: New<Collections[K]>) => {
      guardWrite();
      const payload = name === "leads" && (row as { id?: string }).id
        ? stripBookingOpsLead(row as unknown as Record<string, unknown>)
        : row;
      return upsert<Collections[K]>(name, payload);
    },
    async deleteRow(name, id) {
      guardWrite();
      const { error } = await sb().from(name).delete().eq("id", id);
      if (error) throw error;
    },

    async createPayLink(invoiceId) {
      guardWrite();
      const { url } = await invoke<{ url: string }>("create-checkout", { invoice_id: invoiceId, origin: location.origin });
      return { url, demo: false };
    },

    async qboConnect() {
      guardWrite();
      const { url } = await invoke<{ url: string }>("qbo-auth-url", { origin: location.origin });
      location.href = url;
    },
    async qboDisconnect() {
      guardWrite();
      const { error } = await sb().rpc("disconnect_qbo");
      if (error) throw error;
    },
    qboAccounts: async () => (await invoke<{ accounts: { id: string; name: string; type: "bank" | "undeposited" }[] }>("qbo-accounts", {})).accounts,
    qboImport: () => { guardWrite(); return invoke<{ customers: number; invoices: number; payments: number }>("qbo-import", {}); },
    qboSyncInvoice: (invoiceId, opts) => { guardWrite(); return invoke<{ qbo_id: string }>("qbo-sync-invoice", { invoice_id: invoiceId, action: opts?.action ?? "sync", hash: opts?.hash }); },

    async stripeConnect() {
      guardWrite();
      const { url } = await invoke<{ url: string }>("stripe-connect-link", { origin: location.origin });
      location.href = url;
    },
  };
}
