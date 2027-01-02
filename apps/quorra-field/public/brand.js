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
  function contrastWhite(hex) {
    var n = parseInt(hex.slice(1), 16);
    var L = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
    return 1.05 / (L + 0.05);
  }
  /** Darken until the color is readable on white. Used for links and section labels. */
  function inkOnWhite(hex) {
    var color = hex;
    for (var i = 0; i < 8; i++) {
      if (contrastWhite(color) >= 4.5) return color;
      color = shade(color, 16);
    }
    return "#111827";
  }
  function wash(hex) {
    var n = parseInt(hex.slice(1), 16);
    return "rgba(" + ((n >> 16) & 255) + "," + ((n >> 8) & 255) + "," + (n & 255) + ",0.1)";
  }
  function initials(name) {
    var parts = String(name || "").trim().split(/\s+/).filter(Boolean);
    var raw = parts.length >= 2 ? parts[0].charAt(0) + parts[1].charAt(0) : (parts[0] || "").slice(0, 2);
    var clean = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
    return clean || "?";
  }
  function letterMark(name, accent) {
    var letters = initials(name);
    var svg = "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'><rect width='64' height='64' rx='14' fill='" + accent + "'/><text x='32' y='42' text-anchor='middle' font-family='system-ui,sans-serif' font-size='26' font-weight='700' fill='" + onColor(accent) + "'>" + letters + "</text></svg>";
    return "data:image/svg+xml," + encodeURIComponent(svg);
  }
  function safeTel(phone) {
    var text = String(phone || "").trim();
    var digits = text.replace(/\D/g, "");
    if (digits.length < 7 || digits.length > 15) return "";
    return "tel:" + digits;
  }
  function safeMail(email) {
    var text = String(email || "").trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(text) || text.length > 120) return "";
    return "mailto:" + text;
  }
  function safeSite(value) {
    try {
      var url = new URL(String(value || "").trim());
      if (url.protocol !== "https:" && url.protocol !== "http:") return "";
      if (url.username || url.password) return "";
      return url.href;
    } catch (e) { return ""; }
  }
  function fillFooter(b, name) {
    var foot = document.getElementById("brand-foot");
    if (!foot) return;
    while (foot.firstChild) foot.removeChild(foot.firstChild);
    var phone = String(b.phone || "").replace(/[\r\n]/g, " ").trim().slice(0, 40);
    var email = String(b.email || "").trim();
    var site = safeSite(b.website);
    var tel = safeTel(phone);
    var mail = safeMail(email);
    if (!name && !tel && !mail && !site) { foot.hidden = true; return; }
    if (name) {
      var who = document.createElement("div");
      who.className = "who";
      who.textContent = name;
      foot.appendChild(who);
    }
    var links = document.createElement("div");
    links.className = "links";
    if (tel) {
      var call = document.createElement("a");
      call.href = tel;
      call.textContent = phone;
      links.appendChild(call);
    }
    if (mail) {
      var note = document.createElement("a");
      note.href = mail;
      note.textContent = email;
      links.appendChild(note);
    }
    if (site) {
      var web = document.createElement("a");
      web.href = site;
      web.target = "_blank";
      web.rel = "noopener";
      web.textContent = "Website";
      links.appendChild(web);
    }
    if (links.childNodes.length) foot.appendChild(links);
    foot.hidden = false;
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
    var accent = hexColor(b.accent) || "#111827";
    var logo = logoOk(b.logo);
    document.documentElement.style.setProperty("--brand", accent);
    document.documentElement.style.setProperty("--brand-dark", shade(accent, 18));
    document.documentElement.style.setProperty("--brand-soft", soft(accent));
    document.documentElement.style.setProperty("--brand-wash", wash(accent));
    document.documentElement.style.setProperty("--brand-ink", inkOnWhite(accent));
    document.documentElement.style.setProperty("--on-brand", onColor(accent));
    var theme = document.querySelector('meta[name="theme-color"]');
    if (!theme) {
      theme = document.createElement("meta");
      theme.setAttribute("name", "theme-color");
      document.head.appendChild(theme);
    }
    theme.setAttribute("content", accent);
    if (name) document.title = opts.page ? name + " · " + opts.page : name;
    var icon = logo || (name ? letterMark(name, accent) : "");
    if (icon) {
      setLink("icon", icon);
      setLink("apple-touch-icon", icon);
    }
    var biz = document.getElementById("biz");
    if (biz && name) biz.textContent = name;
    var plate = document.getElementById("brand-plate");
    var logoEl = document.getElementById("brand-logo");
    var mono = document.getElementById("brand-mono");
    function showMono() {
      if (!(name && mono)) return;
      mono.textContent = initials(name);
      mono.hidden = false;
    }
    function hidePlate() {
      if (plate) plate.hidden = true;
      if (logoEl) {
        logoEl.onerror = null;
        logoEl.removeAttribute("src");
      }
    }
    if (logo && logoEl) {
      logoEl.onerror = function () {
        hidePlate();
        if (mono) mono.hidden = true;
        showMono();
      };
      logoEl.src = logo;
      logoEl.alt = "";
      if (plate) plate.hidden = false;
      if (mono) mono.hidden = true;
    } else if (name && mono) {
      showMono();
      hidePlate();
    }
    var sub = document.getElementById("band-sub");
    if (sub && opts.page) sub.textContent = opts.page;
    var band = document.getElementById("brand-band");
    if (band && (name || logo)) band.classList.add("on");
    fillFooter(b, name);
    return { name: name, logo: logo, accent: accent };
  };
  window.previewWordmark = function (name, accent) {
    var canvas = document.createElement("canvas");
    canvas.width = 520;
    canvas.height = 150;
    var g = canvas.getContext("2d");
    if (!g) return "";
    g.fillStyle = "#ffffff";
    g.fillRect(0, 0, 520, 150);
    g.fillStyle = hexColor(accent) || "#111827";
    g.font = "700 44px system-ui, sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(String(name || "").slice(0, 24), 260, 78);
    return canvas.toDataURL("image/png");
  };
})();
