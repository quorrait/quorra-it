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
  if (/not supported|unsupported|incompatible|doesn't support|does not support|no reader/.test(m)) return "This phone can't take Tap to Pay.";
  if (/demo/.test(m)) return raw!.trim();
  return raw!.trim();
}
