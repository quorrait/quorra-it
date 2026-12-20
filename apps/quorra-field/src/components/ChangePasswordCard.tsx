import { useState, type FormEvent } from "react";
import { useAuth } from "../lib/app";
import { changePasswordError } from "../lib/changePassword";
import { MIN_PASSWORD } from "../lib/safeUrl";
import { errMsg } from "../lib/errors";
import { Field, PasswordInput, useToast } from "./ui";

/** Change the signed-in password. Hidden controls in demo mode, where there is no real login. */
export default function ChangePasswordCard() {
  const auth = useAuth();
  const toast = useToast();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  if (auth.mode !== "supabase") {
    return (
      <div className="card stack">
        <div className="card-title" style={{ margin: 0 }}>Password</div>
        <p className="small muted" style={{ margin: 0 }}>Password change is not available in the demo.</p>
      </div>
    );
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const problem = changePasswordError(current, next, confirm);
    if (problem) { setErr(problem); return; }
    setBusy(true);
    setErr(null);
    try {
      await auth.changePassword(current, next);
      setCurrent(""); setNext(""); setConfirm("");
      toast("Password changed");
    } catch (e) {
      setErr(errMsg(e, "Could not change the password."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card stack" method="post" action="#" onSubmit={(e) => void submit(e)}>
      <div className="card-title" style={{ margin: 0 }}>Password</div>
      <p className="small muted" style={{ margin: 0 }}>Enter your current password, then choose a new one.</p>
      <Field label="Current password">
        <PasswordInput autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required placeholder="Current password" />
      </Field>
      <Field label="New password">
        <PasswordInput autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required minLength={MIN_PASSWORD} placeholder="At least 8 characters" />
      </Field>
      <Field label="Confirm new password">
        <PasswordInput autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required minLength={MIN_PASSWORD} placeholder="Type it again" />
      </Field>
      {err && <div className="error-banner" style={{ margin: 0 }}>{err}</div>}
      <button className="btn primary block" disabled={busy}>{busy ? "Saving..." : "Change password"}</button>
    </form>
  );
}
