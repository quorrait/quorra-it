// Create or update Quo contacts for one business. The API key stays in business_quo.
import { admin, HttpError } from "./util.ts";
import { featureOn } from "./plan.ts";
import { quoForSending } from "./quo.ts";
import {
  createQuoClient,
  QUO_DRAIN_LIMIT,
  QUO_MAX_ATTEMPTS,
  QUO_SYNC_BATCH,
  quoRetryDelayMs,
  syncQuoContact,
  type QuoClient,
  type QuoCustomerInput,
  type SyncResult,
} from "./quoContact.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CustomerRow {
  id: string;
  name: string;
  first_name?: string | null;
  last_name?: string | null;
  phone: string;
  email: string;
  quo_contact_id: string | null;
}

const CUSTOMER_COLS = "id, name, first_name, last_name, phone, email, quo_contact_id";
const CUSTOMER_COLS_FALLBACK = "id, name, phone, email, quo_contact_id";

export async function claimSync(owner: string): Promise<boolean> {
  const now = new Date().toISOString();
  const until = new Date(Date.now() + 90_000).toISOString();
  const { data, error } = await admin()
    .from("business_quo")
    .update({ contact_sync_until: until })
    .eq("owner_id", owner)
    .or(`contact_sync_until.is.null,contact_sync_until.lt.${now}`)
    .select("owner_id");
  if (error) {
    console.error("quo contact claim", error);
    return true;
  }
  return (data ?? []).length > 0;
}

export async function releaseSync(owner: string) {
  const { error } = await admin().from("business_quo").update({ contact_sync_until: null }).eq("owner_id", owner);
  if (error) console.error("quo contact release", error);
}

export async function quoSyncStatus(owner: string) {
  const db = admin();
  const failed = await db.from("quo_contact_sync").select("customer_id", { count: "exact", head: true }).eq("owner_id", owner).not("last_error", "is", null);
  const pending = await db.from("quo_contact_sync").select("customer_id", { count: "exact", head: true }).eq("owner_id", owner).is("last_error", null);
  if (failed.error || pending.error) {
    console.error("quo contact status", failed.error ?? pending.error);
    return { pending: 0, failed: 0 };
  }
  return { pending: pending.count ?? 0, failed: failed.count ?? 0 };
}

export async function backfillQuoContacts(owner: string, client: QuoClient, cursor: string) {
  const after = UUID.test(cursor) ? cursor : "";
  let query = admin().from("customers").select(CUSTOMER_COLS).eq("owner_id", owner).order("id", { ascending: true }).limit(QUO_SYNC_BATCH);
  if (after) query = query.gt("id", after);
  let { data, error } = await query;
  if (error) {
    let fallback = admin().from("customers").select(CUSTOMER_COLS_FALLBACK).eq("owner_id", owner).order("id", { ascending: true }).limit(QUO_SYNC_BATCH);
    if (after) fallback = fallback.gt("id", after);
    const again = await fallback;
    data = again.data;
    error = again.error;
  }
  if (error) {
    console.error("quo contact backfill", error);
    throw new HttpError(500, "Quo contact storage is not ready. Run the latest database update, then try again.");
  }
  const rows = (data ?? []) as CustomerRow[];
  let synced = 0;
  let failed = 0;
  let last = after;
  for (const row of rows) {
    if (client.rateLimited) return { synced, failed, done: false, cursor: last || null, wait: true };
    const outcome = await syncOneCustomer(owner, client, row.id, row);
    if (outcome === "wait") return { synced, failed, done: false, cursor: last || null, wait: true };
    if (outcome === "synced") synced++;
    if (outcome === "failed") failed++;
    last = row.id;
  }
  return { synced, failed, done: rows.length < QUO_SYNC_BATCH, cursor: last || null, wait: false };
}

export async function drainQuoContacts(owner: string, client: QuoClient) {
  if (client.rateLimited) return;
  const { data, error } = await admin()
    .from("quo_contact_sync")
    .select("customer_id")
    .eq("owner_id", owner)
    .lt("attempts", QUO_MAX_ATTEMPTS)
    .lte("not_before", new Date().toISOString())
    .order("not_before", { ascending: true })
    .limit(QUO_DRAIN_LIMIT);
  if (error) {
    console.error("quo contact drain", error);
    return;
  }
  for (const row of data ?? []) {
    if (client.rateLimited) return;
    const id = typeof row.customer_id === "string" ? row.customer_id : "";
    if (UUID.test(id)) await syncOneCustomer(owner, client, id);
  }
}

export async function syncOneCustomer(owner: string, client: QuoClient, customerId: string, loaded?: CustomerRow): Promise<"synced" | "failed" | "skip" | "wait"> {
  const row = loaded ?? await loadCustomer(owner, customerId);
  if (!row) return "skip";
  if (!String(row.name ?? "").trim() && !String(row.first_name ?? "").trim() && !String(row.last_name ?? "").trim()) {
    await admin().from("quo_contact_sync").delete().eq("customer_id", row.id).eq("owner_id", owner);
    return "skip";
  }
  const input: QuoCustomerInput = {
    id: row.id,
    name: row.name ?? "",
    firstName: row.first_name ?? "",
    lastName: row.last_name ?? "",
    phone: row.phone ?? "",
    email: row.email ?? "",
    quoContactId: row.quo_contact_id,
  };
  let result: SyncResult;
  try {
    result = await syncQuoContact(client, input);
  } catch (e) {
    console.error("quo contact", customerId, e);
    result = { ok: false, contactId: input.quoContactId, reason: "Could not reach Quo. We'll try again.", retryable: true };
  }
  if (result.contactId) await storeContactId(owner, row.id, result.contactId);
  if (result.ok) {
    await admin().from("quo_contact_sync").delete().eq("customer_id", row.id).eq("owner_id", owner);
    return "synced";
  }
  console.error("quo contact", row.id, result.reason);
  await rememberFailure(owner, row.id, result);
  return result.rateLimited ? "wait" : "failed";
}

async function loadCustomer(owner: string, customerId: string): Promise<CustomerRow | null> {
  const first = await admin().from("customers").select(CUSTOMER_COLS).eq("id", customerId).eq("owner_id", owner).maybeSingle();
  if (!first.error) return first.data as CustomerRow | null;
  const fallback = await admin().from("customers").select(CUSTOMER_COLS_FALLBACK).eq("id", customerId).eq("owner_id", owner).maybeSingle();
  if (fallback.error) {
    console.error("quo contact load", first.error ?? fallback.error);
    return null;
  }
  return fallback.data as CustomerRow | null;
}

async function storeContactId(owner: string, customerId: string, contactId: string) {
  const { error } = await admin().from("customers").update({ quo_contact_id: contactId }).eq("id", customerId).eq("owner_id", owner);
  if (error) console.error("quo contact id", customerId, error);
}

async function rememberFailure(owner: string, customerId: string, result: Extract<SyncResult, { ok: false }>) {
  const existing = await admin().from("quo_contact_sync").select("attempts").eq("customer_id", customerId).maybeSingle();
  const prior = existing.error ? 0 : Number(existing.data?.attempts ?? 0);
  const attempts = result.rateLimited
    ? prior
    : result.retryable
      ? Math.min(QUO_MAX_ATTEMPTS, (Number.isFinite(prior) ? prior : 0) + 1)
      : QUO_MAX_ATTEMPTS;
  const { error } = await admin().from("quo_contact_sync").upsert({
    customer_id: customerId,
    owner_id: owner,
    attempts,
    last_error: result.reason.slice(0, 300),
    not_before: new Date(Date.now() + quoRetryDelayMs(Math.max(1, attempts))).toISOString(),
    updated_at: new Date().toISOString(),
  });
  if (error) console.error("quo contact queue", customerId, error);
}

/** Sync one customer after a save or a public booking. Never throws. */
export async function syncCustomerContactQuietly(owner: string, customerId: string): Promise<{ warning?: string; skipped?: string }> {
  try {
    if (!(await featureOn(owner, "integrations"))) return { skipped: "plan" };
    const ready = await quoForSending(owner);
    if (!ready.ok) return { skipped: ready.reason ? "key" : "not_connected" };
    const client = createQuoClient(ready.apiKey);
    const claimed = await claimSync(owner);
    if (!claimed) return { skipped: "busy" };
    try {
      const outcome = await syncOneCustomer(owner, client, customerId);
      await drainQuoContacts(owner, client);
      if (outcome === "failed" || outcome === "wait") {
        const queued = await admin().from("quo_contact_sync").select("last_error").eq("customer_id", customerId).maybeSingle();
        const reason = typeof queued.data?.last_error === "string" ? queued.data.last_error : "Quo could not be updated.";
        return { warning: reason };
      }
      return {};
    } finally {
      await releaseSync(owner);
    }
  } catch (e) {
    console.error("quo contact", customerId, e);
    return { warning: "Customer saved, but Quo could not be updated." };
  }
}
