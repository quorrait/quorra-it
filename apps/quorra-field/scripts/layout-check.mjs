#!/usr/bin/env node
/**
 * Layout + accessibility check for Quorra Dispatch.
 *
 * Loads every screen in demo mode (sample data, no real account) at 390, 768
 * and 1280 px and reports:
 *   - horizontal page scroll
 *   - text clipped or overflowing its box
 *   - anything extending past the viewport
 *   - text too close to the edge of pills, chips, badges, tabs and buttons
 *   - tap targets under 44 px (390 px phone only)
 *   - unlabeled inputs / icon buttons, low contrast, missing focus ring (390 px)
 *
 * Usage:  npm run check:layout            (starts its own vite server)
 *         BASE_URL=http://localhost:5173 npm run check:layout
 *         npm run check:layout -- --json out.json --shots shots/
 * Exits 1 when anything is found. Needs Playwright + Chromium
 * (set CHROMIUM_PATH to a Chromium binary, or run npx playwright-core install chromium).
 * The app has no dark theme yet; set THEMES=light,dark to also run a dark pass once it does.
 */
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
function loadPlaywright() {
  for (const name of ["playwright-core", "playwright"]) {
    try { return require(name); } catch { /* try next */ }
  }
  console.error("Playwright is not installed. Run npm install (playwright-core is a devDependency).");
  process.exit(2);
}

const args = process.argv.slice(2);
const argVal = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const jsonOut = argVal("--json");
const shotsDir = argVal("--shots");
const MIN_PAD = 6;    // px between text and the edge of a pill/chip/button box
const MIN_TAP = 44;   // px, phone only
const VIEWPORTS = [
  { name: "390", width: 390, height: 844 },
  { name: "768", width: 768, height: 1024 },
  { name: "1280", width: 1280, height: 800 },
];
const STATIC_ROUTES = [
  "/", "/calendar", "/jobs", "/invoices", "/customers", "/leads", "/estimates", "/pricebook", "/templates",
  "/import", "/service-plans", "/memberships", "/purchase-orders", "/team", "/timesheets", "/reports",
  "/settings", "/settings/business", "/settings/booking", "/settings/documents", "/settings/account",
  "/account", "/support", "/integrations", "/tap-to-pay", "/billing", "/export", "/more", "/contact",
];
const DETAIL_PATTERNS = [/^\/jobs\/[^/]+$/, /^\/jobs\/[^/]+\/checklist$/, /^\/invoices\/[^/]+$/, /^\/estimates\/[^/]+$/];

let server = null;
const stopServer = () => { try { if (server) { if (process.platform === "win32") server.kill(); else process.kill(-server.pid); } } catch { /* already gone */ } };
let base = process.env.BASE_URL;
async function ensureServer() {
  if (base) return;
  const port = 5190 + Math.floor(Math.random() * 50);
  base = `http://localhost:${port}`;
  // call vite directly (not through npx) and detach so the whole group can be killed
  server = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "--port", String(port), "--strictPort"], { stdio: "ignore", detached: true });
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(base)).ok) return; } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("vite did not start");
}

/** Runs inside the page. Returns findings for the current screen. */
function pageChecks({ minPad, minTap, phone, thorough }) {
  const out = [];
  const vw = document.documentElement.clientWidth;
  const seen = new Set();
  const add = (kind, el, detail) => {
    const key = kind + "|" + describe(el) + "|" + detail;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ kind, html: el.outerHTML.slice(0, 200), el: describe(el), text: (el.innerText || el.getAttribute("aria-label") || "").trim().slice(0, 40), detail });
  };
  function describe(el) {
    let s = el.tagName.toLowerCase();
    if (el.id) s += "#" + el.id;
    const c = typeof el.className === "string" ? el.className.trim().split(/\s+/).slice(0, 3).join(".") : "";
    if (c) s += "." + c;
    return s;
  }
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.display === "none" || Number(cs.opacity) === 0) return false;
    // inside an offscreen/hidden ancestor (e.g. closed drawer)?
    for (let p = el; p && p !== document.body; p = p.parentElement) {
      const pc = getComputedStyle(p);
      if (pc.display === "none" || pc.visibility === "hidden" || p.hasAttribute("hidden") || p.getAttribute("aria-hidden") === "true") return false;
    }
    return true;
  };
  // An ancestor that scrolls horizontally on purpose (tab strips, tables) hides its children's overflow.
  const inScroller = (el) => {
    for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (/(auto|scroll)/.test(cs.overflowX) && p.scrollWidth > p.clientWidth + 1) return p;
    }
    return null;
  };
  const hasOwnText = (el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
  const all = [...document.body.querySelectorAll("*")].filter((el) => !["SCRIPT", "STYLE", "NOSCRIPT", "SVG", "PATH"].includes(el.tagName.toUpperCase()));

  // 1. horizontal page scroll
  const sw = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
  if (sw > vw + 1) add("page-h-scroll", document.body, `scrollWidth ${sw} > viewport ${vw}`);

  for (const el of all) {
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);

    // 2. past the viewport (skip anything inside an intentional scroller or fixed off-canvas)
    if (cs.pointerEvents === "none" && cs.position === "fixed") continue; // decorative overlays (tour highlight ring)
    if ((r.right > vw + 1 || r.left < -1) && !inScroller(el) && cs.position !== "fixed" && (hasOwnText(el) || /^(BUTTON|A|INPUT|SELECT|TEXTAREA|IMG)$/.test(el.tagName))) {
      add("off-screen", el, `left ${Math.round(r.left)} right ${Math.round(r.right)} (viewport ${vw})`);
    }
    if (cs.position === "fixed" && (r.right > vw + 1 || r.left < -1) && r.width > 0 && !el.closest("[aria-hidden='true']")) {
      add("off-screen", el, `fixed element left ${Math.round(r.left)} right ${Math.round(r.right)} (viewport ${vw})`);
    }

    // 3. clipped / overflowing text (hidden/clip containers whose content is wider/taller than the box)
    const clips = /(hidden|clip)/.test(cs.overflowX) || /(hidden|clip)/.test(cs.overflowY);
    if (clips && hasOwnText(el) && cs.textOverflow !== "ellipsis") {
      if (el.scrollWidth > el.clientWidth + 1 && /(hidden|clip)/.test(cs.overflowX)) add("text-clipped", el, `content ${el.scrollWidth}px in ${el.clientWidth}px box`);
      if (el.scrollHeight > el.clientHeight + 1 && /(hidden|clip)/.test(cs.overflowY) && cs.webkitLineClamp === "none" && !/-webkit-box/.test(cs.display)) add("text-clipped", el, `content ${el.scrollHeight}px tall in ${el.clientHeight}px box`);
    }
    // text spilling out of its own box (visible overflow, e.g. nowrap text wider than a pill)
    if (cs.overflowX === "visible" && hasOwnText(el) && cs.display !== "inline" && !inScroller(el)) {
      const range = document.createRange();
      range.selectNodeContents(el);
      for (const rr of range.getClientRects()) {
        if (rr.width && rr.right > r.right + 1.5 && r.width > 0) { add("text-spills", el, `text right ${Math.round(rr.right)} > box right ${Math.round(r.right)}`); break; }
      }
    }
    // ellipsis that hides text on a control with no title/aria-label (user cannot recover it)
    if (cs.textOverflow === "ellipsis" && el.scrollWidth > el.clientWidth + 1 && /^(BUTTON|A)$/.test(el.tagName) && !el.title && !el.getAttribute("aria-label")) {
      add("text-truncated-control", el, `truncated control, no title`);
    }

    // 4. padding inside pills / chips / badges / tabs / buttons that have a visible box
    const cls = typeof el.className === "string" ? el.className : "";
    const pillish = /^(BUTTON)$/.test(el.tagName) || el.getAttribute("role") === "tab" || /(^|[\s_-])(pill|chip|badge|tag|tab|btn|button|status)([\s_-]|$)/i.test(cls);
    if (pillish && hasOwnText(el) && !/^(SELECT|INPUT|TEXTAREA)$/.test(el.tagName)) {
      const bg = cs.backgroundColor;
      // underline-style tabs (border on one side only) are not boxes
      const sides = ["Top", "Right", "Bottom", "Left"].filter((s) => parseFloat(cs["border" + s + "Width"]) > 0 && cs["border" + s + "Style"] !== "none").length;
      const boxed = (bg && bg !== "rgba(0, 0, 0, 0)" && bg !== "transparent") || sides >= 2;
      if (boxed) {
        const range = document.createRange();
        range.selectNodeContents(el);
        const rects = [...range.getClientRects()].filter((x) => x.width > 0);
        if (rects.length) {
          const left = Math.min(...rects.map((x) => x.left)) - r.left;
          const right = r.right - Math.max(...rects.map((x) => x.right));
          const top = Math.min(...rects.map((x) => x.top)) - r.top;
          const bottom = r.bottom - Math.max(...rects.map((x) => x.bottom));
          const hMin = Math.min(left, right);
          const vMin = Math.min(top, bottom);
          if (hMin < minPad - 0.5 && cs.textOverflow !== "ellipsis") add("tight-padding-x", el, `text is ${hMin.toFixed(1)}px from the box edge (min ${minPad})`);
          if (vMin < 2.5) add("tight-padding-y", el, `text is ${vMin.toFixed(1)}px from top/bottom edge`);
        }
      }
    }

    // 5. tap targets (phone only)
    if (phone && (/^(BUTTON|SELECT|TEXTAREA)$/.test(el.tagName) || (el.tagName === "INPUT" && !/^(hidden)$/.test(el.type)) || el.getAttribute("role") === "button" || el.getAttribute("role") === "tab" || (el.tagName === "A" && el.getAttribute("href") && cs.display !== "inline"))) {
      const isCheck = el.tagName === "INPUT" && /(checkbox|radio)/.test(el.type);
      let box = r;
      if (isCheck && el.closest("label")) box = el.closest("label").getBoundingClientRect();
      // an invisible ::after that extends the hit area counts
      const ps = getComputedStyle(el, "::after");
      let bw = box.width, bh = box.height;
      if (ps.content !== "none" && ps.position === "absolute") { bw = Math.max(bw, parseFloat(ps.width) || 0); bh = Math.max(bh, parseFloat(ps.height) || 0); }
      // wide-enough text links only need the height; icon-only controls need both
      const label = (el.innerText || el.textContent || "").trim();
      const needW = el.tagName !== "INPUT" && el.tagName !== "SELECT" && label.length > 2 && !isCheck ? false : true;
      if (bh < minTap - 0.5 || (needW && bw < minTap - 0.5)) {
        // a transparent hit-area pseudo/parent label is fine; only flag the control itself
        add("tap-target", el, `${Math.round(box.width)}x${Math.round(box.height)}px (min ${minTap})`);
      }
    }

    // 6. accessibility: names
    if (phone) {
      const name = () => {
        const a = el.getAttribute("aria-label")?.trim();
        if (a) return a;
        const lb = el.getAttribute("aria-labelledby");
        if (lb && lb.split(/\s+/).some((id) => document.getElementById(id)?.textContent.trim())) return "x";
        if (el.title?.trim()) return el.title;
        if (el.labels && [...el.labels].some((l) => l.textContent.trim())) return "x";
        if (el.closest("label")?.textContent.trim()) return "x";
        if (/^(BUTTON|A)$/.test(el.tagName) || el.getAttribute("role") === "button") {
          if ((el.innerText || el.textContent)?.trim()) return "x";
          const img = el.querySelector("img[alt]:not([alt=''])");
          if (img) return "x";
        }
        return "";
      };
      if (/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName) && !/^(hidden|submit|button)$/.test(el.type || "") && !name()) {
        if (!(el.getAttribute("placeholder") && false)) add("a11y-unlabeled-input", el, "no label, aria-label or title");
      }
      if ((el.tagName === "BUTTON" || el.getAttribute("role") === "button" || (el.tagName === "A" && el.getAttribute("href"))) && !name()) {
        add("a11y-unlabeled-button", el, "icon-only control has no aria-label or title");
      }
      if (el.tagName === "IMG" && !el.hasAttribute("alt")) add("a11y-img-alt", el, "image has no alt attribute");

      // contrast
      if (hasOwnText(el)) {
        const fg = parseColor(cs.color);
        const bgc = effectiveBg(el);
        if (fg && bgc && bgc.known) {
          const f = fg.a < 1 ? blend(fg, bgc) : fg;
          const ratio = contrast(f, bgc);
          const size = parseFloat(cs.fontSize);
          const large = size >= 24 || (size >= 18.66 && Number(cs.fontWeight) >= 700);
          const need = large ? 3 : 4.5;
          if (ratio < need - 0.01 && !el.disabled && !el.closest("[disabled],[aria-disabled='true']")) {
            add("a11y-contrast", el, `${ratio.toFixed(2)}:1 (needs ${need}:1) ${cs.color} on rgb(${bgc.r | 0},${bgc.g | 0},${bgc.b | 0})`);
          }
        }
      }
    }
  }

  // 7. focus ring (phone): sample interactive controls
  if (phone) {
    const focusables = [...document.querySelectorAll("a[href], button, input:not([type=hidden]), select, textarea, [tabindex]:not([tabindex='-1'])")].filter(visible).slice(0, thorough ? 400 : 60);
    for (const el of focusables) {
      const before = ringSig(el);
      el.focus({ preventScroll: true });
      if (document.activeElement !== el) continue;
      const matches = el.matches(":focus-visible");
      const after = ringSig(el);
      el.blur();
      if (matches && before === after && !/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) add("a11y-focus-ring", el, "no visible change when focused");
      if (matches && before === after && /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) add("a11y-focus-ring", el, "no visible change when focused");
    }
  }
  function ringSig(el) {
    const cs = getComputedStyle(el);
    const outline = cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0 ? `${cs.outlineWidth} ${cs.outlineColor}` : "";
    return [outline, cs.boxShadow, cs.borderColor, cs.backgroundColor].join("|");
  }

  function parseColor(s) {
    const m = s && s.match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1].split(/[,\s/]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p[3] === undefined ? 1 : p[3] };
  }
  function blend(fg, bg) { return { r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 }; }
  function effectiveBg(el) {
    const layers = [];
    for (let p = el; p; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (cs.backgroundImage !== "none" && !/^none/.test(cs.backgroundImage)) return { known: false };
      const c = parseColor(cs.backgroundColor);
      if (c && c.a > 0) { layers.push(c); if (c.a >= 1) break; }
    }
    let base = { r: 255, g: 255, b: 255, a: 1, known: true };
    if (!layers.length || layers[layers.length - 1].a < 1) {
      const root = parseColor(getComputedStyle(document.documentElement).backgroundColor);
      if (root && root.a > 0) base = { ...root, known: true };
    }
    let cur = layers.length && layers[layers.length - 1].a >= 1 ? { ...layers.pop(), known: true } : base;
    while (layers.length) { const l = layers.pop(); cur = { ...blend(l, cur), known: true }; }
    return cur;
  }
  function lum(c) {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  }
  function contrast(a, b) { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); }

  return out;
}

async function main() {
  const { chromium } = loadPlaywright();
  await ensureServer();
  const exe = process.env.CHROMIUM_PATH;
  const browser = await chromium.launch({ ...(exe ? { executablePath: exe } : {}), args: ["--no-sandbox"] });
  const findings = [];
  const themes = (process.env.THEMES || "light").split(",");
  const detailSeen = new Set();
  let detailRoutes = null;

  for (const theme of themes) {
    for (const vp of VIEWPORTS) {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, colorScheme: theme, deviceScaleFactor: 1, hasTouch: vp.width < 600 });
      const page = await ctx.newPage();
      const consoleErrors = [];
      page.on("pageerror", (e) => consoleErrors.push(String(e).slice(0, 160)));
      await page.goto(`${base}/?demo=1`, { waitUntil: "networkidle" });
      await page.waitForTimeout(400);
      // the first-run tour is a screen too: check it, then skip it so it does not cover the rest
      if (await page.$("text=Skip tour")) {
        const res = await page.evaluate(pageChecks, { minPad: MIN_PAD, minTap: MIN_TAP, phone: vp.width < 600, thorough: false });
        for (const f of res) findings.push({ route: "/ (tour)", viewport: vp.name, theme, ...f });
        await page.click("text=Skip tour");
        await page.waitForTimeout(200);
      }
      const routes = [...STATIC_ROUTES, ...(detailRoutes || [])];
      for (const route of routes) {
        await page.goto(`${base}${route}`, { waitUntil: "networkidle" }).catch(() => {});
        await page.waitForTimeout(250);
        if (!detailRoutes && ["/jobs", "/invoices", "/estimates"].includes(route)) {
          const hrefs = await page.$$eval("a[href]", (as) => as.map((a) => new URL(a.href).pathname));
          for (const h of hrefs) {
            const pat = DETAIL_PATTERNS.findIndex((p) => p.test(h));
            if (pat >= 0 && !detailSeen.has(pat)) { detailSeen.add(pat); (globalThis.__detail ||= []).push(h); }
          }
          if (route === "/estimates") {
            // checklist route derives from a job
            const jobs = (globalThis.__detail || []).find((h) => /^\/jobs\/[^/]+$/.test(h));
            if (jobs) globalThis.__detail.push(jobs + "/checklist");
            detailRoutes = [...new Set(globalThis.__detail || [])];
          }
        }
        const label = `${theme}/${vp.name}${route}`;
        const res = await page.evaluate(pageChecks, { minPad: MIN_PAD, minTap: MIN_TAP, phone: vp.width < 600, thorough: false });
        for (const f of res) findings.push({ route, viewport: vp.name, theme, ...f });
        if (shotsDir) { mkdirSync(shotsDir, { recursive: true }); await page.screenshot({ path: `${shotsDir}/${label.replace(/\//g, "_")}.png`, fullPage: true }); }
      }
      if (consoleErrors.length) findings.push({ route: "*", viewport: vp.name, theme, kind: "console-error", el: "", text: "", detail: [...new Set(consoleErrors)].join(" | ") });
      await ctx.close();
    }
  }
  await browser.close();
  stopServer();

  // collapse duplicates across viewports/themes for readable output
  const grouped = new Map();
  for (const f of findings) {
    const key = [f.kind, f.route, f.el, f.text].join("|");
    const g = grouped.get(key) || { ...f, where: new Set(), detail: f.detail };
    g.where.add(`${f.theme[0]}${f.viewport}`);
    grouped.set(key, g);
  }
  const rows = [...grouped.values()];
  const byKind = {};
  for (const r of rows) (byKind[r.kind] ||= []).push(r);
  for (const [kind, list] of Object.entries(byKind)) {
    console.log(`\n== ${kind} (${list.length}) ==`);
    for (const r of list.slice(0, 60)) console.log(`  ${r.route}  ${r.el}  "${r.text}"  [${[...r.where].join(",")}]  ${r.detail}`);
    if (list.length > 60) console.log(`  ... and ${list.length - 60} more`);
  }
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(rows.map((r) => ({ ...r, where: [...r.where] })), null, 2));
  console.log(`\n${rows.length ? "FAIL" : "PASS"}: ${rows.length} layout/accessibility finding(s) across ${themes.length * VIEWPORTS.length} theme/viewport runs.`);
  process.exit(rows.length ? 1 : 0);
}

main().catch((e) => { stopServer(); console.error(e); process.exit(2); });
