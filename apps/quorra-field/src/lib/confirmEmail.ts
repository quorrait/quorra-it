/** Query flag and session key used after signup, when the login still needs a confirmation email. */
export const CONFIRM_QUERY = "confirm";
export const CONFIRM_STORE = "qd_awaiting_confirm";

export const CONFIRM_SIGN_IN_PATH = `/?${CONFIRM_QUERY}=1`;

export const CONFIRM_CHECK_EMAIL = "Check your email to confirm your account, then sign in with the same email.";

/** True when a sign-in or signup error is about an unconfirmed email. */
export function isUnconfirmedEmailMessage(message: string): boolean {
  return /confirm/i.test(message);
}

export function rememberAwaitingConfirm(email: string): void {
  try { sessionStorage.setItem(CONFIRM_STORE, email.trim()); } catch { /* ignore */ }
}

export function awaitingConfirmEmail(): string {
  try { return sessionStorage.getItem(CONFIRM_STORE) ?? ""; } catch { return ""; }
}

export function clearAwaitingConfirm(): void {
  try { sessionStorage.removeItem(CONFIRM_STORE); } catch { /* ignore */ }
}

/** BrowserRouter uses ?confirm=1. HashRouter keeps the same query after the #. */
export function confirmQueryPresent(search: string, hash: string): boolean {
  const fromSearch = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search).get(CONFIRM_QUERY);
  if (fromSearch === "1") return true;
  const hashQuery = hash.includes("?") ? hash.slice(hash.indexOf("?") + 1) : "";
  return new URLSearchParams(hashQuery).get(CONFIRM_QUERY) === "1";
}

export function arrivedAwaitingConfirm(search: string, hash: string, storedEmail: string): boolean {
  return confirmQueryPresent(search, hash) || Boolean(storedEmail.trim());
}

/** The resend button belongs on the real sign-in form, and only while confirmation is in play. */
export function shouldShowConfirmResend(input: { demo: boolean; mode: string; awaitingConfirm: boolean }): boolean {
  return !input.demo && input.mode === "in" && input.awaitingConfirm;
}
