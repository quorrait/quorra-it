import { Capacitor } from "@capacitor/core";
import { parseUsAddress } from "./usAddress";

export type TapToPayOffer = "hidden" | "ready";

/**
 * App Store builds do not include the Tap to Pay entitlement (development only).
 * The button stays hidden unless a build sets VITE_IOS_TAP_TO_PAY=1 and signs with that entitlement.
 */
export function iosTapToPayEntitled(flag?: string): boolean {
  const value = flag ?? readTapToPayFlag();
  return value === "1";
}

function readTapToPayFlag(): string | undefined {
  const env = (import.meta as { env?: { VITE_IOS_TAP_TO_PAY?: string } }).env;
  return env?.VITE_IOS_TAP_TO_PAY;
}

/** Web never offers Tap to Pay. Android does. iOS does only when the entitlement is in the build. */
export function tapToPayOffer(
  platform = Capacitor.getPlatform(),
  native = Capacitor.isNativePlatform(),
  iosEntitled = iosTapToPayEntitled(),
): TapToPayOffer {
  if (!native || platform === "web") return "hidden";
  if (platform === "ios") return iosEntitled ? "ready" : "hidden";
  if (platform === "android") return "ready";
  return "hidden";
}

export interface IosVersion {
  major: number;
  minor: number;
}

/** "iPhone OS 18_4" from a WebView user agent. Null when this is not an iPhone. */
export function iosVersionFromUserAgent(ua: string): IosVersion | null {
  if (/iPad/i.test(ua)) return null;
  const match = ua.match(/iPhone OS\s+(\d+)[_.](\d+)/);
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]) };
}

/** Tap to Pay on iPhone needs iOS 18 or later. The phone itself must be an iPhone XS or newer. */
export function iosSupportsTapToPay(version: IosVersion | null): boolean {
  if (!version) return false;
  return version.major >= 18;
}

export function isIPhoneUserAgent(ua: string): boolean {
  return /iPhone/i.test(ua) && !/iPad/i.test(ua);
}

/** Android 13 or later from a WebView user agent. Null when this is not Android. */
export function androidVersionFromUserAgent(ua: string): number | null {
  const match = ua.match(/Android\s+(\d+)/i);
  if (!match) return null;
  return Number(match[1]);
}

/** Stripe Tap to Pay on Android requires Android 13 or later. */
export function androidSupportsTapToPay(version: number | null): boolean {
  return version != null && version >= 13;
}

/** Shown before the server call, in the same words the server uses for the address. */
export function tapToPayBlocker(input: { stripeConnected?: boolean; address?: string | null }): string | null {
  if (!input.stripeConnected) return "Connect Stripe before taking Tap to Pay.";
  if (!parseUsAddress(input.address)) return "Set your business address in Settings as street, city, state, and ZIP before using Tap to Pay.";
  return null;
}

/** Device checks that do not need the native reader SDK. */
export function tapToPayDeviceBlocker(input: {
  platform: string;
  userAgent: string;
  hasNfc?: boolean | null;
}): string | null {
  if (input.platform === "ios") {
    if (!isIPhoneUserAgent(input.userAgent)) return "Tap to Pay on iPhone works on iPhone, not iPad.";
    if (!iosSupportsTapToPay(iosVersionFromUserAgent(input.userAgent))) return "This iPhone needs iOS 18 or later for Tap to Pay.";
    return null;
  }
  if (input.platform === "android") {
    if (!androidSupportsTapToPay(androidVersionFromUserAgent(input.userAgent))) return "This phone needs Android 13 or later for Tap to Pay.";
    if (input.hasNfc === false) return "This phone can't take Tap to Pay.";
    return null;
  }
  return "This phone can't take Tap to Pay.";
}

/** Stripe and the phone throw a lot of different sentences. The sheet shows one of these. */
export function tapToPayMessage(raw?: string | null): string {
  const m = (raw ?? "").toLowerCase();
  if (!m) return "Tap to Pay didn't go through. Try again, or use the QR code.";
  if (/cancel/.test(m)) return "Tap to Pay was canceled.";
  if (/nfc/.test(m)) return "Turn on NFC in your phone settings, then try again.";
  if (/bluetooth/.test(m)) return "Turn on Bluetooth, then try again.";
  if (/location/.test(m)) return "Allow location access so Tap to Pay can start, then try again.";
  if (/osversionnotsupported|os version not supported|update to the latest ios|ios 17/.test(m)) return "Update this iPhone to the latest iOS version to use Tap to Pay on iPhone.";
  if (/not supported|unsupported|incompatible|doesn't support|does not support|no reader/.test(m)) return "This phone can't take Tap to Pay.";
  if (/demo/.test(m)) return raw!.trim();
  return raw!.trim();
}

/** Owners and managers accept Apple's Tap to Pay on iPhone terms for the business. */
export function canAcceptTapToPayTerms(role: string | null | undefined): boolean {
  return role === "Owner" || role === "Manager";
}

export const TAP_TO_PAY_ADMIN_MESSAGE = "Ask an owner or manager to enable Tap to Pay on iPhone. They accept Apple's terms for the business.";

export function tapToPayProductName(platform = Capacitor.getPlatform()): string {
  return platform === "ios" ? "Tap to Pay on iPhone" : "Tap to Pay";
}

const AWARE_KEY = "qd-ttp-aware";
const EDUCATED_KEY = "qd-ttp-educated";
const INTRODUCE_KEY = "qd-ttp-introduce";

function readFlag(key: string): boolean {
  try { return localStorage.getItem(key) === "1"; } catch { return false; }
}

function writeFlag(key: string, on: boolean) {
  try { if (on) localStorage.setItem(key, "1"); else localStorage.removeItem(key); } catch { /* ignore */ }
}

/** True after this phone has already shown the Tap to Pay awareness screen. */
export function tapToPayAwarenessSeen(): boolean {
  return readFlag(AWARE_KEY);
}

export function rememberTapToPayAwareness() {
  writeFlag(AWARE_KEY, true);
}

export function tapToPayEducationSeen(): boolean {
  return readFlag(EDUCATED_KEY);
}

export function rememberTapToPayEducation() {
  writeFlag(EDUCATED_KEY, true);
}

/** Set when Stripe onboarding returns, so the new merchant sees Tap to Pay next. */
export function markTapToPayIntroduce() {
  try { sessionStorage.setItem(INTRODUCE_KEY, "1"); } catch { /* ignore */ }
}

export function consumeTapToPayIntroduce(): boolean {
  try {
    const on = sessionStorage.getItem(INTRODUCE_KEY) === "1";
    if (on) sessionStorage.removeItem(INTRODUCE_KEY);
    return on;
  } catch {
    return false;
  }
}

export function tapToPayProgressLabel(progress: number | null | undefined, platform = Capacitor.getPlatform()): string {
  const name = tapToPayProductName(platform);
  if (progress == null || !Number.isFinite(progress)) return `Configuring ${name}. This can take a few minutes.`;
  const pct = Math.max(0, Math.min(100, Math.round(progress * (progress <= 1 ? 100 : 1))));
  return `Configuring ${name} (${pct}%). This can take a few minutes.`;
}
