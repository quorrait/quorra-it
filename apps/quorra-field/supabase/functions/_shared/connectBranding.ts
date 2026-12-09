import { cssHex, explicitAccent, type BrandingBusiness } from "./brandAccent.ts";
import { clientStripeMessage } from "./stripeError.ts";

export { brandingChanged, cssHex, explicitAccent, type BrandingBusiness } from "./brandAccent.ts";

/**
 * Contractor branding on a connected Stripe account.
 *
 * Checkout, the Billing Portal, and Stripe-hosted invoices use the connected
 * account's branding. With none set, Checkout shows the platform icon.
 * Accounts v2 stores it on configuration.merchant.branding (icon, logo,
 * primary_color, secondary_color). Checked against the Accounts v2 update
 * reference and the Files API (Stripe-Version 2026-11-18.endive).
 *
 * The v2 update is a platform call (account id in the URL, no Stripe-Account
 * header). File ids in that call are the platform's files. Uploading with
 * Stripe-Account puts the file on the connected account, and v2 then returns
 * "No such file upload". business_icon and business_logo for v2 are uploaded
 * on the platform. v1 settings.branding still needs the file on the connected
 * account, so that fallback uploads again with Stripe-Account.
 *
 * primary_color is Stripe's brand color: invoices, receipts, and the portal.
 * The branding guide does not apply it to Checkout. secondary_color is the
 * accent color, which Checkout does use, described as a background on pages.
 * The accent stays on primary_color. secondary_color is white so the Checkout
 * page is not painted with that accent. A Checkout Session then sets
 * button_color to the accent and background_color to white.
 *
 * An account Stripe cannot update through v2 is updated with v1 settings.branding.
 * A missing file is not that case: the same ids would be missing there too.
 *
 * No logo: do nothing. Quorra Dispatch's mark and default colors are never sent.
 * A Stripe failure is logged and returned. Callers must not fail Connect or a payment.
 */

/** Version the branding fields and Checkout branding_settings were checked against. Account create stays on STRIPE_V2_VERSION. */
export const STRIPE_BRANDING_VERSION = "2026-11-18.endive";

/** Checkout page background. Not the contractor's accent. */
export const CHECKOUT_BACKGROUND = "#FFFFFF";

/**
 * Brand color for invoices and the portal, and a white accent so Checkout's
 * page background is not the contractor's color. Null when they have not saved an accent.
 */
export function accountBrandingColors(accent: string | null): { primary_color: string; secondary_color: string } | null {
  if (!accent) return null;
  return { primary_color: accent, secondary_color: CHECKOUT_BACKGROUND };
}

const BRAND_STAMP = "dispatch_branding";
const BRAND_FILES = "dispatch_brand_files";
const MIN_PX = 128;
const MAX_LONG = 512;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_DATA_URL_CHARS = 1_500_000;
const SYNC_TIMEOUT_MS = 15_000;

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8Array;
}

export type BrandingSyncResult =
  | { ok: true; status: "no_logo" | "unchanged" | "not_connected" }
  | { ok: true; status: "updated"; via: "v2" | "v1" }
  | { ok: false; status: "error" };

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

export function v2MerchantBrandingBody(input: {
  icon?: string;
  logo?: string;
  color?: string | null;
  metadata: Record<string, string>;
}): Record<string, unknown> {
  const branding: Record<string, string> = {};
  if (input.icon) branding.icon = input.icon;
  if (input.logo) branding.logo = input.logo;
  const colors = accountBrandingColors(input.color ?? null);
  if (colors) {
    branding.primary_color = colors.primary_color;
    branding.secondary_color = colors.secondary_color;
  }
  return {
    metadata: input.metadata,
    configuration: { merchant: { branding } },
    include: ["configuration.merchant"],
  };
}

export function v1BrandingForm(input: {
  icon?: string;
  logo?: string;
  color?: string | null;
  metadata: Record<string, string>;
}): URLSearchParams {
  const params = new URLSearchParams();
  if (input.icon) params.set("settings[branding][icon]", input.icon);
  if (input.logo) params.set("settings[branding][logo]", input.logo);
  const colors = accountBrandingColors(input.color ?? null);
  if (colors) {
    params.set("settings[branding][primary_color]", colors.primary_color);
    params.set("settings[branding][secondary_color]", colors.secondary_color);
  }
  for (const [key, value] of Object.entries(input.metadata)) {
    if (value) params.set(`metadata[${key}]`, value);
  }
  return params;
}

export interface SessionBrand {
  name?: string | null;
  accent?: string | null;
  icon?: string | null;
  logo?: string | null;
}

/** Icon and logo already stored on the account. Re-sending either id is rejected. */
export function currentBrandingFiles(account: unknown): { icon: string | null; logo: string | null } {
  const branding = account && typeof account === "object"
    ? (account as { settings?: { branding?: { icon?: unknown; logo?: unknown } } }).settings?.branding
    : undefined;
  return { icon: brandingFileId(branding?.icon), logo: brandingFileId(branding?.logo) };
}

/** Drop a file id Stripe has already attached as this account's icon or logo. */
export function fileIdToSend(fileId: string, current: { icon: string | null; logo: string | null }): string | undefined {
  if (!fileId || fileId === current.icon || fileId === current.logo) return undefined;
  return fileId;
}

/** File id from a v1 account's settings.branding icon or logo, which may be a string or an expanded file. */
export function brandingFileId(value: unknown): string | null {
  if (typeof value === "string" && value.startsWith("file_")) return value;
  if (value && typeof value === "object" && typeof (value as { id?: unknown }).id === "string") {
    const id = (value as { id: string }).id;
    return id.startsWith("file_") ? id : null;
  }
  return null;
}

/**
 * Per-session Checkout brand. display_name overrides the name at the top of the page.
 * button_color is the accent. background_color stays white. Icon and logo are the
 * files already stored on the account from the last sync.
 * Returns null when there is nothing of the contractor's to show.
 */
export function checkoutBrandingSettings(brand: SessionBrand): Record<string, unknown> | null {
  const settings: Record<string, unknown> = {};
  const name = (brand.name ?? "").trim().slice(0, 100);
  if (name) settings.display_name = name;
  const accent = cssHex(brand.accent);
  if (accent) settings.button_color = accent;
  if (name || accent) settings.background_color = CHECKOUT_BACKGROUND;
  if (brand.icon) settings.icon = { type: "file", file: brand.icon };
  if (brand.logo) settings.logo = { type: "file", file: brand.logo };
  return Object.keys(settings).length ? settings : null;
}

export function withoutBrandingFiles(settings: Record<string, unknown>): Record<string, unknown> {
  const next = { ...settings };
  delete next.icon;
  delete next.logo;
  return next;
}

function errorText(error: unknown): string {
  if (!error || typeof error !== "object") return "";
  const e = error as { message?: string; raw?: { message?: string }; error?: { message?: string } };
  return `${e.raw?.message ?? ""} ${e.error?.message ?? ""} ${e.message ?? ""}`;
}

/** "drop" removes branding_settings. "files" retries without icon and logo. */
export function brandingSettingsRejected(error: unknown): "drop" | "files" | null {
  const message = errorText(error);
  if (/no such file upload/i.test(message)) return "files";
  if (/invalid api version|invalid stripe-version|unknown api version/i.test(message)) return "drop";
  if (/branding_settings/i.test(message) && /unknown parameter|unrecognized|not allowed|unknown field/i.test(message)) return "drop";
  return null;
}

/**
 * Creates a Checkout Session with branding_settings when we have a brand.
 * A rejected brand field is logged and the session is created without it.
 * The plain retry uses a different idempotency key so Stripe does not replay the error.
 */
export async function createBrandedCheckout<T>(
  create: (input: { branding_settings?: Record<string, unknown>; idempotencyKey?: string; apiVersion?: string }) => Promise<T>,
  brand: SessionBrand | null,
  idempotencyKey?: string,
): Promise<T> {
  const settings = brand ? checkoutBrandingSettings(brand) : null;
  if (!settings) return create({ idempotencyKey });
  try {
    return await create({ branding_settings: settings, idempotencyKey, apiVersion: STRIPE_BRANDING_VERSION });
  } catch (e) {
    const kind = brandingSettingsRejected(e);
    if (!kind) throw e;
    console.error("checkout branding skipped", e);
    if (kind === "files") {
      try {
        return await create({
          branding_settings: withoutBrandingFiles(settings),
          idempotencyKey: idempotencyKey ? `${idempotencyKey}-nofile` : undefined,
          apiVersion: STRIPE_BRANDING_VERSION,
        });
      } catch (again) {
        if (!brandingSettingsRejected(again)) throw again;
        console.error("checkout branding skipped", again);
      }
    }
    return create({ idempotencyKey: idempotencyKey ? `${idempotencyKey}-plain` : undefined });
  }
}

/** Name and accent from Dispatch. Icon and logo from the connected account, if that read works. */
export async function checkoutBrandFromAccount(
  business: BrandingBusiness & { name?: unknown },
  retrieve: () => Promise<unknown>,
): Promise<SessionBrand> {
  const brand: SessionBrand = {
    name: typeof business.name === "string" ? business.name : null,
    accent: explicitAccent(business),
    icon: null,
    logo: null,
  };
  try {
    const json = await retrieve();
    const branding = json && typeof json === "object"
      ? (json as { settings?: { branding?: { icon?: unknown; logo?: unknown } } }).settings?.branding
      : undefined;
    brand.icon = brandingFileId(branding?.icon);
    brand.logo = brandingFileId(branding?.logo);
  } catch (e) {
    console.error("checkout brand lookup failed", e);
  }
  return brand;
}

export function stripeErrorCode(body: unknown): string {
  const record = body && typeof body === "object" ? body as { code?: string; error?: { code?: string } } : {};
  return record.error?.code || record.code || "";
}

function stripeErrorMessage(body: unknown): string {
  const record = body && typeof body === "object" ? body as { message?: string; error?: { message?: string } } : {};
  return record.error?.message || record.message || "";
}

/** The v2 call cannot see this file. Uploading in the other account context is the fix, not a v1 retry with the same id. */
export function fileUploadMissing(body: unknown): boolean {
  return /no such file upload/i.test(stripeErrorMessage(body));
}

/** v2 cannot update this account, so settings.branding on v1 is the way through. */
export function v2BrandingNeedsV1(status: number, body: unknown): boolean {
  if (fileUploadMissing(body)) return false;
  if (status === 404) return true;
  if (status !== 400) return false;
  const code = stripeErrorCode(body);
  if (
    code === "account_not_yet_compatible_with_v2"
    || code === "v1_account_instead_of_v2_account"
    || code === "accounts_v2_access_blocked"
    || code === "non_connect_platform_accounts_v2_access_blocked"
  ) return true;
  return code === "parameter_unknown" && stripeErrorMessage(body).toLowerCase().includes("branding");
}

export function stringMap(value: unknown): Record<string, string> {
  const source = record(value);
  if (!source) return {};
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(source)) {
    if (typeof item === "string") out[key] = item;
  }
  return out;
}

export type BrandingFileHome = "platform" | "connected";

export function encodeBrandFiles(logoHash: string, iconId: string, logoId: string, where: BrandingFileHome): string {
  return `${logoHash}|${iconId}|${logoId}|${where}`;
}

export function decodeBrandFiles(value: string | undefined): { logoHash: string; iconId: string; logoId: string; where: BrandingFileHome } | null {
  if (!value) return null;
  const [logoHash, iconId, logoId, where] = value.split("|");
  if (!logoHash || logoHash.length !== 64 || !logoId) return null;
  if (where !== "platform" && where !== "connected") return null;
  return { logoHash, iconId: iconId ?? "", logoId, where };
}

export function decodeDataUrl(value: string): { mime: "image/png" | "image/jpeg"; bytes: Uint8Array } | null {
  if (value.length > MAX_DATA_URL_CHARS) return null;
  const match = /^data:image\/(png|jpeg|jpg);base64,([a-z0-9+/=\s]+)$/i.exec(value.trim());
  if (!match) return null;
  try {
    const binary = atob(match[2].replace(/\s/g, ""));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    if (!bytes.length) return null;
    return { mime: match[1].toLowerCase() === "png" ? "image/png" : "image/jpeg", bytes };
  } catch {
    return null;
  }
}

export function jpegSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let i = 2;
  while (i + 3 < bytes.length) {
    if (bytes[i] !== 0xff) return null;
    while (i < bytes.length && bytes[i] === 0xff) i++;
    if (i >= bytes.length) return null;
    const marker = bytes[i];
    i++;
    if (marker === 0xd9 || marker === 0xda) return null;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (i + 1 >= bytes.length) return null;
    const len = (bytes[i] << 8) | bytes[i + 1];
    if (len < 2 || i + len > bytes.length) return null;
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (len < 7) return null;
      const height = (bytes[i + 3] << 8) | bytes[i + 4];
      const width = (bytes[i + 5] << 8) | bytes[i + 6];
      if (!width || !height) return null;
      return { width, height };
    }
    i += len;
  }
  return null;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function u32(bytes: Uint8Array, offset: number): number {
  return new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0);
}

async function zlib(raw: Uint8Array, compress: boolean): Promise<Uint8Array> {
  // Read while writing. Waiting to read until the write finishes deadlocks once the buffer fills.
  const stream = compress ? new CompressionStream("deflate") : new DecompressionStream("deflate");
  const collected = new Response(stream.readable).arrayBuffer();
  const writer = stream.writable.getWriter();
  const step = 16 * 1024;
  for (let i = 0; i < raw.length; i += step) await writer.write(raw.slice(i, Math.min(raw.length, i + step)));
  await writer.close();
  return new Uint8Array(await collected);
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  const crc = crc32(out.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crc);
  return out;
}

export async function writePng(img: RgbaImage): Promise<Uint8Array> {
  const stride = img.width * 4;
  const raw = new Uint8Array(img.height * (stride + 1));
  for (let y = 0; y < img.height; y++) {
    const start = y * (stride + 1);
    raw[start] = 0;
    raw.set(img.data.subarray(y * stride, (y + 1) * stride), start + 1);
  }
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, img.width);
  view.setUint32(4, img.height);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const parts = [
    Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", await zlib(raw, true)),
    pngChunk("IEND", new Uint8Array()),
  ];
  const size = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function unfilter(scanlines: Uint8Array, height: number, stride: number, bpp: number): Uint8Array {
  const out = new Uint8Array(height * stride);
  const rowBytes = stride + 1;
  if (scanlines.length < height * rowBytes) throw new Error("short png");
  for (let y = 0; y < height; y++) {
    const filter = scanlines[y * rowBytes];
    const row = y * rowBytes + 1;
    const dest = y * stride;
    const prev = y > 0 ? dest - stride : -1;
    for (let x = 0; x < stride; x++) {
      const left = x >= bpp ? out[dest + x - bpp] : 0;
      const up = prev >= 0 ? out[prev + x] : 0;
      const upLeft = prev >= 0 && x >= bpp ? out[prev + x - bpp] : 0;
      const raw = scanlines[row + x];
      let value = raw;
      if (filter === 1) value = raw + left;
      else if (filter === 2) value = raw + up;
      else if (filter === 3) value = raw + Math.floor((left + up) / 2);
      else if (filter === 4) value = raw + paeth(left, up, upLeft);
      else if (filter !== 0) throw new Error("bad png filter");
      out[dest + x] = value & 255;
    }
  }
  return out;
}

function expandRgba(samples: Uint8Array, width: number, height: number, colorType: number, palette: Uint8Array | null, transparency: Uint8Array | null): Uint8Array {
  const count = width * height;
  const out = new Uint8Array(count * 4);
  if (colorType === 6) {
    out.set(samples.subarray(0, count * 4));
    return out;
  }
  if (colorType === 2) {
    for (let i = 0; i < count; i++) {
      out[i * 4] = samples[i * 3];
      out[i * 4 + 1] = samples[i * 3 + 1];
      out[i * 4 + 2] = samples[i * 3 + 2];
      out[i * 4 + 3] = 255;
    }
    return out;
  }
  if (colorType === 0) {
    for (let i = 0; i < count; i++) {
      out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = samples[i];
      out[i * 4 + 3] = 255;
    }
    return out;
  }
  if (colorType === 4) {
    for (let i = 0; i < count; i++) {
      out[i * 4] = out[i * 4 + 1] = out[i * 4 + 2] = samples[i * 2];
      out[i * 4 + 3] = samples[i * 2 + 1];
    }
    return out;
  }
  if (!palette) throw new Error("png palette missing");
  for (let i = 0; i < count; i++) {
    const index = samples[i];
    const at = index * 3;
    out[i * 4] = palette[at] ?? 0;
    out[i * 4 + 1] = palette[at + 1] ?? 0;
    out[i * 4 + 2] = palette[at + 2] ?? 0;
    out[i * 4 + 3] = transparency && index < transparency.length ? transparency[index] : 255;
  }
  return out;
}

export async function readPng(bytes: Uint8Array): Promise<RgbaImage | null> {
  try {
    if (bytes.length < 8) return null;
    const sig = [137, 80, 78, 71, 13, 10, 26, 10];
    for (let i = 0; i < sig.length; i++) if (bytes[i] !== sig[i]) return null;
    let width = 0;
    let height = 0;
    let colorType = -1;
    let palette: Uint8Array | null = null;
    let transparency: Uint8Array | null = null;
    const idat: Uint8Array[] = [];
    let offset = 8;
    while (offset + 12 <= bytes.length) {
      const length = u32(bytes, offset);
      if (length < 0 || offset + 12 + length > bytes.length) return null;
      const typeBytes = bytes.subarray(offset + 4, offset + 8);
      const type = String.fromCharCode(typeBytes[0], typeBytes[1], typeBytes[2], typeBytes[3]);
      const data = bytes.subarray(offset + 8, offset + 8 + length);
      const expected = u32(bytes, offset + 8 + length);
      const signed = new Uint8Array(4 + length);
      signed.set(typeBytes, 0);
      signed.set(data, 4);
      if (crc32(signed) !== expected) return null;
      const critical = type[0] >= "A" && type[0] <= "Z";
      if (type === "IHDR") {
        if (length < 13) return null;
        width = u32(data, 0);
        height = u32(data, 4);
        if (!width || !height || width > 8000 || height > 8000) return null;
        if (data[8] !== 8 || data[10] !== 0 || data[11] !== 0 || data[12] !== 0) return null;
        colorType = data[9];
      } else if (type === "PLTE") {
        palette = data.slice();
      } else if (type === "tRNS") {
        transparency = data.slice();
      } else if (type === "IDAT") {
        idat.push(data.slice());
      } else if (type === "IEND") {
        break;
      } else if (critical) {
        return null;
      }
      offset += 12 + length;
    }
    const bpp = colorType === 0 || colorType === 3 ? 1 : colorType === 4 ? 2 : colorType === 2 ? 3 : colorType === 6 ? 4 : 0;
    if (!bpp || !idat.length || !width || !height) return null;
    const compressed = concatBytes(idat);
    const scanlines = await zlib(compressed, false);
    const stride = width * bpp;
    const samples = unfilter(scanlines, height, stride, bpp);
    return { width, height, data: expandRgba(samples, width, height, colorType, palette, transparency) };
  } catch {
    return null;
  }
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const size = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function scaleLongSide(img: RgbaImage, maxLong: number): RgbaImage {
  const long = Math.max(img.width, img.height);
  if (long <= maxLong) return img;
  const scale = maxLong / long;
  let width = Math.max(1, Math.round(img.width * scale));
  let height = Math.max(1, Math.round(img.height * scale));
  if (width > maxLong) {
    height = Math.max(1, Math.round(height * maxLong / width));
    width = maxLong;
  }
  if (height > maxLong) {
    width = Math.max(1, Math.round(width * maxLong / height));
    height = maxLong;
  }
  return resize(img, width, height);
}

function resize(img: RgbaImage, width: number, height: number): RgbaImage {
  if (img.width === width && img.height === height) return img;
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const sy = Math.min(img.height - 1, Math.max(0, (y + 0.5) * img.height / height - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(img.height - 1, y0 + 1);
    const fy = sy - y0;
    for (let x = 0; x < width; x++) {
      const sx = Math.min(img.width - 1, Math.max(0, (x + 0.5) * img.width / width - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(img.width - 1, x0 + 1);
      const fx = sx - x0;
      const i = (y * width + x) * 4;
      for (let c = 0; c < 4; c++) {
        const p00 = img.data[(y0 * img.width + x0) * 4 + c];
        const p10 = img.data[(y0 * img.width + x1) * 4 + c];
        const p01 = img.data[(y1 * img.width + x0) * 4 + c];
        const p11 = img.data[(y1 * img.width + x1) * 4 + c];
        data[i + c] = Math.round(p00 * (1 - fx) * (1 - fy) + p10 * fx * (1 - fy) + p01 * (1 - fx) * fy + p11 * fx * fy);
      }
    }
  }
  return { width, height, data };
}

function fillCanvas(width: number, height: number, fill: [number, number, number, number]): RgbaImage {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = fill[0];
    data[i + 1] = fill[1];
    data[i + 2] = fill[2];
    data[i + 3] = fill[3];
  }
  return { width, height, data };
}

function blit(dst: RgbaImage, src: RgbaImage, flattenOnWhite: boolean) {
  const ox = Math.floor((dst.width - src.width) / 2);
  const oy = Math.floor((dst.height - src.height) / 2);
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      const dx = ox + x;
      const dy = oy + y;
      if (dx < 0 || dy < 0 || dx >= dst.width || dy >= dst.height) continue;
      const si = (y * src.width + x) * 4;
      const di = (dy * dst.width + dx) * 4;
      if (!flattenOnWhite) {
        dst.data[di] = src.data[si];
        dst.data[di + 1] = src.data[si + 1];
        dst.data[di + 2] = src.data[si + 2];
        dst.data[di + 3] = src.data[si + 3];
        continue;
      }
      const alpha = src.data[si + 3] / 255;
      dst.data[di] = Math.round(src.data[si] * alpha + 255 * (1 - alpha));
      dst.data[di + 1] = Math.round(src.data[si + 1] * alpha + 255 * (1 - alpha));
      dst.data[di + 2] = Math.round(src.data[si + 2] * alpha + 255 * (1 - alpha));
      dst.data[di + 3] = 255;
    }
  }
}

/** Square icon, at least 128px, logo centered on white. Stripe rejects a non-square icon. */
export function fitIcon(img: RgbaImage, maxLong = MAX_LONG): RgbaImage {
  const fitted = scaleLongSide(img, maxLong);
  const side = Math.max(MIN_PX, fitted.width, fitted.height);
  const canvas = fillCanvas(side, side, [255, 255, 255, 255]);
  blit(canvas, fitted, true);
  return canvas;
}

/** Logo kept in proportion. A short or narrow image is padded so both sides are at least 128px. */
export function fitLogo(img: RgbaImage, maxLong = MAX_LONG): RgbaImage {
  const fitted = scaleLongSide(img, maxLong);
  const width = Math.max(MIN_PX, fitted.width);
  const height = Math.max(MIN_PX, fitted.height);
  if (width === fitted.width && height === fitted.height) return fitted;
  const canvas = fillCanvas(width, height, [0, 0, 0, 0]);
  blit(canvas, fitted, false);
  return canvas;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes.slice());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function encodePair(img: RgbaImage, maxLong: number): Promise<{ icon: Uint8Array; logo: Uint8Array }> {
  return {
    icon: await writePng(fitIcon(img, maxLong)),
    logo: await writePng(fitLogo(img, maxLong)),
  };
}

export async function brandingPngs(img: RgbaImage): Promise<{ icon: Uint8Array; logo: Uint8Array }> {
  let maxLong = MAX_LONG;
  let last = await encodePair(img, maxLong);
  while ((last.icon.length > MAX_FILE_BYTES || last.logo.length > MAX_FILE_BYTES) && maxLong > MIN_PX) {
    maxLong = Math.max(MIN_PX, Math.floor(maxLong * 0.75));
    last = await encodePair(img, maxLong);
    if (maxLong === MIN_PX) break;
  }
  return last;
}

interface PreparedFiles {
  icon: Uint8Array | null;
  logo: Uint8Array;
  iconType: string;
  logoType: string;
  logoHash: string;
  stamp: string;
}

async function prepareFiles(logo: string, accent: string | null): Promise<PreparedFiles | "empty" | "unreadable"> {
  const trimmed = logo.trim();
  if (!trimmed) return "empty";
  const decoded = decodeDataUrl(trimmed);
  if (!decoded) return "unreadable";
  let icon: Uint8Array | null = null;
  let logoBytes: Uint8Array;
  let iconType = "image/png";
  let logoType = decoded.mime;
  if (decoded.mime === "image/png") {
    const image = await readPng(decoded.bytes);
    if (!image) return "unreadable";
    const encoded = await brandingPngs(image);
    if (encoded.icon.length > MAX_FILE_BYTES || encoded.logo.length > MAX_FILE_BYTES) return "unreadable";
    icon = encoded.icon;
    logoBytes = encoded.logo;
    logoType = "image/png";
  } else {
    const size = jpegSize(decoded.bytes);
    if (!size || size.width < MIN_PX || size.height < MIN_PX || decoded.bytes.length > MAX_FILE_BYTES) return "unreadable";
    logoBytes = decoded.bytes;
    if (size.width === size.height) {
      icon = decoded.bytes;
      iconType = "image/jpeg";
    }
  }
  const imageBytes = concatBytes(icon ? [icon, logoBytes] : [logoBytes]);
  const logoHash = await sha256Hex(imageBytes);
  const colors = accountBrandingColors(accent);
  const stamp = await sha256Hex(concatBytes([
    imageBytes,
    Uint8Array.of(0),
    new TextEncoder().encode(`${accent ?? ""}|${colors?.primary_color ?? ""}|${colors?.secondary_color ?? ""}`),
  ]));
  return { icon, logo: logoBytes, iconType, logoType, logoHash, stamp };
}

function multipart(purpose: string, filename: string, type: string, bytes: Uint8Array): { contentType: string; body: Uint8Array } {
  const boundary = `----qd${crypto.randomUUID().replace(/-/g, "")}`;
  const head = new TextEncoder().encode(
    `--${boundary}\r\nContent-Disposition: form-data; name="purpose"\r\n\r\n${purpose}\r\n` +
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${type}\r\n\r\n`,
  );
  const tail = new TextEncoder().encode(`\r\n--${boundary}--\r\n`);
  return { contentType: `multipart/form-data; boundary=${boundary}`, body: concatBytes([head, bytes, tail]) };
}

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return {};
  try { return JSON.parse(text); } catch { return { message: text.slice(0, 300) }; }
}

function logFailure(status: number, body: unknown) {
  const message = clientStripeMessage(stripeErrorMessage(body) || `Stripe request failed (${status})`);
  console.error("stripe branding sync failed", status, message);
}

async function stripeCall(
  fetchImpl: FetchLike,
  secret: string,
  url: string,
  method: "GET" | "POST",
  signal: AbortSignal,
  extra?: { body?: BodyInit; contentType?: string; stripeAccount?: string; version?: string },
): Promise<{ status: number; json: unknown }> {
  const headers: Record<string, string> = { Authorization: `Bearer ${secret}` };
  if (extra?.contentType) headers["Content-Type"] = extra.contentType;
  if (extra?.stripeAccount) headers["Stripe-Account"] = extra.stripeAccount;
  if (extra?.version) headers["Stripe-Version"] = extra.version;
  const res = await fetchImpl(url, { method, headers, body: extra?.body, signal });
  return { status: res.status, json: await readBody(res) };
}

async function uploadFile(
  fetchImpl: FetchLike,
  secret: string,
  accountId: string,
  purpose: "business_icon" | "business_logo",
  bytes: Uint8Array,
  type: string,
  signal: AbortSignal,
  where: BrandingFileHome,
): Promise<string | null> {
  const filename = `${purpose === "business_icon" ? "icon" : "logo"}.${type === "image/jpeg" ? "jpg" : "png"}`;
  const form = multipart(purpose, filename, type, bytes);
  const { status, json } = await stripeCall(fetchImpl, secret, "https://files.stripe.com/v1/files", "POST", signal, {
    body: form.body as unknown as BodyInit,
    contentType: form.contentType,
    stripeAccount: where === "connected" ? accountId : undefined,
  });
  const id = json && typeof json === "object" ? (json as { id?: string }).id : "";
  if (status < 200 || status >= 300 || !id) {
    logFailure(status, json);
    return null;
  }
  return id;
}

function brandingUpdate(
  prepared: PreparedFiles,
  accent: string | null,
  metadata: Record<string, string>,
  files: { iconId: string; logoId: string },
  where: BrandingFileHome,
  current: { icon: string | null; logo: string | null },
) {
  return {
    icon: fileIdToSend(files.iconId, current),
    logo: fileIdToSend(files.logoId, current),
    color: accent,
    metadata: {
      ...metadata,
      [BRAND_STAMP]: prepared.stamp,
      [BRAND_FILES]: encodeBrandFiles(prepared.logoHash, files.iconId, files.logoId, where),
    },
  };
}

async function uploadBrandingFiles(
  fetchImpl: FetchLike,
  secret: string,
  accountId: string,
  prepared: PreparedFiles,
  signal: AbortSignal,
  where: BrandingFileHome,
): Promise<{ iconId: string; logoId: string } | null> {
  let iconId = "";
  if (prepared.icon) {
    const uploaded = await uploadFile(fetchImpl, secret, accountId, "business_icon", prepared.icon, prepared.iconType, signal, where);
    if (!uploaded) return null;
    iconId = uploaded;
  }
  const logoId = await uploadFile(fetchImpl, secret, accountId, "business_logo", prepared.logo, prepared.logoType, signal, where);
  if (!logoId) return null;
  return { iconId, logoId };
}

export async function syncContractorBranding(
  secret: string,
  accountId: string,
  business: BrandingBusiness,
  fetchImpl: FetchLike = fetch,
): Promise<BrandingSyncResult> {
  try {
    return await syncInner(secret, accountId, business, fetchImpl);
  } catch (e) {
    console.error("stripe branding sync failed", e);
    return { ok: false, status: "error" };
  }
}

async function syncInner(
  secret: string,
  accountId: string,
  business: BrandingBusiness,
  fetchImpl: FetchLike,
): Promise<BrandingSyncResult> {
  const account = accountId.trim();
  if (!account) return { ok: true, status: "not_connected" };
  const accent = explicitAccent(business);
  const prepared = await prepareFiles(business.logo ?? "", accent);
  if (prepared === "empty") return { ok: true, status: "no_logo" };
  if (prepared === "unreadable") {
    console.error("stripe branding sync failed", "logo is missing, not a png or jpeg, or smaller than Stripe allows");
    return { ok: false, status: "error" };
  }

  const signal = AbortSignal.timeout(SYNC_TIMEOUT_MS);
  const current = await stripeCall(fetchImpl, secret, `https://api.stripe.com/v1/accounts/${encodeURIComponent(account)}`, "GET", signal);
  if (current.status === 404) {
    logFailure(current.status, current.json);
    return { ok: false, status: "error" };
  }
  if (current.status < 200 || current.status >= 300) {
    logFailure(current.status, current.json);
    return { ok: false, status: "error" };
  }
  const metadata = stringMap((current.json as { metadata?: unknown }).metadata);
  const attached = currentBrandingFiles(current.json);

  if (metadata[BRAND_STAMP] === prepared.stamp) return { ok: true, status: "unchanged" };

  const cached = decodeBrandFiles(metadata[BRAND_FILES]);
  const sameLogo = cached?.logoHash === prepared.logoHash ? cached : null;
  // A new logo needs new files. The same logo keeps the ids already on the account,
  // and those ids are left out of the update so Stripe does not reject them as already attached.
  const platform = sameLogo?.where === "platform"
    ? { iconId: sameLogo.iconId, logoId: sameLogo.logoId }
    : await uploadBrandingFiles(fetchImpl, secret, account, prepared, signal, "platform");
  if (!platform || !platform.logoId || (prepared.icon && !platform.iconId)) return { ok: false, status: "error" };

  // The stamp rides on the branding update. Stripe rejects the whole body on 400,
  // so a failed call does not leave dispatch_branding set.
  const v2 = await stripeCall(
    fetchImpl,
    secret,
    `https://api.stripe.com/v2/core/accounts/${encodeURIComponent(account)}`,
    "POST",
    signal,
    {
      body: JSON.stringify(v2MerchantBrandingBody(brandingUpdate(prepared, accent, metadata, platform, "platform", attached))),
      contentType: "application/json",
      version: STRIPE_BRANDING_VERSION,
    },
  );
  if (v2.status >= 200 && v2.status < 300) return { ok: true, status: "updated", via: "v2" };
  if (!v2BrandingNeedsV1(v2.status, v2.json)) {
    logFailure(v2.status, v2.json);
    return { ok: false, status: "error" };
  }
  const connected = sameLogo?.where === "connected"
    ? { iconId: sameLogo.iconId, logoId: sameLogo.logoId }
    : await uploadBrandingFiles(fetchImpl, secret, account, prepared, signal, "connected");
  if (!connected || !connected.logoId || (prepared.icon && !connected.iconId)) return { ok: false, status: "error" };
  const v1 = await stripeCall(
    fetchImpl,
    secret,
    `https://api.stripe.com/v1/accounts/${encodeURIComponent(account)}`,
    "POST",
    signal,
    { body: v1BrandingForm(brandingUpdate(prepared, accent, metadata, connected, "connected", attached)).toString(), contentType: "application/x-www-form-urlencoded" },
  );
  if (v1.status >= 200 && v1.status < 300) return { ok: true, status: "updated", via: "v1" };
  logFailure(v1.status, v1.json);
  return { ok: false, status: "error" };
}
