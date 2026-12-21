(function () {
  var API = "https://vlwsrrbofnnatctezsmn.supabase.co/functions/v1";
  var ANON = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZsd3NycmJvZm5uYXRjdGV6c21uIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTM5OTkxOTMsImV4cCI6MjEwOTU3NTE5M30.GQT3UL5YxQEMzG3JoldgWZWLBqWqHamOT6yxTPMtdTA";
  var q = new URLSearchParams(location.search);
  var key = q.get("k"), demo = q.get("demo") === "1";
  var f = document.getElementById("f"), out = document.getElementById("out"), go = document.getElementById("go");
  var slotsEl = document.getElementById("slots"), hint = document.getElementById("slotHint"), svc = document.getElementById("svc");
  var picked = "";
  var tz = "America/Los_Angeles";
  function show(cls, text) { out.className = "msg " + cls; out.textContent = text; }
  function fmt(iso) {
    return new Date(iso).toLocaleString("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }
  function headers() { return { apikey: ANON, Authorization: "Bearer " + ANON, "Content-Type": "application/json" }; }
  if (demo) {
    document.getElementById("biz").textContent = q.get("n") || "Your company";
    svc.innerHTML = "<option>Diagnostic</option><option>Estimate</option>";
    hint.textContent = "Preview only. On a live account this lists open times.";
    var sample = new Date();
    sample.setDate(sample.getDate() + 1);
    sample.setHours(8, 0, 0, 0);
    slotsEl.innerHTML = "";
    for (var i = 0; i < 6; i++) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "slot";
      btn.textContent = fmt(new Date(sample.getTime() + i * 7200000).toISOString());
      btn.onclick = function () {
        Array.prototype.forEach.call(slotsEl.querySelectorAll(".slot"), function (x) { x.classList.remove("on"); });
        this.classList.add("on");
      };
      slotsEl.appendChild(btn);
    }
    go.disabled = true;
    return;
  }
  if (!key) { show("err", "This booking link is not valid."); go.disabled = true; return; }
  fetch(API + "/book-view?k=" + encodeURIComponent(key) + "&slots=1", { headers: headers() })
    .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || "Could not load booking"); return j; }); })
    .then(function (d) {
      var b = d.business || {};
      if (window.applyContractorBrand) b = Object.assign({}, b, window.applyContractorBrand(b, { page: "Book a visit" }));
      document.getElementById("biz").textContent = b.name || "";
      tz = d.tz || tz;
      svc.innerHTML = (d.services || []).map(function (s) { return '<option value="' + String(s.id).replace(/"/g, "") + '">' + String(s.name).replace(/[&<>]/g, "") + "</option>"; }).join("");
      if (!(d.services || []).length) svc.innerHTML = "<option value=\"\">No services are open for booking</option>";
      var slots = d.slots || [];
      hint.textContent = slots.length ? "Times are in the company's time zone." : "No open times right now. Please call us.";
      slotsEl.innerHTML = "";
      slots.slice(0, 80).forEach(function (iso) {
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "slot";
        btn.textContent = fmt(iso);
        btn.onclick = function () {
          picked = iso;
          Array.prototype.forEach.call(slotsEl.querySelectorAll(".slot"), function (x) { x.classList.remove("on"); });
          btn.classList.add("on");
        };
        slotsEl.appendChild(btn);
      });
    })
    .catch(function (e) { show("err", e.message || "Could not load booking"); go.disabled = true; });

  f.addEventListener("submit", function (e) {
    e.preventDefault();
    var fd = new FormData(f);
    if (!picked) return show("err", "Please pick a time.");
    go.disabled = true;
    fetch(API + "/book-create", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({
        k: key,
        name: fd.get("name"),
        phone: fd.get("phone"),
        email: fd.get("email"),
        address: fd.get("address"),
        notes: fd.get("notes"),
        job_type_id: fd.get("job_type_id"),
        start: picked,
        hp: fd.get("hp"),
      }),
    }).then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || "Could not book"); return j; }); })
      .then(function (j) {
        show("ok", "You're booked for " + fmt(j.scheduled_for) + (j.assigned_to ? " with " + j.assigned_to : "") + ".");
        f.reset();
        picked = "";
      })
      .catch(function (err) { show("err", err.message || "Could not book"); })
      .then(function () { go.disabled = false; });
  });
})();
