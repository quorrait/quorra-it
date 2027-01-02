// Pages ignores "/app/* /app/index.html 200" (it treats that as a loop) and,
// with no root 404.html, serves the landing page for every unknown path.
// This worker runs after static files and the _redirects 301s. A missing
// /app or /test path is a 404 whose body is that app's index, returned as 200.
// Extensionless visits that belong to a real html file (quote, portal, lead)
// get that file, because Pages redirects /app/quote.html to /app/quote.
// /p/:slug is the contractor's short "Manage my plan" link. It is not a file.
// The worker serves /app/manage.html there and adds <base href="/app/"> so
// manage.js still loads, and it applies the app CSP so the page can call Supabase.
//
// Pages also ignores a _headers file that Vite copied under /app/, and would
// publish that file at /app/_headers. Security headers are set here instead.
// The landing site has its own policy: inline pricing and reel scripts, Google
// Fonts, same-origin video, and the Cloudflare email decoder and beacon.

const APP_CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "connect-src 'self' https://vlwsrrbofnnatctezsmn.supabase.co wss://vlwsrrbofnnatctezsmn.supabase.co https://api.stripe.com https://r.stripe.com https://m.stripe.com https://js.stripe.com https://cloudflareinsights.com",
  "script-src 'self' https://js.stripe.com https://static.cloudflareinsights.com 'sha256-0vEmG7vKr3CQwQFbpTROeFCFxWvFhpV4fwFvbe/m+mA='",
  "frame-src 'self' https://js.stripe.com https://hooks.stripe.com https://checkout.stripe.com",
  "img-src 'self' data: blob: https:",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "worker-src 'self' blob:",
  "frame-ancestors 'none'",
].join("; ");

// Contractor websites iframe the lead form and the public booking page. The Settings preview does too.
const LEAD_FORM_CSP = APP_CSP.replace("frame-ancestors 'none'", "frame-ancestors *");

// Marketing HTML uses inline scripts (pricing toggle, reel controls, the demo
// video's context-menu handler), a style block, Google Fonts, and same-origin
// video. 'unsafe-inline' is required for those scripts; a hash would turn it off.
const MARKETING_CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "script-src 'self' 'unsafe-inline' https://static.cloudflareinsights.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob:",
  "connect-src 'self' https://cloudflareinsights.com",
  "form-action 'self' mailto:",
  "frame-ancestors 'none'",
].join("; ");

const MARKETING_PERMISSIONS = "camera=(), microphone=(), geolocation=(), payment=()";

export function isAppPath(pathname) {
  return pathname === "/app" || pathname.startsWith("/app/") || pathname === "/test" || pathname.startsWith("/test/");
}

/** The public Request service form. Contractors embed this page on their own sites. */
export function isLeadFormPath(pathname) {
  const path = String(pathname || "").replace(/\/+$/, "") || "/";
  return /(?:^|\/)lead(?:\.html)?$/i.test(path);
}

/** The public booking wizard. Same framing policy as the lead form. */
export function isBookFormPath(pathname) {
  const path = String(pathname || "").replace(/\/+$/, "") || "/";
  return /(?:^|\/)book(?:\.html)?$/i.test(path);
}

export function isEmbeddablePublicPath(pathname) {
  return isLeadFormPath(pathname) || isBookFormPath(pathname);
}

const PORTAL_SLUG_PATH = /^\/p\/([a-z0-9]+(?:-[a-z0-9]+)*)\/?$/i;

/**
 * A friendly manage link, /p/sierra-valley. The page itself lives at /app/manage.html
 * so its scripts and the app CSP keep working. Empty when the path is not a slug.
 */
export function portalManageSlug(pathname) {
  const match = PORTAL_SLUG_PATH.exec(String(pathname || ""));
  if (!match) return "";
  const slug = match[1].toLowerCase();
  if (slug.length < 3 || slug.length > 40) return "";
  return slug;
}

/** Relative assets on manage.html (manage.js, brand.js) resolve under /app/. */
export function manageHtmlWithBase(html) {
  const text = String(html || "");
  if (/<base\s/i.test(text)) return text;
  return text.replace(/<head([^>]*)>/i, '<head$1><base href="/app/">');
}

function requestHost(requestUrl) {
  if (!requestUrl) return "";
  if (typeof requestUrl === "string") {
    try {
      return new URL(requestUrl).hostname.toLowerCase();
    } catch {
      return "";
    }
  }
  if (typeof requestUrl.hostname === "string") return requestUrl.hostname.toLowerCase();
  return "";
}

/** /app and /test are thin shells. *.pages.dev is the duplicate host. */
export function shouldNoindex(pathname, requestUrl) {
  if (pathname === "/app" || pathname.startsWith("/app/")) return true;
  if (pathname === "/test" || pathname.startsWith("/test/")) return true;
  return requestHost(requestUrl).endsWith(".pages.dev");
}

/** HSTS and nosniff on every response. The app CSP on /app and /test.
 *  App pages send Referrer-Policy: no-referrer so quote, portal, booking,
 *  report, and manage tokens in the URL are not leaked on the next request.
 *  Marketing pages get their own CSP, frame denial, and permissions policy.
 *  The lead form and booking page stay frameable so a contractor can embed them.
 *  Pages does not apply _headers to responses this worker returns, so the
 *  noindex rules in the root _headers file are repeated here. */
export function applySecurityHeaders(response, pathname, requestUrl) {
  const headers = new Headers(response.headers);
  headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  headers.set("X-Content-Type-Options", "nosniff");
  if (shouldNoindex(pathname, requestUrl)) headers.set("X-Robots-Tag", "noindex");
  if (isAppPath(pathname)) {
    headers.set("Referrer-Policy", "no-referrer");
    headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=(self \"https://js.stripe.com\")");
    if (isEmbeddablePublicPath(pathname)) {
      headers.set("Content-Security-Policy", LEAD_FORM_CSP);
      headers.delete("X-Frame-Options");
    } else {
      headers.set("Content-Security-Policy", APP_CSP);
      headers.set("X-Frame-Options", "DENY");
    }
  } else {
    headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
    headers.set("Content-Security-Policy", MARKETING_CSP);
    headers.set("X-Frame-Options", "DENY");
    headers.set("Permissions-Policy", MARKETING_PERMISSIONS);
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    if ((request.method === "GET" || request.method === "HEAD") && portalManageSlug(path)) {
      const htmlUrl = new URL("/app/manage.html", url.origin);
      const html = await env.ASSETS.fetch(htmlUrl);
      if (html.status === 200) {
        const headers = new Headers(html.headers);
        headers.set("content-type", "text/html; charset=utf-8");
        headers.delete("content-length");
        const body = request.method === "HEAD" ? null : manageHtmlWithBase(await html.text());
        return applySecurityHeaders(new Response(body, { status: 200, headers }), "/app/manage", url);
      }
    }
    const asset = await env.ASSETS.fetch(request);
    const spa = isAppPath(path);
    const looksLikeFile = /\.[a-z0-9]+$/i.test(path);
    if (asset.status !== 404 || !spa || looksLikeFile) return applySecurityHeaders(asset, path, url);

    const htmlUrl = new URL(path.replace(/\/$/, "") + ".html", url.origin);
    const html = await env.ASSETS.fetch(htmlUrl);
    if (html.status === 200) {
      return applySecurityHeaders(new Response(html.body, { status: 200, headers: html.headers }), path, url);
    }
    return applySecurityHeaders(new Response(asset.body, { status: 200, headers: asset.headers }), path, url);
  },
};
