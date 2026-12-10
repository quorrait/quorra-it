import { useEffect, useState } from "react";
import { errMsg } from "../lib/errors";
import { HOUSE_PHOTO_BUCKET, housePhotoPath, resizeHousePhoto } from "../lib/housePhoto";
import { apiBase } from "../lib/publicLinks";
import { supabase } from "../lib/supabase";
import { streetViewUrl } from "../../supabase/functions/_shared/houseView";
import { useToast } from "./ui";

const GOOGLE_WIDTH = 640;

type Props = {
  address: string;
  /** Set on the job so the tech can take the photo that replaces Google. */
  customerId?: string;
  onStreetHref?: (href: string) => void;
};

/** Google's view of the house. A tech photo, when someone has saved one, replaces it. */
export default function HouseView({ address, customerId, onStreetHref }: Props) {
  const toast = useToast();
  const addr = address.trim();
  const [techSrc, setTechSrc] = useState("");
  const [techWidth, setTechWidth] = useState(0);
  const [googleSrc, setGoogleSrc] = useState("");
  const [googleKind, setGoogleKind] = useState<"street" | "map">("street");
  const [noPhoto, setNoPhoto] = useState(false);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [streetHref, setStreetHref] = useState(() => streetViewUrl(addr, null));

  useEffect(() => { onStreetHref?.(streetHref); }, [streetHref, onStreetHref]);

  useEffect(() => {
    setTechSrc(""); setTechWidth(0); setGoogleSrc(""); setGoogleKind("street"); setNoPhoto(false); setFailed(false);
    const search = streetViewUrl(addr, null);
    setStreetHref(search);
    const base = apiBase();
    if (!supabase || !base || addr.length < 6) return;
    let blobUrl = "";
    let dead = false;
    const wait = customerId ? 0 : 600;
    const t = setTimeout(async () => {
      try {
        if (customerId) {
          const tech = await loadTechPhoto(customerId);
          if (dead) return;
          if (tech) { setTechSrc(tech.url); setTechWidth(tech.width); return; }
        }
        const { data } = await supabase!.auth.getSession();
        const token = data.session?.access_token;
        if (!token) return;
        const r = await fetch(`${base}/house-view?address=${encodeURIComponent(addr)}`, { headers: { Authorization: `Bearer ${token}` } });
        if (dead) return;
        const viewpoint = r.headers.get("X-House-View-Viewpoint");
        setStreetHref(streetViewUrl(addr, viewpoint));
        const precision = r.headers.get("X-House-View-Precision");
        if (r.status === 204 || precision === "none") { setNoPhoto(true); return; }
        if (!dead) setGoogleKind(precision === "map" ? "map" : "street");
        if (!r.ok) { setFailed(true); return; }
        const blob = await r.blob();
        if (blob.size === 0) { setNoPhoto(true); return; }
        blobUrl = URL.createObjectURL(blob);
        if (!dead) setGoogleSrc(blobUrl);
      } catch { if (!dead) setFailed(true); }
    }, wait);
    return () => { dead = true; clearTimeout(t); if (blobUrl) URL.revokeObjectURL(blobUrl); };
  }, [addr, customerId]);

  async function onFile(file: File) {
    if (!supabase || !customerId) return;
    setBusy(true);
    try {
      const photo = await resizeHousePhoto(file);
      const { data, error } = await supabase.from("business").select("owner_id").maybeSingle();
      if (error) throw error;
      const ownerId = typeof data?.owner_id === "string" ? data.owner_id.trim().toLowerCase() : "";
      if (!ownerId) throw new Error("Could not find this business");
      const path = housePhotoPath(ownerId, customerId);
      const up = await supabase.storage.from(HOUSE_PHOTO_BUCKET).upload(path, photo.blob, { contentType: "image/jpeg", upsert: true });
      if (up.error) throw up.error;
      const row = await supabase.from("customer_house_photos").upsert({
        customer_id: customerId,
        owner_id: ownerId,
        storage_path: path,
      }, { onConflict: "customer_id" });
      if (row.error) throw row.error;
      const signed = await supabase.storage.from(HOUSE_PHOTO_BUCKET).createSignedUrl(path, 60 * 60);
      if (signed.error || !signed.data?.signedUrl) throw signed.error ?? new Error("Could not open the photo");
      if (googleSrc.startsWith("blob:")) URL.revokeObjectURL(googleSrc);
      setTechSrc(signed.data.signedUrl);
      setTechWidth(photo.width);
      setGoogleSrc("");
      setNoPhoto(false);
      setFailed(false);
      toast(techSrc ? "House photo replaced" : "House photo saved");
    } catch (e) {
      toast(errMsg(e, "Could not save the house photo"));
    } finally {
      setBusy(false);
    }
  }

  if (addr.length < 6 || !supabase) return null;
  const src = techSrc || googleSrc;
  const kind = techSrc ? "tech" : "google";
  const pending = !src && !noPhoto && !failed;
  if (pending) return null;

  return (
    <div className="stack">
      {src ? (
        <div className="house-shot">
          <a href={streetHref} target="_blank" rel="noopener" aria-label="Open Street View">
            <img
              src={src}
              alt={kind === "tech" ? "House photo from the visit" : googleKind === "map" ? "Map of the property" : "Street View of the property"}
              className={kind}
              style={kind === "tech" && techWidth > 0 ? { maxWidth: techWidth } : undefined}
              onLoad={(e) => { const width = e.currentTarget.naturalWidth; if (kind === "tech" && width > 0) setTechWidth(width); }}
            />
          </a>
          <div className="house-caption">{kind === "tech" ? "Photo from the visit" : googleKind === "map" ? "Map view, no street photo here" : "Nearby street view, may not be the exact house."}</div>
        </div>
      ) : noPhoto ? (
        <div className="house-empty">
          <div>No good photo yet — take one on site</div>
          <a className="btn sm" href={streetHref} target="_blank" rel="noopener">Street View</a>
        </div>
      ) : failed ? (
        <a className="btn block" href={streetHref} target="_blank" rel="noopener">View the house on Google Maps</a>
      ) : null}
      {customerId && !pending && (
        <label className="btn sm" style={busy ? { opacity: 0.55, pointerEvents: "none" } : undefined}>
          {busy ? "Saving photo..." : "Replace photo"}
          <input
            type="file"
            accept="image/*"
            capture="environment"
            hidden
            disabled={busy}
            onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file) void onFile(file); }}
          />
        </label>
      )}
    </div>
  );
}

async function loadTechPhoto(customerId: string): Promise<{ url: string; width: number } | null> {
  if (!supabase) return null;
  const { data, error } = await supabase.from("customer_house_photos").select("storage_path").eq("customer_id", customerId).maybeSingle();
  if (error || !data || typeof data.storage_path !== "string" || !data.storage_path) return null;
  const signed = await supabase.storage.from(HOUSE_PHOTO_BUCKET).createSignedUrl(data.storage_path, 60 * 60);
  if (signed.error || !signed.data?.signedUrl) return null;
  const width = await imageWidth(signed.data.signedUrl);
  return { url: signed.data.signedUrl, width };
}

function imageWidth(url: string): Promise<number> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img.naturalWidth || GOOGLE_WIDTH);
    img.onerror = () => resolve(GOOGLE_WIDTH);
    img.src = url;
  });
}
