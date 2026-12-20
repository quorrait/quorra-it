import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { keyboardInsetPx } from "../src/lib/native.ts";

test("keyboard inset is the covered strip of the layout viewport", () => {
  assert.equal(keyboardInsetPx(844, 844, 0), 0);
  assert.equal(keyboardInsetPx(844, 508, 0), 336);
  assert.equal(keyboardInsetPx(844, 508, 20), 316);
  assert.equal(keyboardInsetPx(844, 900, 0), 0);
  assert.equal(keyboardInsetPx(Number.NaN, 508, 0), 0);
});

test("sheets follow the visual viewport and sit above the home indicator", () => {
  const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
  assert.match(css, /--vvh:\s*100dvh/);
  assert.match(css, /\.overlay \{[^}]*height:\s*var\(--vvh\)/s);
  assert.match(css, /\.sheet \{[^}]*max-height:\s*calc\(var\(--vvh\) - var\(--sat\) - 8px\)/s);
  assert.match(css, /padding:\s*20px 18px calc\(22px \+ max\(0px, var\(--sab\) - var\(--kb\)\)\)/);
  assert.match(css, /\.sheet-actions \{[^}]*position:\s*sticky/s);
  assert.doesNotMatch(css, /@media \(min-width: 700px\) \{ \.overlay \{ align-items: center; \}/);
  assert.match(css, /@media \(min-width: 768px\) and \(min-height: 640px\) \{\s*\.overlay:not\(\.confirm-overlay\) \{ align-items: center; \}/);
});

test("form sheets render on document.body so the tab bar cannot cover Mark paid or Complete", () => {
  const ui = readFileSync(new URL("../src/components/ui.tsx", import.meta.url), "utf8");
  assert.match(ui, /createPortal\(/);
  assert.match(ui, /document\.body/);
  const main = readFileSync(new URL("../src/main.tsx", import.meta.url), "utf8");
  assert.match(main, /syncVisualViewport\(\)/);
});
