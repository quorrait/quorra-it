import { admin, HttpError } from "./util.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

export function clientIp(req: Request): string {
  const cf = req.headers.get("cf-connecting-ip");
  if (cf) return cf.trim().slice(0, 80);
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim().slice(0, 80);
  return "unknown";
}

export async function sha256Hex(value: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Drop request_limits rows older than a day so the table cannot grow without bound. */
async function pruneRequestLimits(db: ReturnType<typeof admin>): Promise<void> {
  const cutoff = new Date(Date.now() - DAY_MS).toISOString();
  const rpc = await db.rpc("prune_request_limits");
  if (!rpc.error) return;
  const { error } = await db.from("request_limits").delete().lt("created_at", cutoff);
  if (error) console.error("request_limits prune", error);
}

/** Counts recent calls from one key (usually an IP). Needs the request_limits table. */
export async function rateLimit(bucket: string, ip: string, limit: number, windowSeconds: number): Promise<void> {
  const db = admin();
  await pruneRequestLimits(db);
  const since = new Date(Date.now() - windowSeconds * 1000).toISOString();
  const { count, error } = await db.from("request_limits").select("id", { count: "exact", head: true }).eq("bucket", bucket).eq("ip", ip).gte("created_at", since);
  if (error) { console.error(error); throw new HttpError(500, "Server error"); }
  if ((count ?? 0) >= limit) throw new HttpError(429, "Too many requests. Please wait and try again.");
  const { error: ins } = await db.from("request_limits").insert({ bucket, ip });
  if (ins) { console.error(ins); throw new HttpError(500, "Server error"); }
}
