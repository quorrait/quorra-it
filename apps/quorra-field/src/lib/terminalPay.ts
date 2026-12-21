import { Capacitor } from "@capacitor/core";
import type { PluginListenerHandle } from "@capacitor/core";
import { StripeTerminal, TerminalConnectTypes, TerminalEventsEnum } from "@capacitor-community/stripe-terminal";
import { TapToPayEducation } from "@quorra/tap-to-pay-education";
import { demoMode, supabase } from "./supabase";
import { iosTapToPayEntitled, tapToPayDeviceBlocker, tapToPayMessage, tapToPayProductName, tapToPayProgressLabel } from "./tapToPay";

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
let readerLock: Promise<void> = Promise.resolve();

function withReaderLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = readerLock.then(fn, fn);
  readerLock = run.then(() => undefined, () => undefined);
  return run;
}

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

async function watchSetupProgress(onStatus?: (message: string, progress?: number | null) => void): Promise<void> {
  await clearProgressListeners();
  const say = (m: string, progress?: number | null) => onStatus?.(m, progress);
  progressListeners = await Promise.all([
    StripeTerminal.addListener(TerminalEventsEnum.StartInstallingUpdate, () => {
      say(tapToPayProgressLabel(null), 0);
    }),
    StripeTerminal.addListener(TerminalEventsEnum.ReaderSoftwareUpdateProgress, ({ progress }) => {
      const value = typeof progress === "number" ? progress : 0;
      say(tapToPayProgressLabel(value), value);
    }),
    StripeTerminal.addListener(TerminalEventsEnum.FinishInstallingUpdate, () => {
      say(`${tapToPayProductName()} is ready on this phone.`, 1);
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

/**
 * Ask Apple whether this merchant has accepted Tap to Pay on iPhone terms.
 * The answer is never cached. Android has no Apple terms screen.
 */
export async function tapToPayTermsLinked(): Promise<boolean | null> {
  if (Capacitor.getPlatform() !== "ios") return true;
  if (!iosTapToPayEntitled() || demoMode || !supabase) return null;
  try {
    await initializeTapToPay();
    const linked = await StripeTerminal.isTapToPayAccountLinked();
    return Boolean(linked.isLinked);
  } catch {
    return null;
  }
}

async function connectedReaderReady(): Promise<boolean> {
  try {
    const { reader } = await StripeTerminal.getConnectedReader();
    return Boolean(reader);
  } catch {
    return false;
  }
}

/** Discover and connect this phone's reader. On iPhone this is what presents Apple's terms. */
export async function prepareTapToPay(
  onStatus?: (message: string, progress?: number | null) => void,
  merchantDisplayName?: string,
): Promise<void> {
  return withReaderLock(async () => {
    if (Capacitor.getPlatform() === "ios" && !iosTapToPayEntitled()) throw new Error("This phone can't take Tap to Pay.");
    if (demoMode || !supabase) throw new Error("Tap to Pay needs a live Stripe account. Use the QR code in the demo.");
    const deviceBlock = tapToPayDeviceBlocker({
      platform: Capacitor.getPlatform(),
      userAgent: typeof navigator === "undefined" ? "" : navigator.userAgent,
      hasNfc: await phoneHasNfc(),
    });
    if (deviceBlock) throw new Error(deviceBlock);
    const say = (m: string, progress?: number | null) => onStatus?.(m, progress);
    if (await connectedReaderReady()) {
      say(`${tapToPayProductName()} is ready on this phone.`, 1);
      return;
    }
    say("Allow location if your phone asks.");
    await requestTapToPayLocation();
    await watchSetupProgress(onStatus);
    try {
      say(`Initializing ${tapToPayProductName()}. It will be ready soon.`);
      const boot = await initializeTapToPay();
      if (Capacitor.getPlatform() === "ios") {
        say("Checking Apple's Tap to Pay on iPhone terms...");
        const linked = await StripeTerminal.isTapToPayAccountLinked().catch(() => ({ isLinked: false }));
        if (!linked.isLinked) say("Accept Apple's Tap to Pay on iPhone terms if this iPhone asks.");
      }
      say("Looking for this phone...");
      const { readers } = await StripeTerminal.discoverReaders({
        type: TerminalConnectTypes.TapToPay,
        locationId: boot.locationId,
      });
      const reader = readers?.[0];
      if (!reader) throw new Error("This phone can't take Tap to Pay.");
      say(`Configuring ${tapToPayProductName()}. This can take a few minutes.`);
      await StripeTerminal.connectReader({
        reader,
        merchantDisplayName: merchantDisplayName || boot.merchantName,
        autoReconnectOnUnexpectedDisconnect: true,
      });
      say(`${tapToPayProductName()} is ready on this phone.`, 1);
    } catch (e) {
      const raw = e instanceof Error ? e.message : String(e ?? "");
      throw new Error(tapToPayMessage(raw));
    } finally {
      await clearProgressListeners();
    }
  });
}

/**
 * Warm the reader at launch and when the app returns to the foreground.
 * Does not connect on iPhone until Apple reports the terms are already accepted,
 * so the terms screen is never shown without a tap from the merchant.
 */
export async function warmTapToPay(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  if (Capacitor.getPlatform() === "ios" && !iosTapToPayEntitled()) return;
  if (demoMode || !supabase) return;
  try {
    await initializeTapToPay();
    if (Capacitor.getPlatform() === "ios") {
      const linked = await StripeTerminal.isTapToPayAccountLinked().catch(() => ({ isLinked: false }));
      if (!linked.isLinked) return;
    }
    await prepareTapToPay();
  } catch {
    /* Checkout still prepares the reader if warmup could not finish. */
  }
}

/** Stop an in-flight discover or collect, including when the payment sheet closes. */
export async function cancelTapToPay(): Promise<void> {
  await StripeTerminal.cancelCollectPaymentMethod().catch(() => undefined);
  await StripeTerminal.cancelDiscoverReaders().catch(() => undefined);
}

/** Discover the phone's Tap to Pay reader, take the invoice amount, then leave the reader ready. */
export async function collectTapToPay(
  invoiceId: string,
  onStatus?: (message: string, progress?: number | null) => void,
  merchantDisplayName?: string,
): Promise<void> {
  const say = (m: string, progress?: number | null) => onStatus?.(m, progress);
  await prepareTapToPay(onStatus, merchantDisplayName);
  try {
    say(Capacitor.getPlatform() === "ios" ? "Hold the card at the top of the iPhone." : "Hold the card on the back of the phone.");
    const intent = await callTerminal<{ client_secret: string }>("terminal-payment-intent", { invoice_id: invoiceId });
    await StripeTerminal.collectPaymentMethod({ paymentIntent: intent.client_secret });
    say("Processing payment...");
    await StripeTerminal.confirmPaymentIntent();
    say("Payment approved.");
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e ?? "");
    throw new Error(tapToPayMessage(raw));
  }
}
