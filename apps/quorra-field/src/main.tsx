import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, HashRouter } from "react-router-dom";
import { browserPathFromHash } from "./lib/hashRoute";
import { keepInputsVisible, prepareNativeShell, syncVisualViewport } from "./lib/native";
import { listenForPush } from "./lib/push";
import { rememberRecoveryFromUrl } from "./lib/recovery";

import App from "./App";
import "./styles.css";

// Capture a recovery callback before the auth client finishes reading the URL.
rememberRecoveryFromUrl();

function Root() {
  useEffect(() => { void prepareNativeShell(); }, []);
  // The site is served from /app/. Without a basename, /app/plans never matches the plans route and falls through to sign-in.
  if (import.meta.env.VITE_HASH_ROUTER) {
    return <HashRouter><App /></HashRouter>;
  }
  const base = (import.meta.env.BASE_URL || "/").replace(/\/$/, "");
  return <BrowserRouter basename={base || undefined}><App /></BrowserRouter>;
}

if (!import.meta.env.VITE_HASH_ROUTER) {
  const next = browserPathFromHash(window.location.hash, import.meta.env.BASE_URL || "/");
  if (next) window.history.replaceState(null, "", next);
}

syncVisualViewport();
keepInputsVisible();
listenForPush();
void prepareNativeShell();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  let reloading = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (reloading) return;
    reloading = true;
    location.reload();
  });
  window.addEventListener("load", () => {
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => {});
  });
}

// Pick up a new version without a hard refresh: when the tab is opened again, compare the live page's script with the one running.
if (import.meta.env.PROD) {
  const running = () => document.querySelector<HTMLScriptElement>('script[type="module"][src*="assets/"]')?.getAttribute("src") ?? "";
  let checking = false;
  const check = async () => {
    if (checking || document.visibilityState !== "visible") return;
    checking = true;
    try {
      const html = await (await fetch(`${import.meta.env.BASE_URL}index.html`, { cache: "no-store" })).text();
      const live = /<script[^>]+type="module"[^>]+src="([^"]*assets\/[^"]+)"/.exec(html)?.[1];
      const now = running();
      if (live && now && live.split("/").pop() !== now.split("/").pop()) {
        const regs = await navigator.serviceWorker?.getRegistrations?.();
        await Promise.all((regs ?? []).map((r) => r.update().catch(() => {})));
        location.reload();
      }
    } catch { /* offline */ } finally { checking = false; }
  };
  document.addEventListener("visibilitychange", () => void check());
  window.addEventListener("focus", () => void check());
}
