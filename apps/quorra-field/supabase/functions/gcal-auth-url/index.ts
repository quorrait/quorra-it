// Returns the Google consent URL for the signed-in contractor.
import { assertBilling, env, handler, json, requireUser, accountOwner, HttpError } from "../_shared/util.ts";
import { GCAL_AUTH_URL, GCAL_SCOPES, gcalConfigured, gcalRedirectUri, signGcalState } from "../_shared/gcal.ts";

handler(async (req) => {
  const user = await requireUser(req);
  const ownerId = await accountOwner(user.id);
  await assertBilling(ownerId);
  if (!gcalConfigured()) {
    throw new HttpError(503, "Google Calendar is not set up on this server. Add GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_STATE_SECRET.");
  }
  const params = new URLSearchParams({
    client_id: env("GOOGLE_CLIENT_ID"),
    response_type: "code",
    scope: GCAL_SCOPES,
    redirect_uri: gcalRedirectUri(),
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state: await signGcalState(ownerId),
  });
  return json({ url: `${GCAL_AUTH_URL}?${params}` });
});
