// Puts the contractor's logo and accent color on their connected Stripe account
// (Checkout, the Billing Portal, hosted invoices). No logo: no Stripe call.
// Quorra Dispatch's own mark is never uploaded.
// A Stripe failure is logged and returned as synced: false. Saving a logo and
// connecting Stripe both keep going.
// action "backfill" is platform-admin only. It walks every connected account and
// is safe to run again: an account already on this logo and color is left as it is.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { syncContractorBranding, type BrandingSyncResult } from "../_shared/connectBranding.ts";
import { accountOwner, admin, env, handler, HttpError, json, requireUser } from "../_shared/util.ts";

const COLUMNS = "owner_id, stripe_account_id, logo, doc_settings, email_templates, lead_form";
const BUDGET_MS = 50_000;

handler(async (req) => {
  if (req.method !== "POST") throw new HttpError(405, "POST only");
  const user = await requireUser(req);
  const body = await req.json().catch(() => ({}));
  const db = admin();
  const secret = env("STRIPE_SECRET_KEY");
  if (body?.action === "backfill") {
    await assertPlatformAdmin(req);
    return json(await backfill(db, secret));
  }
  const ownerId = await accountOwner(user.id);
  const { data, error } = await db.from("business").select(COLUMNS).eq("owner_id", ownerId).maybeSingle();
  if (error) throw error;
  const account = String(data?.stripe_account_id ?? "");
  if (!account) return json({ ok: true, synced: false, skipped: "not_connected" });
  const result = await syncContractorBranding(secret, account, data ?? {});
  return json({ ok: true, synced: result.ok && result.status === "updated", skipped: result.status === "updated" ? null : result.status });
});

async function assertPlatformAdmin(req: Request): Promise<void> {
  const asUser = createClient(env("SUPABASE_URL"), env("SUPABASE_ANON_KEY"), {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    auth: { persistSession: false },
  });
  const { data: ok } = await asUser.rpc("is_platform_admin");
  if (!ok) throw new HttpError(403, "Not allowed");
}

async function backfill(db: ReturnType<typeof admin>, secret: string): Promise<Record<string, number | boolean>> {
  const started = Date.now();
  const counts = { updated: 0, unchanged: 0, skipped: 0, failed: 0 };
  let more = false;
  const page = 20;
  for (let from = 0; ; from += page) {
    if (Date.now() - started > BUDGET_MS) {
      more = true;
      break;
    }
    const { data, error } = await db.from("business").select(COLUMNS).not("stripe_account_id", "is", null).order("owner_id").range(from, from + page - 1);
    if (error) throw error;
    const rows = data ?? [];
    for (const row of rows) {
      if (Date.now() - started > BUDGET_MS) {
        more = true;
        break;
      }
      const result: BrandingSyncResult = await syncContractorBranding(secret, String(row.stripe_account_id ?? ""), row);
      if (!result.ok) counts.failed += 1;
      else if (result.status === "updated") counts.updated += 1;
      else if (result.status === "unchanged") counts.unchanged += 1;
      else counts.skipped += 1;
    }
    if (more || rows.length < page) break;
  }
  return { ok: true, ...counts, more };
}
