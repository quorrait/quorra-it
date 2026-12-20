import { passwordError } from "./safeUrl";

/** Client-side checks for Settings → Account password change. */
export function changePasswordError(current: string, next: string, confirm: string): string | null {
  if (!current) return "Enter your current password.";
  const pw = passwordError(next);
  if (pw) return pw;
  if (next !== confirm) return "The passwords do not match.";
  if (current === next) return "Choose a password that is different from the current one.";
  return null;
}
