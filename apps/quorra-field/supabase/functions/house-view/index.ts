// Signed-in only: returns a street-level photo of an address (satellite view when no street photo exists).
// Needs the secret GOOGLE_MAPS_API_KEY (Street View Static API + Maps Static API enabled). Deploy with JWT checking ON.
import { corsHeaders, handler, HttpError, json, requireUser } from "../_shared/util.ts";

handler(async (req) => {
  await requireUser(req);
  const key = Deno.env.get("GOOGLE_MAPS_API_KEY");
  if (!key) return json({ error: "not_configured" }, 501);
  const address = (new URL(req.url).searchParams.get("address") ?? "").trim().slice(0, 200);
  if (address.length < 6) throw new HttpError(400, "Enter a full address");
  const loc = encodeURIComponent(address);
  const meta = await fetch(`https://maps.googleapis.com/maps/api/streetview/metadata?location=${loc}&source=outdoor&key=${key}`);
  const m = await meta.json().catch(() => ({}));
  const url = m.status === "OK"
    ? `https://maps.googleapis.com/maps/api/streetview?size=640x360&location=${loc}&fov=80&source=outdoor&key=${key}`
    : `https://maps.googleapis.com/maps/api/staticmap?center=${loc}&zoom=19&size=640x360&maptype=satellite&key=${key}`;
  const img = await fetch(url);
  if (!img.ok) throw new HttpError(502, "Could not load the picture");
  return new Response(img.body, {
    headers: { ...corsHeaders, "Content-Type": img.headers.get("Content-Type") ?? "image/jpeg", "Cache-Control": "private, max-age=86400" },
  });
});
