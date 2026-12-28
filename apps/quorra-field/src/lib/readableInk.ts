/** Helpers for text on a user-chosen background color (team member avatars and similar). */
function channel(v: number): number {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function parse(hex: string | null | undefined): [number, number, number] | null {
  let h = (hex ?? "").trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(h)) h = h.split("").map((c) => c + c).join("");
  if (!/^[0-9a-f]{6}$/i.test(h)) return null;
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function luminance([r, g, b]: [number, number, number]): number {
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

const DARK = "#0f1720";
const DARK_LUM = 0.008;

/** White or near-black text, whichever reads better on this color. */
export function readableInk(hex: string | null | undefined): "#ffffff" | "#0f1720" {
  const rgb = parse(hex);
  if (!rgb) return "#ffffff";
  const lum = luminance(rgb);
  return 1.05 / (lum + 0.05) >= (lum + 0.05) / (DARK_LUM + 0.05) ? "#ffffff" : DARK;
}

/**
 * The background and text color to paint an avatar with. Keeps the member's color, but darkens it a little
 * when neither white nor dark text would reach 4.5:1 on it.
 */
export function readableOn(hex: string | null | undefined): { background: string; color: string } {
  let rgb = parse(hex);
  if (!rgb) return { background: hex || "#c2410c", color: "#ffffff" };
  for (let i = 0; i < 6; i++) {
    const lum = luminance(rgb);
    const white = 1.05 / (lum + 0.05);
    const dark = (lum + 0.05) / (DARK_LUM + 0.05);
    if (white >= 4.5 || dark >= 4.5) break;
    rgb = [Math.round(rgb[0] * 0.85), Math.round(rgb[1] * 0.85), Math.round(rgb[2] * 0.85)];
  }
  const lum = luminance(rgb);
  const hexOut = "#" + rgb.map((v) => v.toString(16).padStart(2, "0")).join("");
  return { background: hexOut, color: 1.05 / (lum + 0.05) >= (lum + 0.05) / (DARK_LUM + 0.05) ? "#ffffff" : DARK };
}
