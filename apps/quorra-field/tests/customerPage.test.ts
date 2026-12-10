import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { quotePageUrl } from "../src/lib/customerPage.ts";

function portalQuotePageUrl(): (pageUrl: string) => string {
  const src = readFileSync(new URL("../public/portal.js", import.meta.url), "utf8");
  const match = src.match(/function quotePageUrl\(pageUrl\) \{\n(?:    .*\n)*    return url\.origin \+ url\.pathname;\n  \}/);
  assert.ok(match, "portal.js is missing quotePageUrl");
  assert.doesNotMatch(src, /portal\.html\$/);
  return vm.runInNewContext(`${match[0]}\nquotePageUrl`, { URL });
}

test("a quote opened from the extensionless portal stays on the quote page", () => {
  const fromPortal = portalQuotePageUrl();
  const cases = [
    ["https://quorradispatch.com/app/portal?t=portal-token", "https://quorradispatch.com/app/quote.html"],
    ["https://quorradispatch.com/app/portal.html?t=portal-token", "https://quorradispatch.com/app/quote.html"],
    ["https://quorradispatch.com/app/portal/?t=portal-token", "https://quorradispatch.com/app/quote.html"],
    ["https://quorradispatch.com/test/portal?t=portal-token", "https://quorradispatch.com/test/quote.html"],
    ["http://127.0.0.1:5173/portal.html?demo=1", "http://127.0.0.1:5173/quote.html"],
  ] as const;
  for (const [page, quote] of cases) {
    assert.equal(quotePageUrl(page), quote);
    assert.equal(fromPortal(page), quote);
  }
  const token = "a".repeat(32);
  const href = `${quotePageUrl("https://quorradispatch.com/app/portal?t=customer")}?t=${encodeURIComponent(token)}`;
  const url = new URL(href);
  assert.equal(url.pathname, "/app/quote.html");
  assert.equal(url.searchParams.get("t"), token);
  assert.doesNotMatch(url.pathname, /portal/);
});
