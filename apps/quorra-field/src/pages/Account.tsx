import ChangePasswordCard from "../components/ChangePasswordCard";
import { useAuth } from "../lib/app";
import { APP_NAME } from "../lib/config";

/** Login, password, and sign-out. Available to every signed-in role. */
export default function Account() {
  const { email } = useAuth();
  return (
    <div className="stack">
      <h1 className="page-title">Account</h1>
      <div className="card stack">
        <div className="card-title" style={{ margin: 0 }}>Login</div>
        <div className="small muted">{APP_NAME} · signed in as {email}</div>
      </div>
      <ChangePasswordCard />
    </div>
  );
}
