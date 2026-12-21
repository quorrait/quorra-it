// Google Calendar write-back. Tokens live in gcal_connections (no client access).
import { admin, env, HttpError } from "./util.ts";

export const GCAL_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GCAL_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GCAL_SCOPES = "https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.readonly";

export const gcalRedirectUri = () => `${env("SUPABASE_URL")}/functions/v1/gcal-callback`;

export function gcalConfigured(): boolean {
  return Boolean(Deno.env.get("GOOGLE_CLIENT_ID") && Deno.env.get("GOOGLE_CLIENT_SECRET") && Deno.env.get("GOOGLE_STATE_SECRET"));
}

const enc = new TextEncoder();
const b64 = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function hmac(data: string) {
  const key = await crypto.subtle.importKey("raw", enc.encode(env("GOOGLE_STATE_SECRET")), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

export async function signGcalState(userId: string) {
  const payload = `${userId}.${Date.now()}`;
  return `${payload}.${await hmac(payload)}`;
}

export async function verifyGcalState(state: string | null): Promise<string> {
  if (!state) throw new HttpError(400, "Missing state");
  const [userId, ts, sig] = state.split(".");
  if (!userId || !ts || !sig || (await hmac(`${userId}.${ts}`)) !== sig) throw new HttpError(400, "Bad state");
  if (Date.now() - Number(ts) > 15 * 60 * 1000) throw new HttpError(400, "Connection link expired, try again");
  return userId;
}

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
}

async function tokenRequest(params: Record<string, string>): Promise<TokenResponse> {
  const res = await fetch(GCAL_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams(params),
  });
  if (!res.ok) throw new HttpError(502, `Google token error (${res.status})`);
  return await res.json();
}

export const exchangeGcalCode = (code: string) =>
  tokenRequest({
    grant_type: "authorization_code",
    code,
    redirect_uri: gcalRedirectUri(),
    client_id: env("GOOGLE_CLIENT_ID"),
    client_secret: env("GOOGLE_CLIENT_SECRET"),
  });

export async function gcalAccessToken(ownerId: string): Promise<string> {
  const db = admin();
  const { data: c } = await db.from("gcal_connections").select("*").eq("owner_id", ownerId).maybeSingle();
  if (!c) throw new HttpError(400, "Google Calendar is not connected");
  if (new Date(c.expires_at).getTime() - Date.now() > 5 * 60 * 1000) return c.access_token as string;
  let t: TokenResponse;
  try {
    t = await tokenRequest({
      grant_type: "refresh_token",
      refresh_token: c.refresh_token,
      client_id: env("GOOGLE_CLIENT_ID"),
      client_secret: env("GOOGLE_CLIENT_SECRET"),
    });
  } catch {
    await db.from("business").update({ gcal_connected: false }).eq("owner_id", ownerId);
    throw new HttpError(401, "Google Calendar connection expired. Reconnect it in Settings.");
  }
  await db.from("gcal_connections").update({
    access_token: t.access_token,
    expires_at: new Date(Date.now() + t.expires_in * 1000).toISOString(),
    updated_at: new Date().toISOString(),
  }).eq("owner_id", ownerId);
  return t.access_token;
}

async function gcalFetch(token: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`https://www.googleapis.com/calendar/v3${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new HttpError(502, `Google Calendar error (${res.status})`);
  return data;
}

export async function listGcalCalendars(ownerId: string): Promise<{ id: string; name: string; primary: boolean }[]> {
  const token = await gcalAccessToken(ownerId);
  const data = await gcalFetch(token, "GET", "/users/me/calendarList?minAccessRole=writer");
  const items = Array.isArray(data?.items) ? data.items : [];
  return items.map((c: { id?: string; summary?: string; primary?: boolean }) => ({
    id: String(c.id ?? ""),
    name: String(c.summary ?? c.id ?? "Calendar"),
    primary: Boolean(c.primary),
  })).filter((c: { id: string }) => c.id);
}

/** Create, update, or cancel the Google event for one job. No-ops when Calendar is not connected. */
export async function syncJobToGoogle(ownerId: string, jobId: string, action: "upsert" | "delete" = "upsert"): Promise<void> {
  if (!gcalConfigured()) return;
  const db = admin();
  const { data: biz } = await db.from("business").select("gcal_connected,gcal_calendar_id,hours,name").eq("owner_id", ownerId).maybeSingle();
  if (!biz?.gcal_connected || !biz.gcal_calendar_id) return;
  const { data: job } = await db.from("jobs").select("id,title,description,address,status,start_at,end_at,assigned_to,gcal_event_id,customer_id").eq("id", jobId).eq("owner_id", ownerId).maybeSingle();
  const calendarId = encodeURIComponent(biz.gcal_calendar_id);
  let token: string;
  try { token = await gcalAccessToken(ownerId); } catch (e) { console.error("gcal token", e); return; }

  const eventId = typeof job?.gcal_event_id === "string" ? job.gcal_event_id : "";
  const gone = action === "delete" || !job || job.status === "canceled" || !job.start_at;
  if (gone) {
    if (eventId) {
      try { await gcalFetch(token, "DELETE", `/calendars/${calendarId}/events/${encodeURIComponent(eventId)}`); } catch (e) { console.error("gcal delete", e); }
      if (job) await db.from("jobs").update({ gcal_event_id: null }).eq("id", job.id);
    }
    return;
  }

  const { data: cust } = job.customer_id ? await db.from("customers").select("name,phone").eq("id", job.customer_id).maybeSingle() : { data: null };
  const tz = (biz.hours as { tz?: string } | null)?.tz || "America/Los_Angeles";
  const body = {
    summary: job.assigned_to ? `${job.title} · ${job.assigned_to}` : job.title,
    location: job.address || undefined,
    description: [cust?.name ? `Customer: ${cust.name}` : "", cust?.phone ? `Phone: ${cust.phone}` : "", job.assigned_to ? `Assigned to: ${job.assigned_to}` : "", job.description || ""].filter(Boolean).join("\n"),
    start: { dateTime: job.start_at, timeZone: tz },
    end: { dateTime: job.end_at || job.start_at, timeZone: tz },
  };
  try {
    if (eventId) {
      await gcalFetch(token, "PATCH", `/calendars/${calendarId}/events/${encodeURIComponent(eventId)}`, body);
    } else {
      const created = await gcalFetch(token, "POST", `/calendars/${calendarId}/events`, body);
      if (created?.id) await db.from("jobs").update({ gcal_event_id: created.id }).eq("id", job.id);
    }
  } catch (e) {
    console.error("gcal sync", e);
  }
}
