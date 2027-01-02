// Tells the business something happened: an in-app notification for everyone on the account, plus email (and text if a number is set).
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { sendEmail, sendSms } from "./notify.ts";
import { pushToAccount } from "./push.ts";
import { resolveAlertTargets, type AlertAccountMember, type AlertTeamMember } from "./alertRecipients.ts";

async function loadAlertTargets(db: SupabaseClient, ownerId: string, bookingAlerts: boolean) {
  const [{ data: biz }, teamRes, membersRes] = await Promise.all([
    db.from("business").select("email,phone,notify_email,notify_phone,online_booking").eq("owner_id", ownerId).maybeSingle(),
    bookingAlerts
      ? db.from("team_members").select("id,name,email,active,account_owner").eq("owner_id", ownerId)
      : Promise.resolve({ data: [] as AlertTeamMember[] }),
    db.from("account_members").select("user_id,team_member_id").eq("owner_id", ownerId),
  ]);
  const booking = (biz?.online_booking ?? {}) as { alert_member_ids?: unknown };
  const targets = resolveAlertTargets({
    ownerId,
    alertMemberIds: bookingAlerts ? booking.alert_member_ids : [],
    team: (teamRes.data ?? []) as AlertTeamMember[],
    accountMembers: (membersRes.data ?? []) as AlertAccountMember[],
    business: { notify_email: biz?.notify_email as string | null, email: biz?.email as string | null },
  });
  return { biz, targets };
}

export async function notifyAccount(db: SupabaseClient, ownerId: string, o: { title: string; body: string; link?: string; userId?: string; bookingAlerts?: boolean }) {
  const link = o.link ?? "";
  await db.from("notifications").insert({ owner_id: ownerId, title: o.title, body: o.body, link, ...(o.userId ? { user_id: o.userId } : {}) });
  try { await pushToAccount(db, ownerId, { title: o.title, body: o.body, link, userId: o.userId, bookingAlerts: o.bookingAlerts }); } catch (e) { console.error("push", e); }
  if (o.userId) return;
  const { biz, targets } = await loadAlertTargets(db, ownerId, o.bookingAlerts === true);
  if (targets.selected) {
    for (const to of targets.emails) await sendEmail({ to, subject: o.title, text: o.body });
  } else {
    const to = (biz?.notify_email as string) || (biz?.email as string) || "";
    if (to) await sendEmail({ to, subject: o.title, text: o.body });
  }
  // These alerts are from Quorra to the business, so they stay on the shared number.
  if (biz?.notify_phone) await sendSms({ to: biz.notify_phone as string, body: `${o.title}. ${o.body}`.slice(0, 300), route: "twilio" });
}
