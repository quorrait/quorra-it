import assert from "node:assert/strict";
import { test } from "node:test";
import { applySecurityHeaders, isAppPath, isBookFormPath, isLeadFormPath, manageHtmlWithBase, portalManageSlug, shouldNoindex } from "../../../scripts/quorradispatch-worker.js";
import { missingCheckoutSession } from "../supabase/functions/_shared/stripeError.ts";

function headersFor(path: string) {
  const response = applySecurityHeaders(new Response("ok", { status: 200, headers: { "Content-Type": "text/html" } }), path);
  return response.headers;
}

test("the app keeps its CSP, and marketing pages get fonts, video, and frame protection", () => {
  for (const path of ["/app/", "/app/jobs", "/app/quote", "/test/", "/test/billing"]) {
    assert.equal(isAppPath(path), true);
    const headers = headersFor(path);
    const csp = headers.get("Content-Security-Policy") ?? "";
    assert.match(csp, /https:\/\/static\.cloudflareinsights\.com/);
    assert.match(csp, /https:\/\/cloudflareinsights\.com/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /frame-src 'self'/);
    assert.equal(headers.get("X-Frame-Options"), "DENY");
    assert.equal(headers.get("X-Content-Type-Options"), "nosniff");
    assert.match(headers.get("Strict-Transport-Security") ?? "", /max-age=31536000/);
    assert.equal(headers.get("Referrer-Policy"), "no-referrer");
    assert.match(headers.get("Permissions-Policy") ?? "", /camera=\(\)/);
  }

  for (const path of ["/", "/privacy/", "/about/", "/hvac-software/", "/media/poster.jpg"]) {
    assert.equal(isAppPath(path), false);
    const headers = headersFor(path);
    const csp = headers.get("Content-Security-Policy") ?? "";
    assert.match(csp, /https:\/\/fonts\.googleapis\.com/);
    assert.match(csp, /https:\/\/fonts\.gstatic\.com/);
    assert.match(csp, /script-src 'self' 'unsafe-inline'/);
    assert.match(csp, /media-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.doesNotMatch(csp, /js\.stripe\.com/);
    assert.equal(headers.get("X-Frame-Options"), "DENY");
    assert.equal(headers.get("X-Content-Type-Options"), "nosniff");
    assert.match(headers.get("Strict-Transport-Security") ?? "", /includeSubDomains/);
    assert.equal(headers.get("Referrer-Policy"), "strict-origin-when-cross-origin");
    assert.match(headers.get("Permissions-Policy") ?? "", /camera=\(\)/);
    assert.match(headers.get("Permissions-Policy") ?? "", /payment=\(\)/);
  }
});

test("noindex covers /app, /test, and pages.dev, and leaves the public site alone", () => {
  assert.equal(shouldNoindex("/app/", "https://quorradispatch.com/app/"), true);
  assert.equal(shouldNoindex("/app/plans", "https://quorradispatch.com/app/plans"), true);
  assert.equal(shouldNoindex("/app", "https://quorradispatch.com/app"), true);
  assert.equal(headersFor("/app/").get("X-Robots-Tag"), "noindex");

  assert.equal(shouldNoindex("/", "https://quorradispatch.pages.dev/"), true);
  assert.equal(shouldNoindex("/jobber-alternative/", "https://abc123.quorradispatch.pages.dev/jobber-alternative/"), true);
  assert.equal(shouldNoindex("/test/", "https://quorradispatch.pages.dev/test/"), true);

  assert.equal(shouldNoindex("/test/", "https://quorradispatch.com/test/"), true);
  assert.equal(shouldNoindex("/test", "https://quorradispatch.com/test"), true);
  assert.equal(shouldNoindex("/test/billing", "https://quorradispatch.com/test/billing"), true);
  assert.equal(headersFor("/test/").get("X-Robots-Tag"), "noindex");

  assert.equal(shouldNoindex("/", "https://quorradispatch.com/"), false);
  assert.equal(shouldNoindex("/privacy/", "https://www.quorradispatch.com/privacy/"), false);
  assert.equal(shouldNoindex("/about/", "https://quorradispatch.com/about/"), false);
  assert.equal(headersFor("/").get("X-Robots-Tag"), null);
});

test("a short manage link is the manage page, with app assets and the app policy", () => {
  assert.equal(portalManageSlug("/p/sierra-valley"), "sierra-valley");
  assert.equal(portalManageSlug("/p/Sierra-Valley/"), "sierra-valley");
  assert.equal(portalManageSlug("/p/ab"), "");
  assert.equal(portalManageSlug("/p/sierra_valley"), "");
  assert.equal(portalManageSlug("/privacy/"), "");
  assert.equal(portalManageSlug("/app/manage"), "");
  assert.equal(isAppPath("/p/sierra-valley"), false);
  const html = manageHtmlWithBase("<!doctype html><html><head><title>Manage my plan</title></head><body></body></html>");
  assert.match(html, /<head><base href="\/app\/">/);
  assert.equal(manageHtmlWithBase(html), html);
  const headers = applySecurityHeaders(new Response("ok", { status: 200 }), "/app/manage", "https://quorradispatch.com/p/sierra-valley");
  assert.match(headers.headers.get("Content-Security-Policy") ?? "", /vlwsrrbofnnatctezsmn\.supabase\.co/);
  assert.equal(headers.headers.get("X-Robots-Tag"), "noindex");
  assert.equal(headers.headers.get("Referrer-Policy"), "no-referrer");
});

test("the app can iframe its own booking and lead previews", () => {
  const headers = headersFor("/app/");
  const csp = headers.get("Content-Security-Policy") ?? "";
  assert.match(csp, /frame-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(headers.get("X-Frame-Options"), "DENY");
});

test("token pages hide the referrer, and the embeddable lead form can be framed", () => {
  for (const path of ["/app/quote.html", "/app/portal.html", "/app/manage.html", "/test/quote"]) {
    const headers = headersFor(path);
    assert.equal(headers.get("Referrer-Policy"), "no-referrer");
    assert.equal(headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(headers.get("X-Frame-Options"), "DENY");
    assert.match(headers.get("Content-Security-Policy") ?? "", /frame-ancestors 'none'/);
    assert.match(headers.get("Content-Security-Policy") ?? "", /js\.stripe\.com/);
  }

  for (const path of ["/app/lead.html", "/app/lead", "/test/lead.html"]) {
    assert.equal(isLeadFormPath(path), true);
    const headers = headersFor(path);
    assert.equal(headers.get("Referrer-Policy"), "no-referrer");
    assert.equal(headers.get("X-Frame-Options"), null);
    assert.match(headers.get("Content-Security-Policy") ?? "", /frame-ancestors \*/);
    assert.doesNotMatch(headers.get("Content-Security-Policy") ?? "", /frame-ancestors 'none'/);
  }

  for (const path of ["/app/book.html", "/app/book", "/test/book.html"]) {
    assert.equal(isBookFormPath(path), true);
    const headers = headersFor(path);
    assert.equal(headers.get("Referrer-Policy"), "no-referrer");
    assert.equal(headers.get("X-Frame-Options"), null);
    assert.match(headers.get("Content-Security-Policy") ?? "", /frame-ancestors \*/);
    assert.doesNotMatch(headers.get("Content-Security-Policy") ?? "", /frame-ancestors 'none'/);
  }
});

test("an unknown checkout session is the Stripe missing-resource error", () => {
  assert.equal(missingCheckoutSession({ code: "resource_missing", message: "No such checkout.session: cs_missing" }), true);
  assert.equal(missingCheckoutSession({ message: "No such checkout.session: cs_missing" }), true);
  assert.equal(missingCheckoutSession({ raw: { code: "resource_missing", message: "No such checkout.session" } }), true);
  assert.equal(missingCheckoutSession({ code: "card_declined", message: "Your card was declined." }), false);
  assert.equal(missingCheckoutSession(new Error("network down")), false);
});
