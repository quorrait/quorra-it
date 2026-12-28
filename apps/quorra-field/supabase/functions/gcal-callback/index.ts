// Google redirects the browser here after the contractor approves access. Deploy with --no-verify-jwt.
import { admin, appUrl, billingActive, HttpError } from "../_shared/util.ts";
import { exchangeGcalCode, gcalConfigured, verifyGcalState } from "../_shared/gcal.ts";
import { clientIp, rateLimit } from "../_shared/limit.ts";

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const back = (result: string) => Response.redirect(`${appUrl()}/integrations?gcal=${result}`, 302);

  try {
    await rateLimit("gcal-callback", clientIp(req), 30, 60 * 60);
    if (!gcalConfigured()) return back("setup");
    if (url.searchParams.get("error")) return back("denied");
    const code = url.searchParams.get("code");
    if (!code) return back("failed");
    const ownerId = await verifyGcalState(url.searchParams.get("state"));
    if (!(await billingActive(ownerId))) return back("plan");
    const t = await exchangeGcalCode(code);
    if (!t.refresh_token) return back("failed");
    const db = admin();
    await db.from("gcal_connections").upsert({
      owner_id: ownerId,
      access_token: t.access_token,
      refresh_token: t.refresh_token,
      expires_at: new Date(Date.now() + t.expires_in * 1000).toISOString(),
      google_email: "",
      updated_at: new Date().toISOString(),
    });
    await db.from("business").update({ gcal_connected: true }).eq("owner_id", ownerId);
    return back("connected");
  } catch (e) {
    if (e instanceof HttpError && e.status === 429) return new Response(e.message, { status: 429 });
    console.error(e);
    return back("failed");
  }
});
