import { useEffect, useMemo, useState } from "react";
import { supabase } from "../lib/supabase";

interface Entry { id: number; actor_name: string | null; kind: "change" | "search"; action: string; entity: string; detail: string | null; created_at: string }
const when = (s: string) => new Date(s).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const nice = (s: string) => s.replace(/_/g, " ");

/** Owner-only log of everything staff do: changes and searches. */
export default function ActivityLog() {
  const [rows, setRows] = useState<Entry[] | null>(null);
  const [kind, setKind] = useState<"all" | "search" | "change">("all");
  const [q, setQ] = useState("");
  const [err, setErr] = useState("");
  useEffect(() => {
    void (async () => {
      if (!supabase) return;
      const { data, error } = await supabase.from("activity_log").select("id,actor_name,kind,action,entity,detail,created_at").order("created_at", { ascending: false }).limit(500);
      if (error) setErr("Could not load the log."); else setRows(data as Entry[]);
    })();
  }, []);
  const list = useMemo(() => (rows ?? []).filter((r) => (kind === "all" || r.kind === kind) && (!q || `${r.actor_name} ${r.action} ${r.entity} ${r.detail}`.toLowerCase().includes(q.toLowerCase()))), [rows, kind, q]);
  return (
    <div className="card stack">
      <div className="card-title" style={{ margin: 0 }}>Log</div>
      <div className="small muted">Everything your team does: changes they make and what they search for. Only owners can see this. It cannot be edited.</div>
      <div className="chips">{(["all", "search", "change"] as const).map((k) => <button key={k} className={`chip${kind === k ? " on" : ""}`} onClick={() => setKind(k)}>{k === "all" ? "Everything" : k === "search" ? "Searches" : "Changes"}</button>)}</div>
      <input className="input" placeholder="Search the log" value={q} onChange={(e) => setQ(e.target.value)} />
      {err && <div className="small">{err}</div>}
      {rows === null && !err && <div className="small muted">Loading...</div>}
      {list.map((r) => (
        <div key={r.id} className="stack" style={{ gap: 2, paddingTop: 10, borderTop: "1px solid var(--line)" }}>
          <div className="row between wrap"><b style={{ overflowWrap: "anywhere" }}>{r.actor_name ?? "Someone"}</b><span className="small muted">{when(r.created_at)}</span></div>
          <div style={{ overflowWrap: "anywhere" }}>{r.kind === "search" ? <>Searched {nice(r.entity)} for “{r.detail}”</> : <>{nice(r.action)} {nice(r.entity)}{r.detail ? `: ${r.detail}` : ""}</>}</div>
        </div>
      ))}
      {rows && !list.length && <div className="small muted">Nothing here yet.</div>}
    </div>
  );
}
