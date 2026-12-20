import { useState } from "react";
import { useData } from "../lib/app";
import { useNavigate } from "react-router-dom";
import { OverlayPortal } from "./ui";

const KEY = "qd-free-time-seen";

/** One-time pop-up for the owner when Quorra gives the business free time. Shown again only if the end date changes. */
export default function FreeTimeNotice() {
  const { subscription, me } = useData();
  const nav = useNavigate();
  const until = subscription?.comped_until ?? "";
  const live = Boolean(subscription?.comped && until && new Date(until).getTime() > Date.now());
  const [seen, setSeen] = useState(() => { try { return localStorage.getItem(KEY) ?? ""; } catch { return ""; } });
  if (!live || !me.isOwner || seen === until) return null;
  const close = () => { try { localStorage.setItem(KEY, until); } catch { /* ignore */ } setSeen(until); };
  const date = new Date(until).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
  return (
    <OverlayPortal>
      <div className="overlay" role="dialog" aria-modal="true" aria-label="Free time">
        <div className="sheet stack">
          <div className="sheet-head"><h2>You have free time</h2></div>
          <p style={{ margin: 0 }}>Quorra Dispatch is free for your business until <b>{date}</b>. You will not be charged before then.</p>
          <button className="btn primary block" onClick={close}>Got it</button>
          <button className="btn block" onClick={() => { close(); nav("/billing"); }}>See it in Billing</button>
        </div>
      </div>
    </OverlayPortal>
  );
}
