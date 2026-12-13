import { consumeKickedFlag, createDeviceSessions, KICKED_MESSAGE, type DeviceSessionClient, type DeviceSessionStore } from "./deviceSession";
import { supabase } from "./supabase";

export { KICKED_MESSAGE };

/** Up to five devices at a time. Needs database update 0076; until then sign-in still works and nothing is kicked. */
const store: DeviceSessionStore = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch { /* ignore */ } },
};

export const wasKicked = () => consumeKickedFlag(store);

function ignoredSignOut(error: { code?: string; message?: string }): boolean {
  return /session_not_found/i.test(`${error.code ?? ""} ${error.message ?? ""}`);
}

function client(): DeviceSessionClient {
  return {
    async userId() {
      const { data } = await supabase!.auth.getUser();
      return data.user?.id ?? null;
    },
    async claim(sessionId) {
      const { error } = await supabase!.rpc("claim_device_session", { p_session_id: sessionId });
      if (error) throw error;
    },
    async sessionActive(userId, sessionId) {
      const { data, error } = await supabase!.from("user_sessions").select("session_id").eq("user_id", userId).eq("session_id", sessionId).maybeSingle();
      if (error) throw error;
      return data != null;
    },
    async release(userId, sessionId) {
      const { error } = await supabase!.from("user_sessions").delete().eq("user_id", userId).eq("session_id", sessionId);
      if (error) throw error;
    },
    async signOutLocal() {
      const { error } = await supabase!.auth.signOut({ scope: "local" });
      if (error && !ignoredSignOut(error)) throw error;
    },
  };
}

let device: ReturnType<typeof createDeviceSessions> | null = null;
function sessions() {
  if (!supabase) return null;
  if (!device) device = createDeviceSessions({ client: client(), store });
  return device;
}

export async function claimSession(): Promise<void> {
  await sessions()?.claimSession();
}

/** Drops this device's row, then signs out here only. Other devices stay signed in. */
export async function signOutThisDevice(): Promise<void> {
  await sessions()?.signOutThisDevice();
}

/** Checks every 20 seconds and when the app comes back to the front. Returns a stop function. */
export function watchSession(): () => void {
  const active = sessions();
  if (!active) return () => undefined;
  let stopped = false;
  const check = () => { if (!stopped) void active.check().catch(() => undefined); };
  const t = setInterval(check, 20000);
  const vis = () => { if (document.visibilityState === "visible") check(); };
  document.addEventListener("visibilitychange", vis);
  check();
  return () => { stopped = true; clearInterval(t); document.removeEventListener("visibilitychange", vis); };
}
