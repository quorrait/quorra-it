import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  acquireSignOutLock,
  consumeKickedFlag,
  createDeviceSessions,
  DEVICE_LIMIT,
  KICKED_MESSAGE,
  sessionIdsToPrune,
  SIGN_OUT_LOCK_KEY,
  type DeviceSessionClient,
  type DeviceSessionRow,
  type DeviceSessionStore,
} from "../src/lib/deviceSession.ts";

function memoryStore(): DeviceSessionStore {
  const data = new Map<string, string>();
  return {
    get: (key) => data.get(key) ?? null,
    set(key, value) { if (value === null) data.delete(key); else data.set(key, value); },
  };
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

test("the cap keeps the five newest devices and breaks ties by session id", () => {
  assert.equal(DEVICE_LIMIT, 5);
  const rows: DeviceSessionRow[] = [
    { session_id: "a", updated_at: iso(1) },
    { session_id: "b", updated_at: iso(2) },
    { session_id: "c", updated_at: iso(3) },
    { session_id: "d", updated_at: iso(4) },
    { session_id: "e", updated_at: iso(5) },
    { session_id: "f", updated_at: iso(6) },
  ];
  assert.deepEqual(sessionIdsToPrune(rows), ["a"]);
  assert.deepEqual(sessionIdsToPrune(rows.slice(0, 5)), []);
  assert.deepEqual(sessionIdsToPrune([
    { session_id: "m", updated_at: iso(9) },
    { session_id: "z", updated_at: iso(9) },
  ], 1), ["m"]);
});

test("migration 0076 registers a device and drops sessions past five", () => {
  const sql = readFileSync(new URL("../supabase/migrations/0076_five_device_sessions.sql", import.meta.url), "utf8");
  assert.match(sql, /primary key \(user_id, session_id\)/);
  assert.match(sql, /order by s\.updated_at desc, s\.session_id desc\s+offset 5/);
  assert.match(sql, /pg_advisory_xact_lock/);
  assert.match(sql, /security invoker/);
  for (const command of ["select", "insert", "update", "delete"]) {
    assert.match(sql, new RegExp(`for ${command}\\s+to authenticated`, "i"));
  }
  assert.match(sql, /using \(\(select auth\.uid\(\)\) = user_id\)/);
  assert.match(sql, /with check \(\(select auth\.uid\(\)\) = user_id\)/);
  assert.match(sql, /grant execute on function public\.claim_device_session\(text\) to authenticated/);
  assert.match(sql, /revoke all on function public\.claim_device_session\(text\) from public, anon/);
  assert.doesNotMatch(sql, /grant execute on function public\.claim_device_session\(text\) to anon/);
});

test("the login page tells the signed-out device about the 5-device limit", () => {
  assert.match(KICKED_MESSAGE, /5-device limit/);
  const login = readFileSync(new URL("../src/pages/Login.tsx", import.meta.url), "utf8");
  assert.match(login, /KICKED_MESSAGE/);
  assert.doesNotMatch(login, /signed in on another device/);
  const app = readFileSync(new URL("../src/lib/app.tsx", import.meta.url), "utf8");
  assert.match(app, /signOutThisDevice\(/);
  assert.doesNotMatch(app, /\.signOut\(\s*\)/);
  const session = readFileSync(new URL("../src/lib/session.ts", import.meta.url), "utf8");
  assert.match(session, /scope: "local"/);
});

test("only one tab wins the sign-out lock", async () => {
  const store = memoryStore();
  assert.equal(await acquireSignOutLock(store, "1000:only", 1000, async () => undefined), true);
  let slept = false;
  assert.equal(await acquireSignOutLock(store, "1000:next", 1000, async () => { slept = true; }), false);
  assert.equal(slept, false);
  const race = memoryStore();
  assert.equal(await acquireSignOutLock(race, "1000:loser", 1000, async () => {
    race.set(SIGN_OUT_LOCK_KEY, "1000:winner");
  }), false);
  assert.equal(await acquireSignOutLock(race, "2000:later", 20_000, async () => undefined), true);
});

test("a sixth sign-in drops the oldest device and signs that device out once", async () => {
  const world = createWorld();
  const devices = Array.from({ length: 6 }, () => world.open());
  for (const device of devices) await device.api.claimSession();
  assert.equal(world.rows.size, 5);
  const oldest = devices[0].store.get("qd-sid");
  const newest = devices[5].store.get("qd-sid");
  assert.equal(oldest != null && world.rows.has(oldest), false);
  assert.equal(newest != null && world.rows.has(newest), true);
  await Promise.all([devices[0].api.check(), devices[0].api.check()]);
  assert.equal(devices[0].signOuts.length, 1);
  assert.equal(consumeKickedFlag(devices[0].store), true);
  await devices[5].api.check();
  assert.equal(devices[5].signOuts.length, 0);
  assert.equal(consumeKickedFlag(devices[5].store), false);
});

test("using an older device again keeps it and drops the one that is now oldest", async () => {
  const world = createWorld();
  const devices = Array.from({ length: 5 }, () => world.open());
  for (const device of devices) await device.api.claimSession();
  await devices[0].api.claimSession();
  const sixth = world.open();
  await sixth.api.claimSession();
  assert.equal(world.rows.has(devices[0].store.get("qd-sid")!), true);
  assert.equal(world.rows.has(devices[1].store.get("qd-sid")!), false);
  assert.equal(world.rows.size, 5);
});

test("manual sign-out removes only this device and does not show the device-limit message", async () => {
  const world = createWorld();
  const devices = Array.from({ length: 3 }, () => world.open());
  for (const device of devices) await device.api.claimSession();
  const ids = devices.map((device) => device.store.get("qd-sid")!);
  await Promise.all([devices[1].api.signOutThisDevice(), devices[1].api.signOutThisDevice()]);
  assert.deepEqual(devices[1].released, [ids[1]]);
  assert.equal(devices[1].signOuts.length, 1);
  assert.equal(world.rows.has(ids[1]), false);
  assert.equal(world.rows.has(ids[0]), true);
  assert.equal(world.rows.has(ids[2]), true);
  assert.equal(consumeKickedFlag(devices[1].store), false);
  await devices[0].api.check();
  await devices[2].api.check();
  assert.equal(devices[0].signOuts.length, 0);
  assert.equal(devices[2].signOuts.length, 0);
});

test("two tabs signing out manually free this device once and leave the kicked message unset", async () => {
  const world = createWorld();
  const store = memoryStore();
  const left = world.open(store);
  const right = world.open(store);
  await left.api.claimSession();
  const id = store.get("qd-sid")!;
  await Promise.all([left.api.signOutThisDevice(), right.api.signOutThisDevice()]);
  assert.equal(left.signOuts.length + right.signOuts.length, 1);
  assert.equal(left.released.length + right.released.length, 1);
  assert.equal(left.released[0] ?? right.released[0], id);
  assert.equal(world.rows.has(id), false);
  assert.equal(consumeKickedFlag(store), false);
});

test("two tabs of an evicted device call local sign-out once", async () => {
  const world = createWorld();
  const store = memoryStore();
  store.set("qd-sid", "phone");
  store.set("qd-sid-ok", "phone");
  const left = world.open(store);
  const right = world.open(store);
  await Promise.all([left.api.check(), right.api.check()]);
  assert.equal(left.signOuts.length + right.signOuts.length, 1);
  assert.equal(consumeKickedFlag(store), true);
});

test("a failed session check or claim does not sign the device out", async () => {
  const world = createWorld();
  const device = world.open();
  device.failClaim = true;
  await assert.rejects(device.api.claimSession());
  await device.api.check();
  assert.equal(device.signOuts.length, 0);
  device.failClaim = false;
  await device.api.claimSession();
  device.failRead = true;
  await device.api.check();
  assert.equal(device.signOuts.length, 0);
  assert.equal(world.rows.has(device.store.get("qd-sid")!), true);
});

function createWorld() {
  const rows = new Map<string, string>();
  let clock = Date.parse("2026-06-01T00:00:00.000Z");
  let seq = 0;

  function claim(sessionId: string) {
    clock += 1000;
    rows.set(sessionId, iso(clock));
    for (const id of sessionIdsToPrune([...rows.entries()].map(([session_id, updated_at]) => ({ session_id, updated_at })))) {
      rows.delete(id);
    }
  }

  function open(store = memoryStore()) {
    const signOuts: string[] = [];
    const released: string[] = [];
    const state = { failClaim: false, failRead: false, signOuts, released, store };
    const client: DeviceSessionClient = {
      async userId() { return "user-1"; },
      async claim(sessionId) {
        if (state.failClaim) throw new Error("claim failed");
        claim(sessionId);
      },
      async sessionActive(_userId, sessionId) {
        if (state.failRead) throw new Error("offline");
        return rows.has(sessionId);
      },
      async release(_userId, sessionId) {
        released.push(sessionId);
        rows.delete(sessionId);
      },
      async signOutLocal() { signOuts.push(store.get("qd-sid") ?? ""); },
    };
    const api = createDeviceSessions({
      client,
      store,
      now: () => clock,
      newId: () => `device-${++seq}`,
      sleep: async () => undefined,
    });
    return Object.assign(state, { api });
  }

  return { rows, open };
}
