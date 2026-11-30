import { useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import { supabase, hasSupabase } from "./supabase";
import { useAuth } from "./app";

/** Records what a signed-in person searched for. The owner reads it in Settings > Log. Changes are logged by the database. */
export function useSearchLog(q: string, where?: string) {
  const { pathname } = useLocation();
  const { email } = useAuth();
  const last = useRef("");
  useEffect(() => {
    const text = q.trim();
    if (!hasSupabase || !supabase || text.length < 2 || text === last.current) return;
    const t = window.setTimeout(() => {
      last.current = text;
      void supabase!.auth.getUser().then(({ data }) => {
        if (!data.user) return;
        return supabase!.from("activity_log").insert({ kind: "search", action: "search", entity: where ?? (pathname.replace(/^\//, "") || "home"), detail: text.slice(0, 200), actor_name: email ?? null });
      });
    }, 1500);
    return () => window.clearTimeout(t);
  }, [q, where, pathname, email]);
}
