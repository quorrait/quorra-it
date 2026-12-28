import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { customerWithoutQuoId } from "../src/lib/quoSync.ts";
import {
  choosePhoneMatch,
  createQuoClient,
  quoContactBody,
  quoContactFields,
  quoContactReason,
  quoEmail,
  quoPhone,
  quoPropertyOps,
  quoRetryDelayMs,
  syncQuoContact,
  type QuoClient,
  type QuoReply,
} from "../supabase/functions/_shared/quoContact.ts";

const customerId = "11111111-1111-1111-1111-111111111111";

function reply(status: number, json: unknown): QuoReply {
  return { status, json, text: JSON.stringify(json) };
}

function scripted(replies: QuoReply[]) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const client: QuoClient = {
    rateLimited: false,
    async request(method, path, body) {
      calls.push({ method, path, body });
      return replies[calls.length - 1] ?? reply(500, { message: "no reply" });
    },
  };
  return { client, calls };
}

const jane = {
  id: customerId,
  name: "Jane Doe",
  phone: "(916) 555-0100",
  email: "jane@example.com",
  quoContactId: null as string | null,
};

test("a person's name splits, and a business name stays together", () => {
  assert.deepEqual(quoContactFields("Jane Doe"), { firstName: "Jane", lastName: "Doe", company: null });
  assert.deepEqual(quoContactFields("Pat"), { firstName: "Pat", lastName: null, company: null });
  assert.deepEqual(quoContactFields("  Acme Heating LLC  "), { firstName: "Acme Heating LLC", lastName: null, company: "Acme Heating LLC" });
  assert.deepEqual(quoContactFields("Jane Doe", "Jane", "Doe"), { firstName: "Jane", lastName: "Doe", company: null });
  assert.deepEqual(quoContactFields("Acme Heating LLC", "Pat", "Lee", "Acme Heating LLC"), { firstName: "Pat", lastName: "Lee", company: "Acme Heating LLC" });
  assert.equal(quoContactFields("   ").firstName, "");
  assert.equal(quoPhone("(916) 555-0100"), "+19165550100");
  assert.equal(quoPhone("call me"), null);
  assert.equal(quoEmail(" Jane@Example.com "), "Jane@Example.com");
  assert.equal(quoEmail("not an email"), null);
});

test("phone and email properties are added, updated, or removed without touching extras", () => {
  assert.deepEqual(quoPropertyOps([], "+19165550100", "jane@example.com"), [
    { op: "create", type: "phone-number", name: "Phone", value: "+19165550100" },
    { op: "create", type: "email", name: "Email", value: "jane@example.com" },
  ]);
  assert.deepEqual(
    quoPropertyOps(
      [{ id: "p1", type: "phone-number", value: "+19165550100" }, { id: "e1", type: "email", value: "old@example.com" }],
      "+19165550100",
      "jane@example.com",
    ),
    [{ op: "patch", id: "e1", value: "jane@example.com" }],
  );
  assert.deepEqual(
    quoPropertyOps(
      [{ id: "p1", type: "phone-number", value: "+19165550111" }, { id: "p2", type: "phone-number", value: "+19165550122" }],
      "+19165550100",
      null,
    ),
    [{ op: "create", type: "phone-number", name: "Phone", value: "+19165550100" }],
  );
  assert.deepEqual(quoPropertyOps([{ id: "e1", type: "email", value: "jane@example.com" }], null, ""), [
    { op: "delete", id: "e1" },
  ]);
  assert.deepEqual(
    quoPropertyOps(
      [{ id: "e1", type: "email", value: "a@example.com" }, { id: "e2", type: "email", value: "b@example.com" }],
      null,
      null,
    ),
    [],
  );
});

test("a phone match is used once, and a contact owned by another system is left alone", () => {
  const open = { id: "c1", externalId: null, phones: ["+19165550100"] };
  assert.deepEqual(choosePhoneMatch([open], customerId, "+19165550100"), { id: "c1", setExternalId: true });
  assert.equal(choosePhoneMatch([{ id: "c1", externalId: "other", phones: ["+19165550100"] }], customerId, "+19165550100"), null);
  assert.equal(choosePhoneMatch([open, { id: "c2", externalId: null, phones: ["+19165550100"] }], customerId, "+19165550100"), null);
  assert.deepEqual(choosePhoneMatch([{ id: "c1", externalId: null, phones: null }], customerId, "+19165550100"), { id: "c1", setExternalId: true });
});

test("a new customer is created in Quo with name, phone and email", async () => {
  const contact = { data: { id: "quoContact1" } };
  const { client, calls } = scripted([
    reply(200, { data: [], nextCursor: null }),
    reply(200, { data: [], nextCursor: null }),
    reply(201, contact),
    reply(200, { data: [], nextCursor: null }),
    reply(200, { data: { id: "propPhone" } }),
    reply(200, { data: { id: "propEmail" } }),
  ]);
  const result = await syncQuoContact(client, jane);
  assert.deepEqual(result, { ok: true, contactId: "quoContact1" });
  assert.match(calls[0].path, /\/contacts\?/);
  assert.match(calls[0].path, /externalId=/);
  assert.match(calls[0].path, /source=quorra/);
  assert.match(calls[1].path, /\/contacts\/search\?/);
  assert.match(calls[1].path, /include=properties/);
  assert.match(calls[1].path, /limit=50/);
  assert.equal(calls[2].method, "POST");
  assert.equal(calls[2].path, "/contacts");
  assert.deepEqual(calls[2].body, quoContactBody("Jane Doe", customerId));
  assert.equal(calls[4].method, "POST");
  assert.deepEqual(calls[4].body, { type: "phone-number", name: "Phone", value: "+19165550100" });
  assert.deepEqual(calls[5].body, { type: "email", name: "Email", value: "jane@example.com" });
});

test("a saved Quo id is updated, and a missing one is created", async () => {
  const updated = scripted([
    reply(200, { data: { id: "quoContact1" } }),
    reply(200, { data: [{ id: "e1", type: "email", value: "jane@example.com" }, { id: "p1", type: "phone-number", value: "+19165550100" }], nextCursor: null }),
  ]);
  const same = await syncQuoContact(updated.client, { ...jane, quoContactId: "quoContact1" });
  assert.deepEqual(same, { ok: true, contactId: "quoContact1" });
  assert.equal(updated.calls[0].method, "PATCH");
  assert.equal(updated.calls[0].path, "/contacts/quoContact1");
  assert.equal(updated.calls.length, 2);

  const replaced = scripted([
    reply(404, { message: "missing" }),
    reply(200, { data: [], nextCursor: null }),
    reply(201, { data: { id: "quoContact2" } }),
    reply(200, { data: [], nextCursor: null }),
  ]);
  const again = await syncQuoContact(replaced.client, { ...jane, phone: "", email: "", quoContactId: "gone" });
  assert.deepEqual(again, { ok: true, contactId: "quoContact2" });
  assert.equal(replaced.calls[2].method, "POST");
});

test("a duplicate external id updates the contact Quo already has", async () => {
  const { client, calls } = scripted([
    reply(200, { data: [], nextCursor: null }),
    reply(409, { message: "conflict" }),
    reply(200, { data: [{ id: "quoContact9", externalId: customerId }], nextCursor: null }),
    reply(200, { data: { id: "quoContact9" } }),
    reply(200, { data: [], nextCursor: null }),
  ]);
  const result = await syncQuoContact(client, { ...jane, phone: "", email: "" });
  assert.deepEqual(result, { ok: true, contactId: "quoContact9" });
  assert.equal(calls[3].method, "PATCH");
  assert.equal(calls[3].path, "/contacts/quoContact9");
});

test("an existing Quo contact with the same phone gets the customer's name", async () => {
  const { client, calls } = scripted([
    reply(200, { data: [], nextCursor: null }),
    reply(200, {
      data: [{ id: "fromText", externalId: null, properties: [{ type: "phone-number", value: "+19165550100" }] }],
      nextCursor: null,
    }),
    reply(200, { data: { id: "fromText" } }),
    reply(200, { data: [{ id: "p1", type: "phone-number", value: "+19165550100" }], nextCursor: null }),
    reply(200, { data: { id: "e1" } }),
  ]);
  const result = await syncQuoContact(client, { ...jane, quoContactId: null });
  assert.deepEqual(result, { ok: true, contactId: "fromText" });
  assert.equal(calls[2].method, "PATCH");
  assert.equal(calls[2].path, "/contacts/fromText");
  assert.equal((calls[2].body as { externalId?: string }).externalId, customerId);
  assert.equal(calls.some((c) => c.method === "POST" && c.path === "/contacts"), false);
});

test("Quo errors stay on the result and do not throw", async () => {
  const { client } = scripted([reply(401, { title: "Unauthorized", message: "bad key" })]);
  const result = await syncQuoContact(client, { ...jane, quoContactId: "quoContact1" });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.contactId, "quoContact1");
    assert.equal(result.retryable, true);
    assert.match(result.reason, /Reconnect Quo/);
  }
  assert.match(quoContactReason(0, ""), /Could not reach Quo/);
  assert.equal(quoRetryDelayMs(1), 30_000);
  assert.equal(quoRetryDelayMs(2), 60_000);
  assert.equal(quoRetryDelayMs(20), 60 * 60 * 1000);
});

test("requests carry the API key and slow down when Quo says 429", async () => {
  const headers: Headers[] = [];
  let calls = 0;
  const sleeps: number[] = [];
  const client = createQuoClient("secret-key", {
    gapMs: 0,
    random: () => 0,
    sleep: async (ms) => { sleeps.push(ms); },
    fetch: async (_url, init) => {
      calls += 1;
      headers.push(new Headers(init?.headers));
      if (calls < 3) return new Response("{}", { status: 429 });
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    },
  });
  const ok = await client.request("GET", "/contacts?limit=1");
  assert.equal(ok.status, 200);
  assert.equal(calls, 3);
  assert.equal(headers[0].get("Authorization"), "secret-key");
  assert.equal(headers[0].get("Quo-Api-Version"), "2026-03-30");
  assert.ok(sleeps.some((ms) => ms >= 1000));

  let blockedCalls = 0;
  const blocked = createQuoClient("secret-key", {
    gapMs: 0,
    random: () => 0,
    sleep: async () => {},
    fetch: async () => {
      blockedCalls += 1;
      return new Response("{}", { status: 429 });
    },
  });
  const limited = await blocked.request("GET", "/phone-numbers");
  assert.equal(limited.status, 429);
  assert.equal(blocked.rateLimited, true);
  const again = await blocked.request("GET", "/phone-numbers");
  assert.equal(again.status, 429);
  assert.equal(blockedCalls, 4);
});

test("contact calls use the same Quo host and version as texting", () => {
  const quo = readFileSync(new URL("../supabase/functions/_shared/quo.ts", import.meta.url), "utf8");
  const contact = readFileSync(new URL("../supabase/functions/_shared/quoContact.ts", import.meta.url), "utf8");
  const version = quo.match(/QUO_VERSION = "([^"]+)"/)?.[1];
  assert.equal(version, "2026-03-30");
  assert.match(contact, new RegExp(`QUO_VERSION = "${version}"`));
  assert.match(quo, /QUO_API = "https:\/\/api\.quo\.com"/);
  assert.match(contact, /QUO_API = "https:\/\/api\.quo\.com"/);
});

test("a customer save does not send the Quo contact id and does not wait on Quo", () => {
  const stripped = customerWithoutQuoId({ id: "1", name: "Ada", quo_contact_id: "abc" });
  assert.equal("quo_contact_id" in stripped, false);
  assert.equal(stripped.name, "Ada");
  const store = readFileSync(new URL("../src/lib/supabaseStore.ts", import.meta.url), "utf8");
  assert.match(store, /customerWithoutQuoId/);
  assert.match(store, /quo-sync-contact/);
  assert.match(store, /console\.error\("quo contact"/);
  assert.match(store, /setQuoContactWarning/);
  const page = readFileSync(new URL("../src/pages/Integrations.tsx", import.meta.url), "utf8");
  assert.match(page, /Sync customers to Quo/);
});

test("the contact migration keeps the Quo key server-side and limits reads to the business", () => {
  const sql = readFileSync(new URL("../supabase/migrations/0077_quo_contacts.sql", import.meta.url), "utf8");
  assert.match(sql, /add column if not exists quo_contact_id text/);
  assert.match(sql, /for select to authenticated/);
  assert.match(sql, /owner_id = \(select public\.account_id\(\)\)/);
  assert.match(sql, /exception when others/);
  assert.match(sql, /grant select on table public\.quo_contact_sync to authenticated/);
  assert.match(sql, /grant select, insert, update, delete on table public\.quo_contact_sync to service_role/);
  assert.doesNotMatch(sql, /grant insert, update, delete on table public\.quo_contact_sync to authenticated/);
  assert.doesNotMatch(sql, /api_key/);
});
