/** Password-recovery links land with type=recovery in the query or hash. */
const KEY = "qd_recovery";

function paramsFrom(href: string): { type: string; token: string } {
  try {
    const url = new URL(href);
    const rawHash = url.hash.startsWith("#") ? url.hash.slice(1) : url.hash;
    // HashRouter routes look like #/settings. Recovery tokens look like #access_token=...&type=recovery.
    const hashParams = rawHash.includes("=") ? new URLSearchParams(rawHash.startsWith("/") ? "" : rawHash) : new URLSearchParams();
    const type = url.searchParams.get("type") || hashParams.get("type") || "";
    const token = url.searchParams.get("code") || hashParams.get("access_token") || hashParams.get("refresh_token") || "";
    return { type, token };
  } catch {
    return { type: "", token: "" };
  }
}

/** True when this URL is a Supabase password-recovery callback. */
export function recoveryUrlPresent(href: string): boolean {
  const { type, token } = paramsFrom(href);
  return type === "recovery" && Boolean(token);
}

export function recoveryRemembered(): boolean {
  try { return sessionStorage.getItem(KEY) === "1"; } catch { return false; }
}

export function rememberRecoveryFromUrl(href = typeof window === "undefined" ? "" : window.location.href): boolean {
  if (recoveryUrlPresent(href)) {
    try { sessionStorage.setItem(KEY, "1"); } catch { /* ignore */ }
    return true;
  }
  return recoveryRemembered();
}

export function clearRecoveryRemembered(): void {
  try { sessionStorage.removeItem(KEY); } catch { /* ignore */ }
}

export function recoveryPending(href = typeof window === "undefined" ? "" : window.location.href): boolean {
  return recoveryUrlPresent(href) || recoveryRemembered();
}

if (typeof window !== "undefined") rememberRecoveryFromUrl();
