// A person tapped From Quo. Sends that text from the business's Quo number. Signed-in teammates only (leave Verify JWT ON).
// Does not fall back to the shared Twilio number. The phone must already be on a customer.
import { accountOwner, admin, assertBilling, handler, HttpError, json, requireUser } from "../_shared/util.ts";
import { assertFeature } from "../_shared/plan.ts";
import { sendSms } from "../_shared/notify.ts";

handler(async (req) => {
  if (req.method !== "POST") throw new HttpError(405, "POST only");
  const user = await requireUser(req);
  const b = await req.json().catch(() => null);
  const phone = String(b?.phone ?? "").trim().slice(0, 40);
  const body = String(b?.body ?? "").trim();
  if (!phone) throw new HttpError(400, "No phone number");
  if (!body) throw new HttpError(400, "Nothing to send");
  if (body.length > 1600) throw new HttpError(400, "That text is too long for Quo (1,600 characters).");

  const db = admin();
  const owner = await accountOwner(user.id);
  await assertBilling(owner);
  await assertFeature(owner, "integrations");
  const digits = (s: string) => s.replace(/\D/g, "").slice(-10);
  const { data: custs, error: custErr } = await db.from("customers").select("phone").eq("owner_id", owner);
  if (custErr) { console.error(custErr); throw new HttpError(500, "Server error"); }
  const mine = digits(phone);
  const known = (custs ?? []).some((c) => mine.length >= 7 && digits(String(c.phone ?? "")) === mine);
  if (!known) throw new HttpError(403, "That contact is not one of your customers");

  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const { count, error: capErr } = await db.from("message_log").select("id", { count: "exact", head: true }).eq("owner_id", owner).gte("created_at", since);
  if (capErr) { console.error(capErr); throw new HttpError(500, "Server error"); }
  if ((count ?? 0) + 1 > 200) throw new HttpError(429, "This account has reached the daily message limit. Try again tomorrow.");

  const text = await sendSms({ to: phone, body, ownerId: owner, route: "quo" });
  const { error: logErr } = await db.from("message_log").insert({ owner_id: owner, kind: "text", provider: text.provider ?? null });
  if (logErr) console.error(logErr);
  return json({ sent: text.sent, reason: text.reason, optedOut: text.optedOut === true, provider: text.provider ?? "quo" });
});
