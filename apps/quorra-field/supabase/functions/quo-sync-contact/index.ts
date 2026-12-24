// Push a customer's name, phone and email to Quo. Signed-in staff (leave Verify JWT ON).
// The API key stays in business_quo. This function never returns it.
// action "sync" is one customer, called after a save. A Quo failure is logged and queued.
// action "backfill" walks the customers in small batches (owner or manager).
// action "status" is how many are waiting or could not be updated.
// Saving the customer does not wait on this. Run 0077_quo_contacts.sql and
// 0088_customer_names_private_notes_payment_date.sql before deploying.
import { accountOwner, assertBilling, assertOwnerOrManager, handler, HttpError, json, requireUser } from "../_shared/util.ts";
import { featureOn } from "../_shared/plan.ts";
import { quoForSending } from "../_shared/quo.ts";
import { createQuoClient } from "../_shared/quoContact.ts";
import {
  backfillQuoContacts,
  claimSync,
  drainQuoContacts,
  quoSyncStatus,
  releaseSync,
  syncOneCustomer,
} from "../_shared/quoSyncRun.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

handler(async (req) => {
  if (req.method !== "POST") throw new HttpError(405, "POST only");
  const user = await requireUser(req);
  const owner = await accountOwner(user.id);
  const body = await req.json().catch(() => null);
  const action = typeof body?.action === "string" ? body.action : "";
  if (!(await featureOn(owner, "integrations"))) return json({ ok: true, skipped: "plan" });

  if (action === "status") return json(await quoSyncStatus(owner));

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
      return json(await backfillQuoContacts(owner, client, cursor));
    }
    if (action === "sync") {
      const customerId = typeof body?.customerId === "string" ? body.customerId.trim() : "";
      if (UUID.test(customerId)) {
        const outcome = await syncOneCustomer(owner, client, customerId);
        await drainQuoContacts(owner, client);
        if (outcome === "failed" || outcome === "wait") {
          return json({ ok: true, warning: "Quo could not be updated. The customer is saved." });
        }
      }
      return json({ ok: true });
    }
    throw new HttpError(400, "Unknown action");
  } finally {
    await releaseSync(owner);
  }
});

async function billingOk(owner: string): Promise<boolean> {
  try {
    await assertBilling(owner);
    return true;
  } catch (e) {
    if (e instanceof HttpError && e.status === 402) return false;
    throw e;
  }
}
