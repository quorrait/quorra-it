/** Five phones or browsers may stay signed in. Migration 0076 enforces the same cap. */
export const DEVICE_LIMIT = 5;

export const KICKED_MESSAGE = "You were signed out because this account reached the 5-device limit.";

const SID = "qd-sid";
const CONFIRMED = "qd-sid-ok";
const KICKED = "qd-kicked";
const CLAIMING = "qd-claiming";
const LEAVING = "qd-leaving";
export const SIGN_OUT_LOCK_KEY = "qd-signing-out";
const CLAIM_LOCK_MS = 15_000;
const SIGN_OUT_LOCK_MS = 15_000;
const SIGN_OUT_SETTLE_MS = 50;

export interface DeviceSessionRow {
  session_id: string;
  updated_at: string;
}

export interface DeviceSessionStore {
  get(key: string): string | null;
  set(key: string, value: string | null): void;
}

export interface DeviceSessionClient {
  userId(): Promise<string | null>;
  claim(sessionId: string): Promise<void>;
  sessionActive(userId: string, sessionId: string): Promise<boolean>;
  release(userId: string, sessionId: string): Promise<void>;
  signOutLocal(): Promise<void>;
}

/**
 * Session ids past the cap. Newest updated_at stays; session_id desc breaks ties.
 * The same order is in claim_device_session (migration 0076): order by updated_at desc, session_id desc offset 5.
 */
export function sessionIdsToPrune(rows: readonly DeviceSessionRow[], limit = DEVICE_LIMIT): string[] {
  if (rows.length <= limit) return [];
  const ranked = [...rows].sort((a, b) => {
    if (a.updated_at !== b.updated_at) return a.updated_at < b.updated_at ? 1 : -1;
    return a.session_id < b.session_id ? 1 : -1;
  });
  return ranked.slice(limit).map((row) => row.session_id);
}

export function lockFresh(raw: string | null, nowMs: number, ttl = SIGN_OUT_LOCK_MS): boolean {
  if (!raw) return false;
  const ts = Number(raw.split(":")[0]);
  return Number.isFinite(ts) && nowMs - ts >= 0 && nowMs - ts < ttl;
}

/** One tab wins. A second tab that writes during the settle sees its token overwritten and backs off. */
export async function acquireSignOutLock(store: DeviceSessionStore, token: string, nowMs: number, sleep: (ms: number) => Promise<void>): Promise<boolean> {
  if (lockFresh(store.get(SIGN_OUT_LOCK_KEY), nowMs)) return false;
  store.set(SIGN_OUT_LOCK_KEY, token);
  await sleep(SIGN_OUT_SETTLE_MS);
  return store.get(SIGN_OUT_LOCK_KEY) === token;
}

export function consumeKickedFlag(store: DeviceSessionStore): boolean {
  const kicked = store.get(KICKED) === "1";
  if (kicked) store.set(KICKED, null);
  return kicked;
}

export function createDeviceSessions(opts: {
  client: DeviceSessionClient;
  store: DeviceSessionStore;
  now?: () => number;
  newId?: () => string;
  sleep?: (ms: number) => Promise<void>;
}) {
  const now = opts.now ?? (() => Date.now());
  const newId = opts.newId ?? (() => crypto.randomUUID());
  const sleep = opts.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const { client, store } = opts;
  let claimInflight: Promise<void> | null = null;
  let signOutInflight: Promise<void> | null = null;
  let kickStarted = false;

  function claiming(): boolean {
    if (claimInflight) return true;
    const ts = Number(store.get(CLAIMING) ?? "");
    return Number.isFinite(ts) && ts > 0 && now() - ts < CLAIM_LOCK_MS;
  }

  function leaving(): boolean {
    // Both flags expire so a tab that closes mid sign-out cannot block the next one.
    return lockFresh(store.get(LEAVING), now()) || lockFresh(store.get(SIGN_OUT_LOCK_KEY), now());
  }

  async function claimSession(): Promise<void> {
    if (leaving()) return;
    if (claimInflight) return claimInflight;
    claimInflight = claimOnce().finally(() => { claimInflight = null; });
    return claimInflight;
  }

  async function claimOnce(): Promise<void> {
    if (leaving()) return;
    const uid = await client.userId();
    if (!uid || leaving()) return;
    const existing = store.get(SID);
    const id = existing ? existing : newId();
    if (!existing) store.set(SID, id);
    store.set(CLAIMING, String(now()));
    try {
      if (leaving()) return;
      await client.claim(id);
      if (leaving()) {
        const still = await client.userId();
        if (still) await client.release(still, id);
        return;
      }
      store.set(SID, id);
      store.set(CONFIRMED, id);
    } finally {
      store.set(CLAIMING, null);
    }
  }

  async function check(): Promise<void> {
    if (leaving() || store.get(KICKED) === "1") return;
    const mine = store.get(SID);
    const confirmed = store.get(CONFIRMED);
    if (!mine || confirmed !== mine) {
      if (claiming() || leaving()) return;
      await claimSession().catch(() => undefined);
      return;
    }
    if (claiming() || leaving()) return;
    const uid = await client.userId();
    if (!uid || claiming() || leaving()) return;
    let active = true;
    try {
      active = await client.sessionActive(uid, mine);
    } catch {
      return;
    }
    if (leaving() || claiming() || store.get(KICKED) === "1") return;
    if (active) return;
    await kick();
  }

  async function kick(): Promise<void> {
    if (kickStarted || leaving() || store.get(KICKED) === "1") return;
    kickStarted = true;
    store.set(KICKED, "1");
    try {
      await signOutThisDevice();
    } catch (err) {
      kickStarted = false;
      throw err;
    }
  }

  async function signOutThisDevice(): Promise<void> {
    if (signOutInflight) return signOutInflight;
    const token = `${now()}:${newId()}`;
    store.set(LEAVING, `${now()}:${token}`);
    signOutInflight = (async () => {
      const won = await acquireSignOutLock(store, token, now(), sleep);
      if (!won) return;
      try {
        const uid = await client.userId();
        const mine = store.get(SID);
        if (uid && mine) await client.release(uid, mine);
        await client.signOutLocal();
        store.set(SID, null);
        store.set(CONFIRMED, null);
        store.set(LEAVING, null);
        // Leave the sign-out lock in place until it expires so another tab does not
        // call signOut again and hit 403 session_not_found.
      } catch (err) {
        signOutInflight = null;
        if (store.get(SIGN_OUT_LOCK_KEY) === token) store.set(SIGN_OUT_LOCK_KEY, null);
        store.set(LEAVING, null);
        throw err;
      }
    })();
    return signOutInflight;
  }

  return { claimSession, check, signOutThisDevice };
}
