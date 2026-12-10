/** A tech's photo of the house, stored in the private house-photos bucket. */

export const HOUSE_PHOTO_BUCKET = "house-photos";
export const HOUSE_PHOTO_MAX_EDGE = 1600;

export function housePhotoPath(ownerId: string, customerId: string): string {
  return `${ownerId.trim().toLowerCase()}/${customerId.trim().toLowerCase()}.jpg`;
}

/** Shrink so the longer side is at most maxEdge. Never enlarges. */
export function fittedSize(width: number, height: number, maxEdge = HOUSE_PHOTO_MAX_EDGE): { width: number; height: number } {
  const w = Number.isFinite(width) ? width : 0;
  const h = Number.isFinite(height) ? height : 0;
  if (w < 1 || h < 1) return { width: 1, height: 1 };
  const scale = Math.min(1, maxEdge / Math.max(w, h));
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
  };
}

/** JPEG at most 1600px on the long side. The original file is not uploaded. */
export async function resizeHousePhoto(file: Blob, maxEdge = HOUSE_PHOTO_MAX_EDGE): Promise<{ blob: Blob; width: number; height: number }> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not read that image"));
      el.src = url;
    });
    const size = fittedSize(img.naturalWidth, img.naturalHeight, maxEdge);
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Could not read that image");
    ctx.drawImage(img, 0, 0, size.width, size.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    if (!blob) throw new Error("Could not read that image");
    return { blob, width: size.width, height: size.height };
  } finally {
    URL.revokeObjectURL(url);
  }
}
