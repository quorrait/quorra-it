import { Capacitor } from "@capacitor/core";
import { SplashScreen } from "@capacitor/splash-screen";
import { StatusBar, Style } from "@capacitor/status-bar";

/** Login stays dark. The signed-in app bar is white, so its status-bar icons are dark (Style.Light). */
export async function applyStatusBar(tone: "app" | "login"): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  const darkText = tone === "app";
  const color = darkText ? "#ffffff" : "#0f1720";
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", color);
  await StatusBar.setOverlaysWebView({ overlay: true }).catch(() => undefined);
  await StatusBar.setStyle({ style: darkText ? Style.Light : Style.Dark }).catch(() => undefined);
  await StatusBar.setBackgroundColor({ color }).catch(() => undefined);
}

/** Drop the native splash. The first screen is the dark login, so the status bar starts there. */
export async function prepareNativeShell(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;
  await SplashScreen.hide({ fadeOutDuration: 0 }).catch(() => undefined);
  await applyStatusBar("login");
}

/** How many CSS pixels of the layout viewport the keyboard (or iOS pan) is covering. */
export function keyboardInsetPx(innerHeight: number, visualHeight: number, offsetTop: number): number {
  if (![innerHeight, visualHeight, offsetTop].every(Number.isFinite)) return 0;
  return Math.max(0, Math.round(innerHeight - visualHeight - offsetTop));
}

/**
 * iOS and the native WKWebView keep the layout viewport full-screen when the
 * keyboard opens. Sheets sit on the layout bottom, so Mark paid / Complete
 * end up under the keyboard unless the overlay follows the visual viewport.
 */
export function syncVisualViewport(): void {
  const root = document.documentElement;
  const apply = () => {
    const vv = window.visualViewport;
    const height = Math.round(vv?.height ?? window.innerHeight);
    const top = Math.round(vv?.offsetTop ?? 0);
    root.style.setProperty("--vvh", `${height}px`);
    root.style.setProperty("--vv-top", `${top}px`);
    root.style.setProperty("--kb", `${keyboardInsetPx(window.innerHeight, height, top)}px`);
  };
  apply();
  window.visualViewport?.addEventListener("resize", apply);
  window.visualViewport?.addEventListener("scroll", apply);
  window.addEventListener("resize", apply);
}

function revealField(target: HTMLElement): void {
  target.scrollIntoView({ block: "center", inline: "nearest" });
}

/** iOS does not resize the web view for the keyboard, so a focused field can sit underneath it. */
export function keepInputsVisible(): void {
  document.addEventListener("focusin", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement) || !target.matches("input, textarea, select")) return;
    window.setTimeout(() => revealField(target), 280);
  });
  window.visualViewport?.addEventListener("resize", () => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.matches("input, textarea, select")) revealField(active);
  });
}
