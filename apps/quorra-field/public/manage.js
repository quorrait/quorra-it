(function () {
  var API = "https://vlwsrrbofnnatctezsmn.supabase.co/functions/v1";
  var ANON = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZsd3NycmJvZm5uYXRjdGV6c21uIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTM5OTkxOTMsImV4cCI6MjEwOTU3NTE5M30.GQT3UL5YxQEMzG3JoldgWZWLBqWqHamOT6yxTPMtdTA";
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
  var demo = q.get("demo") === "1";
  var form = document.getElementById("f");
  var out = document.getElementById("out");
  var go = document.getElementById("go");
  var biz = document.getElementById("biz");
  function show(cls, text) { out.className = "msg " + cls; out.textContent = text; }
  if (!demo && !/^[a-zA-Z0-9]{16,64}$/.test(key)) {
    show("err", "This page is not set up correctly.");
    go.disabled = true;
    return;
  }
  if (!demo && key) {
    fetch(API.replace(/\/functions\/v1\/?$/, "") + "/rest/v1/rpc/lead_form_config", {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: ANON, Authorization: "Bearer " + ANON },
      body: JSON.stringify({ p_key: key }),
    }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
      if (j && j.name) biz.textContent = j.name;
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
    fetch(API + "/manage-plan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ k: key, contact: contact, hp: data.hp || "" }),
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
