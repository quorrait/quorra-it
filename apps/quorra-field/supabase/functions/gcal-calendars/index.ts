// Lists calendars the connected Google account can write to, and saves the chosen calendar.
import { admin, accountOwner, assertBilling, handler, HttpError, json, requireUser } from "../_shared/util.ts";
import { gcalConfigured, listGcalCalendars, syncJobToGoogle } from "../_shared/gcal.ts";

handler(async (req) => {
  const user = await requireUser(req);
  const ownerId = await accountOwner(user.id);
  await assertBilling(ownerId);
  if (!gcalConfigured()) throw new HttpError(503, "Google Calendar is not set up on this server.");
  const b = req.method === "POST" ? await req.json().catch(() => ({})) : {};
  const calendars = await listGcalCalendars(ownerId);
  const pick = typeof b?.calendar_id === "string" ? b.calendar_id.trim() : "";
  if (pick) {
    const hit = calendars.find((c) => c.id === pick);
    if (!hit) throw new HttpError(400, "Pick a calendar from the list.");
    const db = admin();
    await db.from("business").update({ gcal_calendar_id: hit.id, gcal_calendar_name: hit.name, gcal_connected: true }).eq("owner_id", ownerId);
    const { data: jobs } = await db.from("jobs").select("id").eq("owner_id", ownerId).in("status", ["scheduled", "in_progress"]).gte("start_at", new Date(Date.now() - 86400_000).toISOString());
    for (const j of jobs ?? []) await syncJobToGoogle(ownerId, j.id);
  }
  const db = admin();
  const { data: biz } = await db.from("business").select("gcal_connected,gcal_calendar_id,gcal_calendar_name").eq("owner_id", ownerId).maybeSingle();
  return json({ calendars, calendar_id: biz?.gcal_calendar_id ?? null, calendar_name: biz?.gcal_calendar_name ?? null, connected: Boolean(biz?.gcal_connected) });
});
