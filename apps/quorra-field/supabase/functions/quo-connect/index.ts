// Connect a business's Quo account. Signed-in owner or manager only (leave Verify JWT ON).
// Secret: QUO_KEY_SECRET (at least 16 characters). The Quo API key is encrypted with it before it is stored.
// Actions: connect (check the key, save it, return numbers), numbers (list again), select (pick the from number),
// disconnect, status. The key is never returned.
import { accountOwner, admin, assertBilling, assertOwnerOrManager, handler, HttpError, json, requireUser } from "../_shared/util.ts";
import { assertFeature } from "../_shared/plan.ts";
import { cleanQuoKey, decryptApiKey, encryptApiKey, listQuoNumbers } from "../_shared/quo.ts";

const NOT_READY = "Quo storage is not ready. Run the latest database update, then try again.";

handler(async (req) => {
  if (req.method !== "POST") throw new HttpError(405, "POST only");
  const user = await requireUser(req);
  const owner = await accountOwner(user.id);
  await assertBilling(owner);
  await assertFeature(owner, "integrations");
  await assertOwnerOrManager(user.id, owner, "Only an owner or manager can connect Quo");
  const b = await req.json().catch(() => null);
  const action = typeof b?.action === "string" ? b.action : "";
  const db = admin();

  if (action === "status") return json(await statusOf(owner));

  if (action === "disconnect") {
    const { error } = await db.from("business_quo").delete().eq("owner_id", owner);
    if (error) { console.error(error); throw new HttpError(500, NOT_READY); }
    return json({ connected: false, phoneNumber: null, phoneNumberId: null });
  }

  if (action === "connect") {
    const apiKey = cleanQuoKey(b?.apiKey);
    const numbers = await listQuoNumbers(apiKey);
    if (!numbers.length) throw new HttpError(400, "That Quo account has no phone numbers yet.");
    const api_key_enc = await encryptApiKey(apiKey);
    const { error } = await db.from("business_quo").upsert({
      owner_id: owner,
      api_key_enc,
      phone_number_id: null,
      phone_number: null,
      connected_at: null,
      updated_at: new Date().toISOString(),
    });
    if (error) { console.error(error); throw new HttpError(500, NOT_READY); }
    return json({ connected: false, numbers: publicNumbers(numbers) });
  }

  if (action === "numbers" || action === "select") {
    const row = await storedKey(owner);
    const apiKey = await decryptApiKey(row.api_key_enc);
    const numbers = await listQuoNumbers(apiKey);
    if (action === "numbers") return json({ numbers: publicNumbers(numbers), ...(await statusOf(owner)) });
    const id = typeof b?.phoneNumberId === "string" ? b.phoneNumberId : "";
    const picked = numbers.find((n) => n.id === id);
    if (!picked) throw new HttpError(400, "That number is not on this Quo account. Pick one from the list.");
    const { error } = await db.from("business_quo").update({
      phone_number_id: picked.id,
      phone_number: picked.phoneNumber,
      connected_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }).eq("owner_id", owner);
    if (error) { console.error(error); throw new HttpError(500, NOT_READY); }
    return json({ connected: true, phoneNumber: picked.phoneNumber, phoneNumberId: picked.id, name: picked.name, formattedNumber: picked.formattedNumber });
  }

  throw new HttpError(400, "Unknown action");
});

function publicNumbers(numbers: { id: string; name: string; phoneNumber: string; formattedNumber: string | null }[]) {
  return numbers.map((n) => ({ id: n.id, name: n.name, phoneNumber: n.phoneNumber, formattedNumber: n.formattedNumber }));
}

async function storedKey(owner: string): Promise<{ api_key_enc: string }> {
  const { data, error } = await admin().from("business_quo").select("api_key_enc").eq("owner_id", owner).maybeSingle();
  if (error) { console.error(error); throw new HttpError(500, NOT_READY); }
  if (!data?.api_key_enc) throw new HttpError(400, "Connect Quo first, then pick a number.");
  return { api_key_enc: String(data.api_key_enc) };
}

async function statusOf(owner: string) {
  const { data, error } = await admin().from("business_quo").select("phone_number, phone_number_id, connected_at").eq("owner_id", owner).maybeSingle();
  if (error) { console.error(error); throw new HttpError(500, NOT_READY); }
  const connected = Boolean(data?.connected_at && data.phone_number && data.phone_number_id);
  return {
    connected,
    phoneNumber: connected ? data!.phone_number : null,
    phoneNumberId: connected ? data!.phone_number_id : null,
  };
}
