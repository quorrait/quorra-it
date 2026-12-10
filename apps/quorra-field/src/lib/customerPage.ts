/**
 * The quote page next to the portal. Cloudflare Pages serves /app/portal (no .html)
 * and 308s /app/portal.html to that address, keeping the query string.
 * Replacing only the literal "portal.html" leaves the quote token on the portal URL.
 * Keep identical to quotePageUrl in public/portal.js.
 */
export function quotePageUrl(pageUrl: string): string {
  const url = new URL(pageUrl);
  const path = url.pathname.replace(/\/+$/, "").replace(/\.html$/i, "");
  const slash = path.lastIndexOf("/");
  const dir = slash >= 0 ? path.slice(0, slash) : "";
  url.pathname = `${dir}/quote.html`;
  url.search = "";
  url.hash = "";
  return url.origin + url.pathname;
}
