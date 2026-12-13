// Push a customer's name, phone and email to Quo. Signed-in staff (leave Verify JWT ON).
// The API key stays in business_quo. This function never returns it.
// action "sync" is one customer, called after a save. A Quo failure is logged and queued.
// action "backfill" walks the customers in small batches (owner or manager).
// action "status" is how many are waiting or could not be updated.
// Saving the customer does not wait on this. Run 0077_quo_contacts.sql before deploying.
import { accountOwner, admin, assertBilling, assertOwnerOrManager, handler, HttpError, json, requireUser } from "../_shared/util.ts";
import { featureOn } from "../_shared/plan.ts";
import { quoForSending } from "../_shared/quo.ts";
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
} from "../_shared/quoContact.ts";

const NOT_READY = "Quo contact storage is not ready. Run the latest database update, then try again.";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface CustomerRow {
  id: string;
  name: string;
  phone: string;
  email: string;
  quo_contact_id: string | null;
}

handler(async (req) => {
  if (req.method !== "POST") throw new HttpError(405, "POST only");
  const user = await requireUser(req);
  const owner = await accountOwner(user.id);
  const body = await req.json().catch(() => null);
  const action = typeof body?.action === "string" ? body.action : "";
  if (!(await featureOn(owner, "integrations"))) return json({ ok: true, skipped: "plan" });

  if (action === "status") return json(await statusOf(owner));

  if (!(await billingOk(owner))) {
    if (action === "backfill") throw new HttpError(402, "Plan not active");
    return json({ ok: true, skipped: "billing" });
  }

  const ready = await quoForSending(owner);
  if (!ready.ok) {
    if (action === "backfill") {
      throw new HttpError(400, ready.reason ?? "Connect Quo first, then pick a number.");
    }
    return json({ ok: true, skipped: ready.reason ? "key" : "not_connected" });
  }

  if (action !== "backfill" && action !== "sync") throw new HttpError(400, "Unknown action");
  if (action === "backfill") await assertOwnerOrManager(user.id, owner, "Only an owner or manager can sync customers to Quo");

  const client = createQuoClient(ready.apiKey);
  const claimed = await claimSync(owner);
  if (!claimed) {
    if (action === "backfill") {
      const cursor = typeof body?.cursor === "string" && UUID.test(body.cursor) ? body.cursor : null;
      return json({ synced: 0, failed: 0, done: false, cursor, wait: true });
    }
    return json({ ok: true, skipped: "busy" });
  }
  try {
    if (action === "backfill") {
      const cursor = typeof body?.cursor === "string" ? body.cursor : "";
      return json(await backfill(owner, client, cursor));
    }
    if (action === "sync") {
      const customerId = typeof body?.customerId === "string" ? body.customerId.trim() : "";
      if (UUID.test(customerId)) {
        await syncOne(owner, client, customerId);
        await drain(owner, client);
      }
      return json({ ok: true });
    }
    throw new HttpError(400, "Unknown action");
  } finally {
    await releaseSync(owner);
  }
});

/** Only one sync runs per business. A failed claim means another call is already pacing the requests. */
async function claimSync(owner: string): Promise<boolean> {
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

async function releaseSync(owner: string) {
  const { error } = await admin().from("business_quo").update({ contact_sync_until: null }).eq("owner_id", owner);
  if (error) console.error("quo contact release", error);
}

async function billingOk(owner: string): Promise<boolean> {
  try {
    await assertBilling(owner);
    return true;
  } catch (e) {
    if (e instanceof HttpError && e.status === 402) return false;
    throw e;
  }
}

async function statusOf(owner: string) {
  const db = admin();
  const failed = await db.from("quo_contact_sync").select("customer_id", { count: "exact", head: true }).eq("owner_id", owner).not("last_error", "is", null);
  const pending = await db.from("quo_contact_sync").select("customer_id", { count: "exact", head: true }).eq("owner_id", owner).is("last_error", null);
  if (failed.error || pending.error) {
    console.error("quo contact status", failed.error ?? pending.error);
    return { pending: 0, failed: 0 };
  }
  return { pending: pending.count ?? 0, failed: failed.count ?? 0 };
}

async function backfill(owner: string, client: QuoClient, cursor: string) {
  const after = UUID.test(cursor) ? cursor : "";
  let query = admin().from("customers").select("id, name, phone, email, quo_contact_id").eq("owner_id", owner).order("id", { ascending: true }).limit(QUO_SYNC_BATCH);
  if (after) query = query.gt("id", after);
  const { data, error } = await query;
  if (error) {
    console.error("quo contact backfill", error);
    throw new HttpError(500, NOT_READY);
  }
  const rows = (data ?? []) as CustomerRow[];
  let synced = 0;
  let failed = 0;
  let last = after;
  for (const row of rows) {
    if (client.rateLimited) return { synced, failed, done: false, cursor: last || null, wait: true };
    const outcome = await syncOne(owner, client, row.id, row);
    if (outcome === "wait") return { synced, failed, done: false, cursor: last || null, wait: true };
    if (outcome === "synced") synced++;
    if (outcome === "failed") failed++;
    last = row.id;
  }
  return { synced, failed, done: rows.length < QUO_SYNC_BATCH, cursor: last || null, wait: false };
}

async function drain(owner: string, client: QuoClient) {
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
    if (UUID.test(id)) await syncOne(owner, client, id);
  }
}

async function syncOne(owner: string, client: QuoClient, customerId: string, loaded?: CustomerRow): Promise<"synced" | "failed" | "skip" | "wait"> {
  const row = loaded ?? await loadCustomer(owner, customerId);
  if (!row) return "skip";
  if (!String(row.name ?? "").trim()) {
    await admin().from("quo_contact_sync").delete().eq("customer_id", row.id).eq("owner_id", owner);
    return "skip";
  }
  const input: QuoCustomerInput = {
    id: row.id,
    name: row.name ?? "",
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
  const { data, error } = await admin().from("customers").select("id, name, phone, email, quo_contact_id").eq("id", customerId).eq("owner_id", owner).maybeSingle();
  if (error) {
    console.error("quo contact load", error);
    return null;
  }
  return data as CustomerRow | null;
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
