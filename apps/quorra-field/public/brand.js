// Contractor look for public pages. No product name, mark, or footer.
// RESERVED_PORTAL_SLUGS must match supabase/functions/_shared/managePlan.ts and migration 0072.
(function () {
  var RESERVED = "about account admin api app assets auth billing blog cdn contact customers dashboard demo dispatch email estimates favicon field field-test help hub index invoices jobs lead legal login logo mail manage media memberships null p plans portal pricing privacy public quote quorra quorra-dispatch robots security settings signup sitemap start static status stripe support team terms test webhook webhooks www".split(" ");

  function hexColor(value) {
    var text = String(value || "").trim();
    var long = /^#?([0-9a-f]{6})$/i.exec(text);
    if (long) return "#" + long[1].toUpperCase();
    var short = /^#?([0-9a-f]{3})$/i.exec(text);
    if (!short) return "";
    var c = short[1].toUpperCase();
    return "#" + c[0] + c[0] + c[1] + c[1] + c[2] + c[2];
  }
  function shade(hex, pct) {
    var n = parseInt(hex.slice(1), 16);
    var ch = function (v) { return Math.max(0, Math.min(255, Math.round(v * (100 - pct) / 100))); };
    var parts = [ch((n >> 16) & 255), ch((n >> 8) & 255), ch(n & 255)];
    return "#" + parts.map(function (v) { return v.toString(16).padStart(2, "0"); }).join("");
  }
  function soft(hex) {
    var n = parseInt(hex.slice(1), 16);
    return "rgba(" + ((n >> 16) & 255) + "," + ((n >> 8) & 255) + "," + (n & 255) + ",0.14)";
  }
  function lin(c) {
    var x = c / 255;
    return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
  }
  /** White on a dark accent, near-black on a light one, so the label stays readable. */
  function onColor(hex) {
    var n = parseInt(hex.slice(1), 16);
    var L = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
    return (1.05 / (L + 0.05)) >= 4.5 ? "#ffffff" : "#111827";
  }
  function logoOk(value) {
    var logo = String(value || "").trim();
    if (!logo || logo.length > 1500000) return "";
    if (/^https:\/\/\S+$/i.test(logo)) return logo;
    if (/^data:image\/(png|jpeg|jpg|gif|webp);base64,[a-z0-9+/=\s]+$/i.test(logo)) return logo;
    return "";
  }
  function letterMark(name, accent) {
    var letter = (String(name || "").match(/[A-Za-z0-9]/) || ["?"])[0].toUpperCase();
    var svg = "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'><rect width='64' height='64' rx='14' fill='" + accent + "'/><text x='32' y='43' text-anchor='middle' font-family='system-ui,sans-serif' font-size='32' font-weight='700' fill='" + onColor(accent) + "'>" + letter + "</text></svg>";
    return "data:image/svg+xml," + encodeURIComponent(svg);
  }
  function setLink(rel, href) {
    var link = document.querySelector('link[rel="' + rel + '"]');
    if (!link) {
      link = document.createElement("link");
      link.rel = rel;
      document.head.appendChild(link);
    }
    link.href = href;
  }
  window.portalSlugOk = function (raw) {
    var slug = String(raw || "").trim().toLowerCase();
    if (slug.length < 3 || slug.length > 40) return "";
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return "";
    if (RESERVED.indexOf(slug) >= 0) return "";
    return slug;
  };
  window.applyContractorBrand = function (raw, opts) {
    var b = raw || {};
    opts = opts || {};
    var name = String(b.name || "").replace(/\s+/g, " ").trim().slice(0, 120);
    var accent = hexColor(b.accent);
    var logo = logoOk(b.logo);
    if (accent) {
      document.documentElement.style.setProperty("--brand", accent);
      document.documentElement.style.setProperty("--brand-dark", shade(accent, 18));
      document.documentElement.style.setProperty("--brand-soft", soft(accent));
      document.documentElement.style.setProperty("--on-brand", onColor(accent));
      var theme = document.querySelector('meta[name="theme-color"]');
      if (!theme) {
        theme = document.createElement("meta");
        theme.setAttribute("name", "theme-color");
        document.head.appendChild(theme);
      }
      theme.setAttribute("content", accent);
    }
    if (name) document.title = opts.page ? name + " · " + opts.page : name;
    var icon = logo || (name ? letterMark(name, accent || "#111827") : "");
    if (icon) {
      setLink("icon", icon);
      setLink("apple-touch-icon", icon);
    }
    var biz = document.getElementById("biz");
    if (biz && name) biz.textContent = name;
    var logoEl = document.getElementById("brand-logo");
    if (logoEl) {
      if (logo) {
        logoEl.src = logo;
        logoEl.alt = "";
        logoEl.hidden = false;
      } else {
        logoEl.removeAttribute("src");
        logoEl.hidden = true;
      }
    }
    return { name: name, logo: logo, accent: accent };
  };
})();
