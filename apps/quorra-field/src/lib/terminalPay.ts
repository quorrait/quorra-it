import { Capacitor } from "@capacitor/core";
import type { PluginListenerHandle } from "@capacitor/core";
import { StripeTerminal, TerminalConnectTypes, TerminalEventsEnum } from "@capacitor-community/stripe-terminal";
import { TapToPayEducation } from "@quorra/tap-to-pay-education";
import { demoMode, supabase } from "./supabase";
import { iosTapToPayEntitled, tapToPayDeviceBlocker, tapToPayMessage } from "./tapToPay";

async function callTerminal<T>(fn: string, body: object): Promise<T> {
  if (!supabase) throw new Error("Tap to Pay needs a live Stripe account. Use the QR code in the demo.");
  const { data, error } = await supabase.functions.invoke(fn, { body });
  if (error) {
    let m = "";
    try { const ctx = (error as { context?: Response }).context; if (ctx) m = (await ctx.json()).error ?? ""; } catch { /* ignore */ }
    throw new Error(m || error.message || "Tap to Pay didn't go through. Try again, or use the QR code.");
  }
  if (data && typeof data === "object" && "error" in data && data.error) throw new Error(String(data.error));
  return data as T;
}

/** Stripe Terminal asks for location before the reader can start. */
export function requestTapToPayLocation(): Promise<void> {
  if (typeof navigator === "undefined" || !navigator.geolocation) return Promise.resolve();
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      () => resolve(),
      () => reject(new Error("Allow location access so Tap to Pay can start, then try again.")),
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 60_000 },
    );
  });
}

let initialized = false;
let tokenListener: PluginListenerHandle | null = null;
let progressListeners: PluginListenerHandle[] = [];

async function ensureTokenListener(): Promise<void> {
  if (tokenListener) return;
  tokenListener = await StripeTerminal.addListener(TerminalEventsEnum.RequestedConnectionToken, async () => {
    const fresh = await callTerminal<{ secret: string }>("terminal-connection-token", {});
    await StripeTerminal.setConnectionToken({ token: fresh.secret });
  });
}

/** Initialize the Terminal SDK once for this app session. */
export async function initializeTapToPay(): Promise<{ locationId: string; merchantName: string }> {
  await ensureTokenListener();
  const boot = await callTerminal<{ secret: string; location_id: string; merchant_name?: string }>("terminal-connection-token", {});
  if (!initialized) {
    await StripeTerminal.initialize({ isTest: false });
    initialized = true;
  }
  return { locationId: boot.location_id, merchantName: boot.merchant_name || "Business" };
}

async function watchSetupProgress(onStatus?: (message: string) => void): Promise<void> {
  await clearProgressListeners();
  const say = (m: string) => onStatus?.(m);
  progressListeners = await Promise.all([
    StripeTerminal.addListener(TerminalEventsEnum.StartInstallingUpdate, () => {
      say("Setting up Tap to Pay on this phone. This can take a few minutes.");
    }),
    StripeTerminal.addListener(TerminalEventsEnum.ReaderSoftwareUpdateProgress, ({ progress }) => {
      const pct = Math.max(0, Math.min(100, Math.round((progress ?? 0) * 100)));
      say(`Setting up Tap to Pay on this phone (${pct}%). This can take a few minutes.`);
    }),
    StripeTerminal.addListener(TerminalEventsEnum.FinishInstallingUpdate, () => {
      say("Tap to Pay is ready on this phone.");
    }),
  ]);
}

async function clearProgressListeners(): Promise<void> {
  await Promise.all(progressListeners.map((handle) => handle.remove().catch(() => undefined)));
  progressListeners = [];
}

/** Apple's How to Tap overlay on iOS 18+. False means the in-app fallback should stay on screen. */
export async function presentHowToTap(): Promise<boolean> {
  if (Capacitor.getPlatform() !== "ios") return false;
  try {
    const { presented } = await TapToPayEducation.showHowToTap();
    return Boolean(presented);
  } catch {
    return false;
  }
}

export async function phoneHasNfc(): Promise<boolean | null> {
  if (Capacitor.getPlatform() !== "android") return null;
  try {
    const { hasNfc } = await TapToPayEducation.hasNfc();
    return Boolean(hasNfc);
  } catch {
    return null;
  }
}

/** Stop an in-flight discover or collect, including when the payment sheet closes. */
export async function cancelTapToPay(): Promise<void> {
  await StripeTerminal.cancelCollectPaymentMethod().catch(() => undefined);
  await StripeTerminal.cancelDiscoverReaders().catch(() => undefined);
}

/** Discover the phone's Tap to Pay reader, take the invoice amount, then disconnect. */
export async function collectTapToPay(
  invoiceId: string,
  onStatus?: (message: string) => void,
  merchantDisplayName?: string,
): Promise<void> {
  if (Capacitor.getPlatform() === "ios" && !iosTapToPayEntitled()) throw new Error("This phone can't take Tap to Pay.");
  if (demoMode || !supabase) throw new Error("Tap to Pay needs a live Stripe account. Use the QR code in the demo.");
  const deviceBlock = tapToPayDeviceBlocker({
    platform: Capacitor.getPlatform(),
    userAgent: typeof navigator === "undefined" ? "" : navigator.userAgent,
    hasNfc: await phoneHasNfc(),
  });
  if (deviceBlock) throw new Error(deviceBlock);
  const say = (m: string) => onStatus?.(m);
  say("Allow location if your phone asks.");
  await requestTapToPayLocation();
  await watchSetupProgress(onStatus);
  try {
    say("Getting Tap to Pay ready...");
    const boot = await initializeTapToPay();
    if (Capacitor.getPlatform() === "ios") {
      say("Checking Apple's Tap to Pay terms...");
      const linked = await StripeTerminal.isTapToPayAccountLinked().catch(() => ({ isLinked: true }));
      if (!linked.isLinked) say("Accept Apple's Tap to Pay on iPhone terms if this iPhone asks.");
    }
    say("Looking for this phone...");
    const { readers } = await StripeTerminal.discoverReaders({
      type: TerminalConnectTypes.TapToPay,
      locationId: boot.locationId,
    });
    const reader = readers?.[0];
    if (!reader) throw new Error("This phone can't take Tap to Pay.");
    say("Connecting this phone. First-time setup can take a few minutes.");
    await StripeTerminal.connectReader({
      reader,
      merchantDisplayName: merchantDisplayName || boot.merchantName,
      autoReconnectOnUnexpectedDisconnect: true,
    });
    say(Capacitor.getPlatform() === "ios" ? "Hold the card at the top of the iPhone." : "Hold the card on the back of the phone.");
    const intent = await callTerminal<{ client_secret: string }>("terminal-payment-intent", { invoice_id: invoiceId });
    await StripeTerminal.collectPaymentMethod({ paymentIntent: intent.client_secret });
    await StripeTerminal.confirmPaymentIntent();
    say("Payment received.");
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e ?? "");
    throw new Error(tapToPayMessage(raw));
  } finally {
    await clearProgressListeners();
    await StripeTerminal.disconnectReader().catch(() => undefined);
  }
}
