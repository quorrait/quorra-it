import { useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import { apiBase } from "../lib/publicLinks";
import { Icon } from "./ui";

/** Outside view of the property (street photo, or satellite if none). Quietly hides itself when not set up. */
export default function HouseView({ address }: { address: string }) {
  const [src, setSrc] = useState("");
  const [approximate, setApproximate] = useState(false);
  const [failed, setFailed] = useState(false);
  const addr = address.trim();
  const link = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(addr)}`;

  useEffect(() => {
    setSrc(""); setApproximate(false); setFailed(false);
    const base = apiBase();
    if (!supabase || !base || addr.length < 6) return;
    let url = ""; let dead = false;
    const t = setTimeout(async () => {
      try {
        const { data } = await supabase!.auth.getSession();
        const token = data.session?.access_token;
        if (!token) return;
        const r = await fetch(`${base}/house-view?address=${encodeURIComponent(addr)}`, { headers: { Authorization: `Bearer ${token}` } });
        if (!r.ok) { if (!dead) setFailed(true); return; }
        const imprecise = r.headers.get("X-House-View-Precision") === "approximate";
        url = URL.createObjectURL(await r.blob());
        if (!dead) { setApproximate(imprecise); setSrc(url); }
      } catch { if (!dead) setFailed(true); }
    }, 600);
    return () => { dead = true; clearTimeout(t); if (url) URL.revokeObjectURL(url); };
  }, [addr]);

  if (addr.length < 6) return null;
  if (!src) return failed ? <a className="btn block" href={link} target="_blank" rel="noopener">{Icon.pin} View the house on Google Maps</a> : null;
  return (
    <div>
      <a href={link} target="_blank" rel="noopener" aria-label="Open in Google Maps">
        <img src={src} alt="Outside view of the property" style={{ width: "100%", borderRadius: 10, display: "block", aspectRatio: "16 / 9", objectFit: "cover" }} />
      </a>
      {approximate && <div className="small muted" style={{ marginTop: 6 }}>Nearby street view, may not be the exact house.</div>}
    </div>
  );
}
