import { supabase } from "./supabase";

/** Calls a signed-in edge function and uses the error message the function sent back. */
export async function invokeEdge<T>(fn: string, body: object): Promise<T> {
  if (!supabase) throw new Error("This sample does not send texts.");
  const { data, error } = await supabase.functions.invoke(fn, { body });
  if (error) {
    let m = error.message;
    try {
      const ctx = (error as { context?: Response }).context;
      if (ctx) {
        const parsed = await ctx.json();
        if (parsed && typeof parsed === "object" && "error" in parsed && parsed.error) m = String(parsed.error);
      }
    } catch { /* the generic message stands */ }
    throw new Error(m);
  }
  if (data && typeof data === "object" && "error" in data && (data as { error?: unknown }).error) {
    throw new Error(String((data as { error: unknown }).error));
  }
  return data as T;
}
