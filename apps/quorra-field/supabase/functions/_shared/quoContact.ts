// Quo contacts for API version 2026-03-30. Phone numbers and emails are contact
// properties, not fields on the contact itself. No Deno imports, so the app tests can run this file.
//
// POST   /contacts                                         https://www.quo.com/docs/2026-03-30/contacts/create-a-contact
// PATCH  /contacts/{contactId}                             https://www.quo.com/docs/2026-03-30/contacts/update-a-contact-by-id
// GET    /contacts?externalId&source                       https://www.quo.com/docs/2026-03-30/contacts/list-contacts
// GET    /contacts/search?phoneNumber&include=properties   https://www.quo.com/docs/2026-03-30/contacts/search-contacts
// GET    /contacts/{contactId}/properties                  https://www.quo.com/docs/2026-03-30/contact-properties/list-contact-properties
// POST   /contacts/{contactId}/properties                  https://www.quo.com/docs/2026-03-30/contact-properties/create-a-contact-property
// PATCH  /contacts/{contactId}/properties/{propertyId}     https://www.quo.com/docs/2026-03-30/contact-properties/update-a-contact-property
// DELETE /contacts/{contactId}/properties/{propertyId}     https://www.quo.com/docs/2026-03-30/contact-properties/delete-a-contact-property
// Each API key may make 10 requests per second.            https://www.quo.com/docs/2026-03-30/rate-limits
import { isE164, toE164 } from "./smsRoute.ts";

export const QUO_API = "https://api.quo.com";
export const QUO_VERSION = "2026-03-30";
/** Label stored on contacts we create, so a later lookup can find them. */
export const QUO_SOURCE = "quorra";
/** Stay under the documented 10 requests/second so texting on the same key still has room. */
export const QUO_REQUEST_GAP_MS = 125;
export const QUO_SYNC_BATCH = 8;
/** Extra queued customers one save will finish after its own, paced under the rate limit. */
export const QUO_DRAIN_LIMIT = 20;
export const QUO_MAX_ATTEMPTS = 8;
/** Older list-contacts docs cap externalId at 75 characters. A customer id fits. */
const EXTERNAL_ID_MAX = 75;

const COMPANY = /\b(llc|l\.l\.c|inc|incorporated|corp|corporation|co|company|ltd|limited|llp|plc)\b/i;

export interface QuoCustomerInput {
  id: string;
  name: string;
  firstName?: string | null;
  lastName?: string | null;
  company?: string | null;
  phone: string;
  email: string;
  quoContactId: string | null;
}

export interface QuoProp {
  id: string;
  type: string;
  value: string;
}

export type QuoPropOp =
  | { op: "create"; type: "phone-number" | "email"; name: string; value: string }
  | { op: "patch"; id: string; value: string }
  | { op: "delete"; id: string };

export interface QuoReply {
  status: number;
  json: unknown;
  text: string;
}

export interface QuoClient {
  readonly rateLimited: boolean;
  request(method: string, path: string, body?: unknown): Promise<QuoReply>;
}

export type SyncResult =
  | { ok: true; contactId: string }
  | { ok: false; contactId: string | null; reason: string; retryable: boolean; rateLimited?: boolean };

export interface QuoClientOptions {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  gapMs?: number;
  random?: () => number;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function clip(value: string, max: number): string {
  return value.length <= max ? value : value.slice(0, max);
}

/** First and last name, or the whole name as the company when it reads as a business. */
export function quoContactFields(
  name: string,
  firstName?: string | null,
  lastName?: string | null,
  company?: string | null,
): { firstName: string; lastName: string | null; company: string | null } {
  const given = String(firstName ?? "").trim();
  const family = String(lastName ?? "").trim();
  const firm = String(company ?? "").trim();
  const trimmed = name.trim().replace(/\s+/g, " ");
  if (given || family) {
    const label = firm || (COMPANY.test(trimmed) ? trimmed : "");
    return {
      firstName: clip(given || family, 200),
      lastName: given && family ? clip(family, 200) : null,
      company: label ? clip(label, 200) : null,
    };
  }
  if (!trimmed) return { firstName: "", lastName: null, company: firm ? clip(firm, 200) : null };
  if (COMPANY.test(trimmed) || firm) {
    const label = clip(firm || trimmed, 200);
    return { firstName: clip(trimmed || label, 200), lastName: null, company: label };
  }
  const parts = trimmed.split(" ");
  if (parts.length === 1) return { firstName: clip(parts[0], 200), lastName: null, company: null };
  return { firstName: clip(parts[0], 200), lastName: clip(parts.slice(1).join(" "), 200), company: null };
}

export function quoContactBody(
  name: string,
  externalId: string | null,
  firstName?: string | null,
  lastName?: string | null,
  company?: string | null,
): Record<string, string | null> {
  const fields = quoContactFields(name, firstName, lastName, company);
  const body: Record<string, string | null> = {
    firstName: fields.firstName,
    lastName: fields.lastName,
    company: fields.company,
  };
  if (externalId) {
    body.externalId = externalId;
    body.source = QUO_SOURCE;
  }
  return body;
}

function contactBody(customer: QuoCustomerInput, externalId: string | null): Record<string, string | null> {
  return quoContactBody(customer.name, externalId, customer.firstName, customer.lastName, customer.company);
}

export function quoExternalId(customerId: string): string {
  const id = customerId.trim();
  return id.length <= EXTERNAL_ID_MAX ? id : id.slice(0, EXTERNAL_ID_MAX);
}

export function quoPhone(raw: string): string | null {
  const phone = toE164(String(raw ?? "").trim());
  return isE164(phone) ? phone : null;
}

export function quoEmail(raw: string): string | null {
  const email = String(raw ?? "").trim();
  if (!email || email.length > 200) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  return email;
}

export function quoContactId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const id = value.trim();
  if (!id || id.length > 200 || /\s/.test(id)) return null;
  return id;
}

/** How long to wait before the queue tries a failed customer again. */
export function quoRetryDelayMs(attempts: number): number {
  const n = Math.min(QUO_MAX_ATTEMPTS, Math.max(1, Math.floor(attempts)));
  return Math.min(60 * 60 * 1000, 30_000 * 2 ** (n - 1));
}

export function quoContactReason(status: number, raw: string): string {
  if (status === 0) return "Could not reach Quo. We'll try again.";
  if (status === 429) return "Quo is busy. We'll try again.";
  if (status === 401 || status === 403) return "Quo rejected the API key. Reconnect Quo under Integrations.";
  let title = "";
  let message = "";
  try {
    const parsed = JSON.parse(raw) as { title?: unknown; message?: unknown };
    title = typeof parsed.title === "string" ? parsed.title : "";
    message = typeof parsed.message === "string" ? parsed.message : "";
  } catch {
    message = raw.replace(/\s+/g, " ").trim();
  }
  const detail = (message || title || "Quo could not save the contact").replace(/\s+/g, " ").trim().slice(0, 180);
  return `Quo could not save this contact. ${detail}`;
}

/**
 * One phone and one email. A matching value is left alone. A single existing
 * value is updated. Several unmatched values are left alone and a new one is
 * added, so a number someone typed in Quo is not overwritten. Clearing the
 * field removes it only when Quo has just one of that kind.
 */
export function quoPropertyOps(props: QuoProp[], phone: string | null, email: string | null): QuoPropOp[] {
  const ops: QuoPropOp[] = [];
  const phoneOp = fieldOp(props.filter((p) => p.type === "phone-number"), phone, false);
  if (phoneOp?.op === "create") ops.push({ op: "create", type: "phone-number", name: "Phone", value: phoneOp.value });
  else if (phoneOp) ops.push(phoneOp);
  const emailOp = fieldOp(props.filter((p) => p.type === "email"), email, true);
  if (emailOp?.op === "create") ops.push({ op: "create", type: "email", name: "Email", value: emailOp.value });
  else if (emailOp) ops.push(emailOp);
  return ops;
}

function fieldOp(
  existing: QuoProp[],
  want: string | null,
  email: boolean,
): { op: "create"; value: string } | { op: "patch"; id: string; value: string } | { op: "delete"; id: string } | null {
  const same = (value: string) => email
    ? value.trim().toLowerCase() === (want ?? "").trim().toLowerCase()
    : value === want;
  if (!want) {
    if (existing.length === 1 && existing[0].id) return { op: "delete", id: existing[0].id };
    return null;
  }
  if (existing.some((p) => same(p.value))) return null;
  if (existing.length === 1 && existing[0].id) return { op: "patch", id: existing[0].id, value: want };
  return { op: "create", value: want };
}

export interface PhoneHit {
  id: string;
  externalId: string | null;
  /** null when the response did not include properties. */
  phones: string[] | null;
}

/**
 * Use the one contact that already has this phone, unless another system owns
 * it (a different externalId) or more than one contact matches.
 */
export function choosePhoneMatch(hits: PhoneHit[], externalId: string, phone: string): { id: string; setExternalId: boolean } | null {
  const usable = hits.filter((h) => h.id);
  const listed = usable.filter((h) => h.phones !== null);
  const pool = listed.length
    ? listed.filter((h) => (h.phones ?? []).includes(phone))
    : usable.length === 1 ? usable : [];
  if (pool.length !== 1) return null;
  const hit = pool[0];
  if (hit.externalId && hit.externalId !== externalId) return null;
  return { id: hit.id, setExternalId: hit.externalId !== externalId };
}

export function createQuoClient(apiKey: string, opts: QuoClientOptions = {}): QuoClient {
  const fetchImpl = opts.fetch ?? fetch;
  const wait = opts.sleep ?? sleep;
  const now = opts.now ?? Date.now;
  const gapMs = opts.gapMs ?? QUO_REQUEST_GAP_MS;
  const random = opts.random ?? Math.random;
  let nextAt = 0;
  let blocked = false;

  async function pace() {
    const t = now();
    const delay = Math.max(0, nextAt - t);
    nextAt = Math.max(nextAt, t) + gapMs;
    if (delay > 0) await wait(delay);
  }

  return {
    get rateLimited() {
      return blocked;
    },
    async request(method, path, body) {
      if (blocked) return { status: 429, json: null, text: "" };
      const url = new URL(path, QUO_API);
      let delay = 1000;
      for (let attempt = 0; attempt < 4; attempt++) {
        await pace();
        let response: Response;
        try {
          response = await fetchImpl(url, {
            method,
            headers: {
              Authorization: apiKey,
              "Quo-Api-Version": QUO_VERSION,
              "Content-Type": "application/json",
            },
            body: body === undefined ? undefined : JSON.stringify(body),
          });
        } catch {
          return { status: 0, json: null, text: "" };
        }
        const text = await response.text();
        let json: unknown = null;
        try { json = text ? JSON.parse(text) : null; } catch { json = null; }
        if (response.status !== 429) return { status: response.status, json, text };
        if (attempt === 3) {
          blocked = true;
          return { status: 429, json, text };
        }
        await wait(delay + Math.floor(random() * 250));
        delay *= 2;
      }
      blocked = true;
      return { status: 429, json: null, text: "" };
    },
  };
}

function okStatus(status: number): boolean {
  return status >= 200 && status < 300;
}

function dataObject(json: unknown): Record<string, unknown> | null {
  if (!json || typeof json !== "object") return null;
  const data = (json as { data?: unknown }).data;
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  return data as Record<string, unknown>;
}

function dataList(json: unknown): Record<string, unknown>[] {
  if (!json || typeof json !== "object") return [];
  const data = (json as { data?: unknown }).data;
  if (!Array.isArray(data)) return [];
  return data.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object");
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function fail(reason: string, contactId: string | null, retryable: boolean, rateLimited = false): SyncResult {
  return { ok: false, contactId, reason, retryable, rateLimited: rateLimited || undefined };
}

function rateFail(contactId: string | null): SyncResult {
  return fail("Quo is busy. We'll try again.", contactId, true, true);
}

async function readProps(client: QuoClient, contactId: string): Promise<{ ok: true; props: QuoProp[] } | { ok: false; reply: QuoReply }> {
  const props: QuoProp[] = [];
  let after: string | null = null;
  for (let page = 0; page < 4; page++) {
    const query = new URLSearchParams({ limit: "50" });
    if (after) query.set("after", after);
    const reply = await client.request("GET", `/contacts/${encodeURIComponent(contactId)}/properties?${query}`);
    if (client.rateLimited || reply.status === 429) return { ok: false, reply };
    if (reply.status === 404) return { ok: false, reply };
    if (!okStatus(reply.status)) return { ok: false, reply };
    for (const row of dataList(reply.json)) {
      const id = str(row.id);
      const type = str(row.type);
      const value = typeof row.value === "string" ? row.value : "";
      if (id && type) props.push({ id, type, value });
    }
    const cursor = reply.json && typeof reply.json === "object" ? (reply.json as { nextCursor?: unknown }).nextCursor : null;
    after = typeof cursor === "string" && cursor ? cursor : null;
    if (!after) break;
  }
  return { ok: true, props };
}

function hitsFrom(json: unknown): PhoneHit[] {
  return dataList(json).map((row) => {
    const id = str(row.id) ?? "";
    const externalId = str(row.externalId);
    if (!("properties" in row)) return { id, externalId, phones: null };
    const properties = Array.isArray(row.properties) ? row.properties : [];
    const phones = properties.flatMap((prop) => {
      if (!prop || typeof prop !== "object") return [];
      const type = (prop as { type?: unknown }).type;
      const value = (prop as { value?: unknown }).value;
      return type === "phone-number" && typeof value === "string" ? [value] : [];
    });
    return { id, externalId, phones };
  }).filter((hit) => hit.id);
}

/** Create or update the Quo contact for one customer. Does not throw. */
export async function syncQuoContact(client: QuoClient, customer: QuoCustomerInput): Promise<SyncResult> {
  const fields = quoContactFields(customer.name, customer.firstName, customer.lastName, customer.company);
  if (!fields.firstName) return fail("This customer has no name to send to Quo.", null, false);
  const externalId = quoExternalId(customer.id);
  const phone = quoPhone(customer.phone);
  const email = quoEmail(customer.email);
  let contactId = quoContactId(customer.quoContactId);
  let setExternalId = true;

  if (contactId) {
    const patched = await writeContact(client, "PATCH", `/contacts/${encodeURIComponent(contactId)}`, contactBody(customer, externalId));
    if (patched.status === 404) contactId = null;
    else if (patched.status === 429) return rateFail(contactId);
    else if (!patched.ok) return fail(patched.reason, contactId, true);
  }

  if (!contactId) {
    const found = await findByExternalId(client, externalId, false);
    if (found === "rate") return rateFail(null);
    if (found && typeof found === "object") return fail(found.error, null, true);
    if (typeof found === "string") {
      contactId = found;
      const patched = await writeContact(client, "PATCH", `/contacts/${encodeURIComponent(contactId)}`, contactBody(customer, externalId));
      if (patched.status === 429) return rateFail(contactId);
      if (!patched.ok && patched.status !== 404) return fail(patched.reason, contactId, true);
      if (patched.status === 404) contactId = null;
    }
  }

  if (!contactId && phone) {
    const query = new URLSearchParams({ phoneNumber: phone, include: "properties", limit: "50" });
    const reply = await client.request("GET", `/contacts/search?${query}`);
    if (reply.status === 429 || client.rateLimited) return rateFail(null);
    if (!okStatus(reply.status)) return fail(quoContactReason(reply.status, reply.text), null, true);
    const pick = choosePhoneMatch(hitsFrom(reply.json), externalId, phone);
    if (pick) {
      contactId = pick.id;
      setExternalId = pick.setExternalId;
      const body = contactBody(customer, setExternalId ? externalId : null);
      const patched = await writeContact(client, "PATCH", `/contacts/${encodeURIComponent(contactId)}`, body);
      if (patched.status === 429) return rateFail(contactId);
      if (patched.status === 404) contactId = null;
      else if (!patched.ok) return fail(patched.reason, contactId, true);
    }
  }

  if (!contactId) {
    const created = await writeContact(client, "POST", "/contacts", contactBody(customer, externalId));
    if (created.status === 429) return rateFail(null);
    if (created.status === 409) {
      const found = await findByExternalId(client, externalId, true);
      if (found === "rate") return rateFail(null);
      if (found && typeof found === "object") return fail(found.error, null, true);
      if (typeof found !== "string") return fail("Quo already has this customer but did not return the contact.", null, true);
      contactId = found;
      const patched = await writeContact(client, "PATCH", `/contacts/${encodeURIComponent(contactId)}`, contactBody(customer, externalId));
      if (patched.status === 429) return rateFail(contactId);
      if (!patched.ok) return fail(patched.reason, contactId, true);
    } else if (!created.ok || !created.contactId) {
      return fail(created.reason || "Quo did not return a contact id.", null, true);
    } else {
      contactId = created.contactId;
    }
  }

  if (!contactId) return fail("Quo did not return a contact id.", null, true);
  const listed = await readProps(client, contactId);
  if (!listed.ok) {
    if (listed.reply.status === 429 || client.rateLimited) return rateFail(contactId);
    if (listed.reply.status === 404) return fail("Quo no longer has this contact.", null, true);
    return fail(quoContactReason(listed.reply.status, listed.reply.text), contactId, true);
  }
  for (const op of quoPropertyOps(listed.props, phone, email)) {
    const path = op.op === "create"
      ? `/contacts/${encodeURIComponent(contactId)}/properties`
      : `/contacts/${encodeURIComponent(contactId)}/properties/${encodeURIComponent(op.id)}`;
    const method = op.op === "create" ? "POST" : op.op === "patch" ? "PATCH" : "DELETE";
    const body = op.op === "create" ? { type: op.type, name: op.name, value: op.value } : op.op === "patch" ? { value: op.value } : undefined;
    const reply = await client.request(method, path, body);
    if (reply.status === 429 || client.rateLimited) return rateFail(contactId);
    if (op.op === "delete" && reply.status === 404) continue;
    if (!okStatus(reply.status)) return fail(quoContactReason(reply.status, reply.text), contactId, true);
  }
  return { ok: true, contactId };
}

async function writeContact(
  client: QuoClient,
  method: "POST" | "PATCH",
  path: string,
  body: Record<string, string | null>,
): Promise<{ ok: boolean; status: number; contactId: string | null; reason: string }> {
  const reply = await client.request(method, path, body);
  const contactId = quoContactId(dataObject(reply.json)?.id);
  if (reply.status === 429 || client.rateLimited) return { ok: false, status: 429, contactId, reason: "Quo is busy. We'll try again." };
  if (!okStatus(reply.status)) return { ok: false, status: reply.status, contactId, reason: quoContactReason(reply.status, reply.text) };
  return { ok: true, status: reply.status, contactId, reason: "" };
}

/** `broad` also searches without a source, for a 409 whose contact was stored under another label. */
async function findByExternalId(client: QuoClient, externalId: string, broad: boolean): Promise<string | "rate" | { error: string } | null> {
  const sources: (string | null)[] = broad ? [QUO_SOURCE, null] : [QUO_SOURCE];
  let error = "";
  let answered = false;
  for (const source of sources) {
    const query = new URLSearchParams({ externalId, limit: "10" });
    if (source) query.set("source", source);
    const reply = await client.request("GET", `/contacts?${query}`);
    if (reply.status === 429 || client.rateLimited) return "rate";
    if (!okStatus(reply.status)) {
      error = quoContactReason(reply.status, reply.text);
      continue;
    }
    answered = true;
    const hit = dataList(reply.json).map((row) => quoContactId(row.id)).find((id): id is string => Boolean(id));
    if (hit) return hit;
  }
  if (!answered && error) return { error };
  return null;
}
