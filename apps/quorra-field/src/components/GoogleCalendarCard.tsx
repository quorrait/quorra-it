import { useEffect, useState } from "react";
import { useData } from "../lib/app";
import { invokeEdge } from "../lib/edge";
import { errMsg } from "../lib/errors";
import { hasSupabase, supabase } from "../lib/supabase";
import { useToast } from "./ui";

/** Connect a Google calendar the business already uses, and write jobs into it. */
export default function GoogleCalendarCard() {
  const { business, store, refresh } = useData();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [cals, setCals] = useState<{ id: string; name: string; primary: boolean }[]>([]);
  const connected = Boolean(business.gcal_connected);

  useEffect(() => {
    if (!connected || !hasSupabase) return;
    void invokeEdge<{ calendars: { id: string; name: string; primary: boolean }[] }>("gcal-calendars", {})
      .then((r) => setCals(r.calendars ?? []))
      .catch(() => undefined);
  }, [connected]);

  async function connect() {
    setBusy(true);
    try {
      if (!hasSupabase) {
        await store.saveBusiness({ gcal_connected: true, gcal_calendar_name: "Demo calendar" });
        await refresh();
        toast("Demo calendar connected");
        return;
      }
      const { url } = await invokeEdge<{ url: string }>("gcal-auth-url", {});
      location.href = url;
    } catch (e) {
      toast(errMsg(e, "Could not start Google Calendar"));
    } finally {
      setBusy(false);
    }
  }

  async function pick(id: string) {
    setBusy(true);
    try {
      await invokeEdge("gcal-calendars", { calendar_id: id });
      await refresh();
      toast("Jobs will be written to that calendar");
    } catch (e) {
      toast(errMsg(e, "Could not save the calendar"));
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    setBusy(true);
    try {
      if (supabase) {
        const { error } = await supabase.rpc("disconnect_gcal");
        if (error) throw error;
      } else {
        await store.saveBusiness({ gcal_connected: false, gcal_calendar_id: null, gcal_calendar_name: null });
      }
      await refresh();
      toast("Google Calendar disconnected");
    } catch (e) {
      toast(errMsg(e, "Could not disconnect"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <p className="small muted">Write new, moved, and cancelled jobs into a Google calendar your team already uses. The phone subscription link stays available as a read-only copy.</p>
      {!connected && <button className="btn dark" disabled={busy} onClick={() => void connect()}>Connect Google Calendar</button>}
      {connected && (
        <>
          <div className="badge good" style={{ alignSelf: "flex-start" }}>Connected{business.gcal_calendar_name ? ` · ${business.gcal_calendar_name}` : ""}</div>
          <label className="stack" style={{ gap: 6 }}>
            <span className="small bold">Calendar to write jobs into</span>
            <select className="select" disabled={busy || !cals.length} value={business.gcal_calendar_id ?? ""} onChange={(e) => e.target.value && void pick(e.target.value)}>
              <option value="">{cals.length ? "Pick a calendar" : "Loading calendars…"}</option>
              {cals.map((c) => <option key={c.id} value={c.id}>{c.name}{c.primary ? " (primary)" : ""}</option>)}
            </select>
          </label>
          <button className="btn danger" disabled={busy} onClick={() => void disconnect()}>Disconnect</button>
        </>
      )}
    </div>
  );
}
