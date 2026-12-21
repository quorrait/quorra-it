// Which times a customer can book: a bookable tech is free, inside that tech's hours
// (or the booking / business hours), and not already on an overlapping job.
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import {
  bookableTechs,
  bookingHours,
  filterOpenWindows,
  freeTechsAt,
  listOpenSlots,
  normHours,
  pickTech,
  zonedToUtc,
  type BookableTech,
  type BusyJob,
  type Hours,
  type OnlineBooking,
} from "./techAvailability.ts";

export type { Hours, DayHours } from "./techAvailability.ts";
export { normHours, zonedToUtc };

async function loadBoard(db: SupabaseClient, ownerId: string, hoursRaw: Hours | null | undefined, excludeJobId?: string) {
  const [{ data: biz }, { data: jobs }, { data: team }] = await Promise.all([
    db.from("business").select("hours,online_booking").eq("owner_id", ownerId).maybeSingle(),
    db.from("jobs").select("id,start_at,end_at,assigned_to,status").eq("owner_id", ownerId).in("status", ["scheduled", "in_progress"]),
    db.from("team_members").select("id,name,role,active,bookable,hours").eq("owner_id", ownerId),
  ]);
  const booking = (biz?.online_booking ?? {}) as OnlineBooking;
  const hours = bookingHours((biz?.hours as Hours | null) ?? hoursRaw, booking);
  const techs = bookableTechs((team ?? []) as BookableTech[], booking);
  const busy = ((jobs ?? []) as BusyJob[]).filter((j) => j.id !== excludeJobId);
  return { hours, techs, jobs: busy, booking };
}

/** Start times (ISO) a customer may pick. Pass excludeJobId when rescheduling so the job does not block itself. */
export async function availableSlots(db: SupabaseClient, ownerId: string, hoursRaw: Hours | null | undefined, excludeJobId?: string, jobMinutes?: number): Promise<{ slots: string[]; tz: string; job_minutes: number }> {
  const board = await loadBoard(db, ownerId, hoursRaw, excludeJobId);
  return listOpenSlots({ hours: board.hours, techs: board.techs, jobs: board.jobs, excludeJobId, jobMinutes });
}

/** Drop offered windows that no bookable tech can take. Same rule as availableSlots. */
export async function hideTakenSlots<T extends { start: string; end: string }>(db: SupabaseClient, ownerId: string, hoursRaw: Hours | null | undefined, slots: T[], excludeJobId?: string): Promise<T[]> {
  if (!slots.length) return [];
  const board = await loadBoard(db, ownerId, hoursRaw, excludeJobId);
  return filterOpenWindows({ hours: board.hours, techs: board.techs, jobs: board.jobs, slots, excludeJobId });
}

/** Name of a free bookable tech for this window, or null when nobody can take it. */
export async function assignableTech(db: SupabaseClient, ownerId: string, startIso: string, endIso: string, excludeJobId?: string): Promise<string | null> {
  const board = await loadBoard(db, ownerId, null, excludeJobId);
  const start = new Date(startIso).getTime();
  const end = new Date(endIso).getTime();
  const free = freeTechsAt({ techs: board.techs, jobs: board.jobs, start, end, hours: board.hours, excludeJobId });
  return pickTech(free, board.jobs, start, normHours(board.hours).tz)?.name ?? null;
}

export async function loadOnlineBooking(db: SupabaseClient, ownerId: string) {
  const { data: biz } = await db.from("business").select("name,phone,email,logo,hours,lead_key,online_booking,doc_settings").eq("owner_id", ownerId).maybeSingle();
  return biz;
}
