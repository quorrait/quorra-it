(function () {
  var API = "https://vlwsrrbofnnatctezsmn.supabase.co/functions/v1";
  var SENT = "If we found a match, we sent a link to manage your plan. Check your email or texts.";
  var NEED = "Enter an email address or a mobile number.";
  function usable(raw) {
    var text = String(raw || "").trim();
    if (!text || text.length > 160) return false;
    if (text.indexOf("@") >= 0) return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(text);
    var rest = text.replace(/(?:ext\.?|extension|x)\s*\d+\s*$/i, "");
    if (/[a-z]/i.test(rest)) return false;
    var d = rest.replace(/\D/g, "");
    return d.length === 10 || (d.length === 11 && d.charAt(0) === "1");
  }
  var q = new URLSearchParams(location.search);
  var key = q.get("k") || "";
  var path = location.pathname.replace(/\/+$/, "");
  var pathSlug = (path.match(/\/p\/([^/]+)$/i) || [])[1] || "";
  var slug = window.portalSlugOk(pathSlug || q.get("s") || "");
  var demo = q.get("demo") === "1";
  var keyOk = /^[a-zA-Z0-9]{16,64}$/.test(key);
  var form = document.getElementById("f");
  var out = document.getElementById("out");
  var go = document.getElementById("go");
  function show(cls, text) { out.className = "msg " + cls; out.textContent = text; }
  function paint(brand) {
    if (window.applyContractorBrand) window.applyContractorBrand(brand, { page: "Manage my plan" });
  }
  if (demo) {
    var demoName = q.get("n") || "Sierra Valley Heating";
    var demoAccent = /^#[0-9a-f]{6}$/i.test(q.get("accent") || "") ? q.get("accent") : "#1D4E89";
    paint({ name: demoName, accent: demoAccent, logo: "" });
    var mark = document.getElementById("brand-logo");
    if (mark) {
      var label = demoName.replace(/[&<>"']/g, "").slice(0, 22);
      var svg = "<svg xmlns='http://www.w3.org/2000/svg' width='240' height='56' viewBox='0 0 240 56'><rect width='240' height='56' rx='8' fill='" + demoAccent + "'/><text x='120' y='36' text-anchor='middle' font-family='system-ui,sans-serif' font-size='18' font-weight='700' fill='#fff'>" + label + "</text></svg>";
      mark.src = "data:image/svg+xml," + encodeURIComponent(svg);
      mark.hidden = false;
    }
  } else if (!keyOk && !slug) {
    show("err", "This page is not set up correctly.");
    go.disabled = true;
    return;
  } else {
    var brandUrl = API + "/manage-plan?" + (keyOk ? "k=" + encodeURIComponent(key) : "s=" + encodeURIComponent(slug));
    fetch(brandUrl).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
      if (j) paint(j);
    }).catch(function () {});
  }
  form.addEventListener("submit", function (e) {
    e.preventDefault();
    var data = Object.fromEntries(new FormData(form).entries());
    var contact = String(data.contact || "").trim();
    if (!usable(contact)) return show("err", NEED);
    if (demo || data.hp) {
      go.disabled = true;
      return show("ok", SENT);
    }
    go.disabled = true;
    show("", "");
    var body = { contact: contact, hp: data.hp || "" };
    if (keyOk) body.k = key;
    else body.slug = slug;
    fetch(API + "/manage-plan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then(function (r) {
      return r.json().then(function (j) { return { ok: r.ok, status: r.status, j: j }; }).catch(function () { return { ok: r.ok, status: r.status, j: {} }; });
    }).then(function (r) {
      if (r.ok) return show("ok", SENT);
      go.disabled = false;
      if (r.status === 400) return show("err", r.j.error || "Enter an email address or a mobile number.");
      if (r.status === 429) return show("err", "Too many requests. Please wait and try again.");
      show("err", "Could not send just now. Please try again.");
    }).catch(function () {
      go.disabled = false;
      show("err", "Could not send just now. Please try again.");
    });
  });
})();
