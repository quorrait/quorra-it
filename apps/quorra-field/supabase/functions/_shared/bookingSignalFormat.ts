// Booking signal payload and SSRF-safe webhook checks. No Deno imports, so tests can run this file.

export type BookingSignalEvent = "booking.created" | "booking.moved" | "booking.canceled";

export interface BookingSignalPayload {
  event: BookingSignalEvent;
  event_id: string;
  occurred_at: string;
  job_id: string;
  customer_name: string;
  customer_phone: string;
  customer_email: string;
  address: string;
  service: string;
  date: string;
  start_time: string;
  arrival_window: string;
  status: string;
}

export interface BookingSignalSource {
  job_id: string;
  customer_name?: string | null;
  customer_phone?: string | null;
  customer_email?: string | null;
  address?: string | null;
  service?: string | null;
  start_at?: string | null;
  arrival_window_end?: string | null;
  status?: string | null;
  tz?: string | null;
}

const BLOCKED_HOSTS = new Set(["localhost", "localhost.localdomain"]);

function ipv4Parts(host: string): number[] | null {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const parts = m.slice(1).map((n) => Number(n));
  if (parts.some((n) => n > 255)) return null;
  return parts;
}

function isPrivateIPv4(parts: number[]): boolean {
  const [a, b] = parts;
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  return false;
}

function expandIPv6(host: string): string | null {
  let h = host.toLowerCase();
  if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1);
  if (!h.includes(":")) return null;
  if (h.includes(".")) {
    const last = h.lastIndexOf(":");
    const v4 = ipv4Parts(h.slice(last + 1));
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    h = `${h.slice(0, last)}:${hi}:${lo}`;
  }
  const halves = h.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  if (left.some((p) => !/^[0-9a-f]{1,4}$/.test(p)) || right.some((p) => !/^[0-9a-f]{1,4}$/.test(p))) return null;
  const fill = 8 - left.length - right.length;
  if (halves.length === 1 && left.length !== 8) return null;
  if (halves.length === 2 && fill < 0) return null;
  const mid = halves.length === 2 ? Array(fill).fill("0") : [];
  return [...left, ...mid, ...right].map((p) => p.padStart(4, "0")).join(":");
}

function isPrivateIPv6(expanded: string): boolean {
  if (expanded === "0000:0000:0000:0000:0000:0000:0000:0001") return true; // ::1
  if (expanded === "0000:0000:0000:0000:0000:0000:0000:0000") return true;
  const first = parseInt(expanded.slice(0, 4), 16);
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10
  // IPv4-mapped :ffff:x.x.x.x
  if (expanded.startsWith("0000:0000:0000:0000:0000:ffff:")) {
    const hi = parseInt(expanded.slice(30, 34), 16);
    const lo = parseInt(expanded.slice(35, 39), 16);
    return isPrivateIPv4([(hi >> 8) & 255, hi & 255, (lo >> 8) & 255, lo & 255]);
  }
  return false;
}

export function stripIpBrackets(hostname: string): string {
  const host = hostname.trim();
  if (host.startsWith("[") && host.endsWith("]") && host.length > 2) return host.slice(1, -1);
  return host;
}

export function isBlockedResolvedIp(value: unknown): boolean {
  const host = stripIpBrackets(String(value ?? "")).trim().toLowerCase().replace(/\.$/, "");
  if (!host) return true;
  const v4 = ipv4Parts(host);
  if (v4) return isPrivateIPv4(v4);
  const v6 = expandIPv6(host);
  if (v6) return isPrivateIPv6(v6);
  return false;
}

function hostIsBlocked(hostname: string): boolean {
  const host = stripIpBrackets(hostname).trim().toLowerCase().replace(/\.$/, "");
  if (!host) return true;
  if (BLOCKED_HOSTS.has(host)) return true;
  if (host.endsWith(".localhost") || host.endsWith(".local") || host === "local") return true;
  if (isBlockedResolvedIp(host)) return true;
  return false;
}

export function webhookHostname(value: unknown): string {
  try {
    return stripIpBrackets(new URL(String(value ?? "").trim()).hostname);
  } catch {
    return "";
  }
}

/** Public HTTPS webhook only. Empty is allowed (the setting is optional). */
export function webhookUrlError(value: unknown): string | null {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "Enter a public https:// webhook URL.";
  }
  if (url.protocol !== "https:") return "Webhook URL must start with https://.";
  if (url.port && url.port !== "443") return "Webhook URL must use the default HTTPS port.";
  if (url.username || url.password) return "Webhook URL cannot include a username or password.";
  if (hostIsBlocked(url.hostname)) return "Webhook URL must be a public HTTPS address.";
  return null;
}

export function isPublicHttpsWebhook(value: unknown): boolean {
  const raw = String(value ?? "").trim();
  return Boolean(raw) && webhookUrlError(raw) === null;
}

export function signalEmailError(value: unknown): string | null {
  const email = String(value ?? "").trim();
  if (!email) return null;
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return "Enter a valid signal email address.";
  return null;
}

function clock(iso: string, tz: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(new Date(iso));
}

function day(iso: string, tz: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "long", month: "long", day: "numeric", year: "numeric" }).format(new Date(iso));
}

export function formatArrivalWindow(startIso: string | null | undefined, endIso: string | null | undefined, tz: string): string {
  if (!startIso || !endIso) return "";
  const startMs = Date.parse(startIso);
  const endMs = Date.parse(endIso);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return "";
  return `${clock(startIso, tz)} – ${clock(endIso, tz)}`;
}

export function buildBookingSignalPayload(
  event: BookingSignalEvent,
  source: BookingSignalSource,
  extra?: { event_id?: string; occurred_at?: string },
): BookingSignalPayload {
  const tz = source.tz || "America/Los_Angeles";
  const start = source.start_at && Number.isFinite(Date.parse(source.start_at)) ? source.start_at : "";
  return {
    event,
    event_id: extra?.event_id || crypto.randomUUID(),
    occurred_at: extra?.occurred_at || new Date().toISOString(),
    job_id: String(source.job_id ?? ""),
    customer_name: String(source.customer_name ?? ""),
    customer_phone: String(source.customer_phone ?? ""),
    customer_email: String(source.customer_email ?? ""),
    address: String(source.address ?? ""),
    service: String(source.service ?? ""),
    date: start ? day(start, tz) : "",
    start_time: start ? clock(start, tz) : "",
    arrival_window: formatArrivalWindow(start, source.arrival_window_end, tz),
    status: String(source.status ?? ""),
  };
}

export function bookingSignalEmailText(payload: BookingSignalPayload): string {
  const lines = [
    `${payload.event}`,
    `Job: ${payload.job_id}`,
    `Customer: ${payload.customer_name}`,
    payload.customer_phone ? `Phone: ${payload.customer_phone}` : "",
    payload.customer_email ? `Email: ${payload.customer_email}` : "",
    payload.address ? `Address: ${payload.address}` : "",
    payload.service ? `Service: ${payload.service}` : "",
    payload.date ? `Date: ${payload.date}` : "",
    payload.start_time ? `Start: ${payload.start_time}` : "",
    payload.arrival_window ? `Arrival window: ${payload.arrival_window}` : "",
    payload.status ? `Status: ${payload.status}` : "",
    `When: ${payload.occurred_at}`,
  ];
  return lines.filter(Boolean).join("\n");
}
