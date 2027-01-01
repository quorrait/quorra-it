// Shared helpers for the Edge Functions (Deno runtime).
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { PUBLIC_APP_URL } from "./publicUrl.ts";
import { isOwnerOrManager } from "./roles.ts";

export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

export const env = (name: string) => {
  const v = Deno.env.get(name);
  if (!v) throw new Error(`Missing secret ${name}`);
  return v;
};

/** Service-role client: bypasses RLS. Only use after you've checked who's calling. */
export const admin = (): SupabaseClient =>
  createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });

/** Resolve the signed-in user from the request's JWT. */
export async function requireUser(req: Request) {
  const auth = req.headers.get("Authorization");
  if (!auth) throw new HttpError(401, "Not signed in");
  const client = createClient(env("SUPABASE_URL"), env("SUPABASE_ANON_KEY"), {
    global: { headers: { Authorization: auth } },
    auth: { persistSession: false },
  });
  const { data, error } = await client.auth.getUser();
  if (error || !data.user) throw new HttpError(401, "Not signed in");
  return data.user;
}

/** The business a signed-in person works for: their own, or the one that invited them. A deactivated login cannot act. */
export async function accountOwner(userId: string): Promise<string> {
  const db = admin();
  const withActive = await db.from("account_members").select("owner_id, active").eq("user_id", userId).maybeSingle();
  if (withActive.error) {
    const { data } = await db.from("account_members").select("owner_id").eq("user_id", userId).maybeSingle();
    return (data?.owner_id as string | undefined) ?? userId;
  }
  if (withActive.data && withActive.data.active === false) throw new HttpError(403, "This login is deactivated.");
  return (withActive.data?.owner_id as string | undefined) ?? userId;
}

export class HttpError extends Error {
  constructor(public status: number, message: string, public extra?: Record<string, unknown>) {
    super(message);
  }
}

/** Wrap a handler with CORS + uniform error responses. */
export function handler(fn: (req: Request) => Promise<Response>) {
  Deno.serve(async (req) => {
    if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
    try {
      return await fn(req);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message, ...(e.extra ?? {}) }, e.status);
      console.error(e);
      return json({ error: "Server error" }, 500);
    }
  });
}

/* ---- Invoice math: keep identical to src/lib/money.ts and the SQL invoice_total_cents() ---- */
export interface LineItem {
  description: string;
  qty: number;
  unit_cents: number;
}
function roundRatio(numerator: bigint, scale: bigint): number {
  const neg = numerator < 0n;
  const abs = neg ? -numerator : numerator;
  return Number((neg ? -1n : 1n) * ((abs + scale / 2n) / scale));
}
function scaled(n: number, places: number): bigint {
  if (!Number.isFinite(n)) return 0n;
  const [whole, frac = ""] = Math.abs(n).toFixed(places).split(".");
  return BigInt(whole + (frac + "0".repeat(places)).slice(0, places));
}
export const lineCents = (qty: number, unit: number) => {
  const neg = qty < 0 !== unit < 0;
  return roundRatio((neg ? -1n : 1n) * scaled(qty, 4) * BigInt(Math.trunc(Math.abs(unit))), 10000n);
};
/** Same rule as src/lib/money.ts taxPercent: null, blank, and non-numeric are no tax. 0 is no tax. */
function taxPercent(rate: unknown): number {
  if (rate == null || rate === "") return 0;
  const n = typeof rate === "number" ? rate : Number(String(rate).trim());
  return Number.isFinite(n) ? n : 0;
}
export const invoiceTotalCents = (items: LineItem[], taxRate: number) => {
  const subtotal = items.reduce((s, li) => s + lineCents(Number(li.qty), Number(li.unit_cents)), 0);
  const pct = taxPercent(taxRate);
  const neg = subtotal < 0 !== pct < 0;
  const tax = roundRatio((neg ? -1n : 1n) * BigInt(Math.trunc(Math.abs(subtotal))) * scaled(pct, 2), 10000n);
  return subtotal + tax;
};

/**
 * Where the signed-in app lives (Stripe and QuickBooks return here).
 * Set the secret PUBLIC_APP_URL, or the older APP_URL, to https://quorradispatch.com/app
 * (no trailing slash, no hash). If neither secret is set, that address is used.
 */
export const appUrl = () => (Deno.env.get("PUBLIC_APP_URL") || Deno.env.get("APP_URL") || PUBLIC_APP_URL).replace(/\/$/, "");

/** The account owner's id for billing. The real owner passes. A team login passes only when their role is in `roles` (Owner by default). */
export async function billingOwner(userId: string, roles: readonly string[] = ["Owner"], denied = ""): Promise<string> {
  const { data } = await admin().from("account_members").select("owner_id, team_member_id").eq("user_id", userId).maybeSingle();
  if (!data) return userId;
  const { data: tm } = await admin().from("team_members").select("role").eq("id", data.team_member_id).maybeSingle();
  if (roles.includes(String(tm?.role ?? ""))) return data.owner_id as string;
  throw new HttpError(403, denied || (roles.includes("Manager") ? "Only an owner or manager can connect Stripe" : "Only the account owner can manage billing"));
}

/** The account owner passes. A team login passes only as Owner or Manager. */
export async function assertOwnerOrManager(userId: string, ownerId: string, message: string): Promise<void> {
  let role: string | null = null;
  if (userId !== ownerId) {
    const { data: mem, error } = await admin().from("account_members").select("team_member_id").eq("user_id", userId).maybeSingle();
    if (error) { console.error(error); throw new HttpError(500, "Server error"); }
    const memberId = mem?.team_member_id as string | undefined;
    if (memberId) {
      const { data: tm, error: roleErr } = await admin().from("team_members").select("role").eq("id", memberId).maybeSingle();
      if (roleErr) { console.error(roleErr); throw new HttpError(500, "Server error"); }
      role = typeof tm?.role === "string" ? tm.role : null;
    }
  }
  if (!isOwnerOrManager(userId, ownerId, role)) throw new HttpError(403, message);
}

/** Service-role check of billing_ok_for. Unpaid businesses get 402. */
export async function assertBilling(ownerId: string): Promise<void> {
  const { data, error } = await admin().rpc("billing_ok_for", { p_owner: ownerId });
  if (error) { console.error(error); throw new HttpError(500, "Server error"); }
  if (!data) throw new HttpError(402, "Plan not active");
}

export async function billingActive(ownerId: string): Promise<boolean> {
  const { data, error } = await admin().rpc("billing_ok_for", { p_owner: ownerId });
  if (error) { console.error(error); throw new HttpError(500, "Server error"); }
  return Boolean(data);
}
