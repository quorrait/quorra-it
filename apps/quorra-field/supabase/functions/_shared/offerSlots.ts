// Offered visit windows stored on an estimate. Past windows are dropped here; the quote page hides them.
export interface OfferSlot {
  start: string;
  end: string;
}

const MAX_SLOTS = 5;
const MAX_WINDOW_MS = 12 * 60 * 60 * 1000;

export function readOfferedSlots(raw: unknown): OfferSlot[] {
  if (!Array.isArray(raw)) return [];
  const out: OfferSlot[] = [];
  for (const row of raw) {
    if (!row || typeof row !== "object") continue;
    const startMs = Date.parse(String((row as { start?: unknown }).start ?? ""));
    const endMs = Date.parse(String((row as { end?: unknown }).end ?? ""));
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) continue;
    if (endMs <= startMs || endMs - startMs > MAX_WINDOW_MS) continue;
    out.push({ start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString() });
    if (out.length >= MAX_SLOTS) break;
  }
  return out;
}

export function futureOfferedSlots(slots: OfferSlot[], now = Date.now()): OfferSlot[] {
  return slots.filter((s) => Date.parse(s.start) > now);
}

export function matchingSlot(slots: OfferSlot[], startMs: number, endMs: number): OfferSlot | null {
  return slots.find((s) => Date.parse(s.start) === startMs && Date.parse(s.end) === endMs) ?? null;
}
