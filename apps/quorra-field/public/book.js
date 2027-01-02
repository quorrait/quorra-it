(function () {
  var API = "https://vlwsrrbofnnatctezsmn.supabase.co/functions/v1";
  var ANON = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InZsd3NycmJvZm5uYXRjdGV6c21uIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTM5OTkxOTMsImV4cCI6MjEwOTU3NTE5M30.GQT3UL5YxQEMzG3JoldgWZWLBqWqHamOT6yxTPMtdTA";
  var q = new URLSearchParams(location.search);
  var key = q.get("k"), demo = q.get("demo") === "1", simpleDemo = demo && q.get("simple") === "1";
  var preview = String(q.get("preview") || "").trim() !== "";
  if (preview && key) demo = false;
  var app = document.getElementById("app");
  var backBtn = document.getElementById("back");
  var bar = document.getElementById("bar");
  var bizEl = document.getElementById("biz");
  var phoneEl = document.getElementById("phone");

  var state = {
    tz: "America/Los_Angeles",
    business: { name: "", phone: "" },
    services: [],
    screening: [],
    hasZip: false,
    allowedZips: [],
    outOfArea: "",
    nextDayOnly: false,
    windowMinutes: 0,
    jobMinutes: 120,
    slots: [],
    step: 0,
    zip: "",
    service: null,
    answers: {},
    day: "",
    slot: null,
    form: { name: "", phone: "", address: "", email: "", notes: "" },
    stop: null,
    done: null,
    error: "",
    loading: false,
    slotsStale: false,
  };
  var lastView = "";

  function rememberDetails() {
    var name = document.getElementById("name");
    if (!name) return;
    state.form = {
      name: name.value,
      phone: document.getElementById("phoneIn").value,
      address: document.getElementById("address").value,
      email: document.getElementById("email").value,
      notes: document.getElementById("notes").value,
    };
  }

  function headers(json) {
    var h = { apikey: ANON, Authorization: "Bearer " + ANON };
    if (json) h["Content-Type"] = "application/json";
    return h;
  }
  function digits(v) { return String(v || "").replace(/\D/g, ""); }
  function zip5(v) { var d = digits(v); return d.length >= 5 ? d.slice(0, 5) : d; }
  function phoneDisplay(v) {
    var d = digits(v);
    var ten = d.length === 11 && d.charAt(0) === "1" ? d.slice(1) : d;
    if (ten.length === 10) return "(" + ten.slice(0, 3) + ") " + ten.slice(3, 6) + "-" + ten.slice(6);
    return String(v || "").trim();
  }
  function telHref(v) {
    var d = digits(v);
    if (!d) return "";
    return "tel:" + (d.length === 10 ? "+1" + d : d);
  }
  function esc(s) {
    return String(s || "").replace(/[&<>"']/g, function (c) {
      return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c];
    });
  }
  function isStreetAddress(value) {
    var text = String(value || "").trim();
    if (!text) return false;
    if (/^\d{5}(?:-\d{4})?$/.test(text)) return false;
    if (/^[\d\s,.-]+$/.test(text)) return false;
    return /[A-Za-z]/.test(text);
  }
  function formatDuration(minutes) {
    var n = Math.round(Number(minutes) || 0);
    if (n < 60) return n + " min";
    if (n % 60 === 0) {
      var hrs = n / 60;
      return hrs === 1 ? "1 hr" : hrs + " hrs";
    }
    var hours = Math.round((n / 60) * 100) / 100;
    return hours + " hrs";
  }
  function steps() {
    var list = [];
    if (state.hasZip) list.push("zip");
    list.push("service");
    if (state.screening.length) list.push("screening");
    list.push("time");
    list.push("details");
    return list;
  }
  function current() { return steps()[state.step] || "details"; }
  function viewKey() {
    if (state.done) return "done";
    if (state.stop) return "stop";
    return current();
  }
  function setProgress() {
    var n = steps().length;
    var pct = state.done ? 100 : Math.round(((state.step + 1) / n) * 100);
    bar.style.width = pct + "%";
    backBtn.hidden = !!state.done || (state.step === 0 && !state.stop);
  }
  function focusHeading() {
    var heading = app.querySelector("h1");
    if (!heading) return;
    heading.setAttribute("tabindex", "-1");
    heading.focus();
  }
  function maybeFocusHeading() {
    var key = viewKey();
    if (key === lastView) return false;
    lastView = key;
    focusHeading();
    return true;
  }
  function restoreFocus(selector) {
    if (!selector) return;
    var el = app.querySelector(selector);
    if (el) el.focus();
  }
  function clearError() {
    state.error = "";
  }
  function setBrand(b) {
    var incoming = b || {};
    if (window.applyContractorBrand) incoming = Object.assign({}, incoming, window.applyContractorBrand(incoming, { page: "Book a visit" }));
    if (!incoming.accent) {
      document.documentElement.style.setProperty("--brand", "#c2410c");
      document.documentElement.style.setProperty("--brand-dark", "#9a3412");
    }
    b = incoming;
    state.business = b || {};
    bizEl.textContent = state.business.name || "";
    var shown = phoneDisplay(state.business.phone);
    if (shown) {
      phoneEl.hidden = false;
      phoneEl.textContent = shown;
      phoneEl.href = telHref(state.business.phone);
    } else {
      phoneEl.hidden = true;
    }
  }
  function showError(text) {
    state.error = text || "";
    var box = document.getElementById("out");
    if (box) { box.className = "msg err"; box.setAttribute("role", "alert"); box.textContent = state.error; }
  }
  function callButton(label) {
    var shown = phoneDisplay(state.business.phone);
    if (!shown) return "";
    return '<a class="call" href="' + esc(telHref(state.business.phone)) + '">' + esc(label.replace("%s", shown)) + "</a>";
  }
  function stopAnswerSelected() {
    return state.screening.some(function (q) { return q.stop_on && state.answers[q.id] === q.stop_on; });
  }

  function renderStop() {
    setProgress();
    var title = state.stop.kind === "zip" ? "We're not in that area yet" : "Please call us now";
    var body = state.stop.message;
    var action = state.stop.kind === "zip" ? "Call or text %s" : "Call %s now";
    app.innerHTML = '<div class="stop"><h1>' + esc(title) + "</h1><p class=\"lead\">" + esc(body) + "</p>" + callButton(action) + "</div>";
  }

  function renderDone() {
    setProgress();
    var d = state.done;
    var arrive = d.arrival_window
      ? "We'll arrive between " + String(d.window_label || "").replace(" – ", " and ") + "."
      : "We'll arrive at " + (d.window_label || "") + ".";
    var fee = d.price_label ? '<div><span>Upfront fee</span><strong>' + esc(d.price_label) + "</strong></div>" : "";
    var phone = phoneDisplay(d.business_phone || state.business.phone);
    app.innerHTML =
      '<div class="done"><div class="check" aria-hidden="true">✓</div>' +
      "<h1>You're booked for " + esc(d.date_label) + "</h1>" +
      '<p class="lead">' + esc(arrive) + "</p>" +
      '<div class="rows">' +
      "<div><span>Service</span><strong>" + esc(d.service_name) + "</strong></div>" +
      "<div><span>Address</span><strong>" + esc(d.address) + "</strong></div>" +
      fee +
      "</div>" +
      (phone ? '<p class="lead">Need to change anything? Call or text <a class="phone" href="' + esc(telHref(d.business_phone || state.business.phone)) + '">' + esc(phone) + "</a>.</p>" : "") +
      "</div>";
  }

  function renderZip() {
    app.innerHTML =
      "<h1>What's your ZIP code?</h1>" +
      '<p class="lead">We will check that we serve your area.</p>' +
      '<label>ZIP code<input class="zip" id="zip" inputmode="numeric" autocomplete="postal-code" maxlength="10" value="' + esc(state.zip) + '" /></label>' +
      '<button class="go" id="go" type="button">Check availability →</button>' +
      '<div id="out" class="msg" role="alert"></div>';
    document.getElementById("go").onclick = checkZip;
    document.getElementById("zip").addEventListener("keydown", function (e) { if (e.key === "Enter") checkZip(); });
  }

  function checkZip() {
    var zip = zip5(document.getElementById("zip").value);
    state.zip = zip;
    if (!/^\d{5}$/.test(zip)) return showError("Please enter a 5-digit ZIP code.");
    if (demo) {
      if (state.allowedZips.length && state.allowedZips.indexOf(zip) < 0) {
        clearError();
        state.stop = { kind: "zip", message: state.outOfArea };
        return render();
      }
      clearError();
      state.step += 1;
      return render();
    }
    state.loading = true;
    fetch(API + "/book-view?k=" + encodeURIComponent(key) + "&zip=" + encodeURIComponent(zip), { headers: headers() })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw Object.assign(new Error(j.error || "Could not check that ZIP"), j); return j; }); })
      .then(function () { state.step += 1; clearError(); render(); })
      .catch(function (e) {
        if (e.code === "out_of_area") {
          clearError();
          state.stop = { kind: "zip", message: e.out_of_area_message || e.message || state.outOfArea };
          render();
          return;
        }
        showError(e.message || "Could not check that ZIP");
      })
      .then(function () { state.loading = false; });
  }

  function renderService() {
    var selectedId = state.service && state.service.id;
    var cards = state.services.map(function (s, i) {
      var on = selectedId === s.id;
      var tab = on || (!selectedId && i === 0) ? "0" : "-1";
      var price = s.booking_price_label ? '<span class="price">' + esc(s.booking_price_label) + "</span>" : "";
      var mins = s.duration_minutes || state.jobMinutes;
      var desc = on && s.booking_description ? '<p class="desc">' + esc(s.booking_description) + "</p>" : "";
      return '<button class="svc' + (on ? " on" : "") + '" type="button" role="radio" data-id="' + esc(s.id) + '" aria-checked="' + (on ? "true" : "false") + '" tabindex="' + tab + '"><span class="svc-radio" aria-hidden="true">' + (on ? "✓" : "") + '</span><span class="svc-copy"><span class="svc-name">' + esc(s.name) + '</span><span class="svc-dur">' + esc(formatDuration(mins)) + "</span></span>" + price + desc + "</button>";
    }).join("");
    app.innerHTML =
      '<h1 id="step-title">What can we help with?</h1>' +
      '<p class="lead">Pick one to see open times.</p>' +
      '<div class="stack" role="radiogroup" aria-labelledby="step-title">' + (cards || "<p class=\"lead\">No services are open for booking.</p>") + "</div>" +
      '<button class="go" id="go" type="button"' + (state.service ? "" : " disabled") + ">Continue →</button>" +
      '<div id="out" class="msg" role="alert"></div>';
    var group = app.querySelector('[role="radiogroup"]');
    Array.prototype.forEach.call(app.querySelectorAll(".svc"), function (btn) {
      btn.onclick = function () {
        var id = btn.getAttribute("data-id");
        state.service = state.services.filter(function (s) { return s.id === id; })[0] || null;
        render('.svc[data-id="' + id + '"]');
      };
    });
    if (group) {
      group.addEventListener("keydown", function (e) {
        var radios = Array.prototype.slice.call(group.querySelectorAll(".svc"));
        var i = radios.indexOf(document.activeElement);
        if (i < 0) return;
        var next = i;
        if (e.key === "ArrowDown" || e.key === "ArrowRight") next = (i + 1) % radios.length;
        else if (e.key === "ArrowUp" || e.key === "ArrowLeft") next = (i - 1 + radios.length) % radios.length;
        else return;
        e.preventDefault();
        radios[next].click();
      });
    }
    document.getElementById("go").onclick = function () { loadSlots(false); };
  }

  function demoSlots() {
    var out = [];
    var start = new Date();
    start.setDate(start.getDate() + 1);
    start.setHours(8, 0, 0, 0);
    for (var d = 0; d < 5; d++) {
      var day = new Date(start.getTime() + d * 86400000);
      if (day.getDay() === 0) continue;
      var windows = state.windowMinutes > 0 ? [8, 10, 13] : [8, 10, 13, 15];
      windows.forEach(function (h) {
        var s = new Date(day);
        s.setHours(h, 0, 0, 0);
        var endH = state.windowMinutes > 0 ? h + Math.round(state.windowMinutes / 60) : h;
        var label = state.windowMinutes > 0
          ? formatHour(h) + " – " + formatHour(endH)
          : formatHour(h);
        out.push({
          start: s.toISOString(),
          window_start: s.toISOString(),
          window_end: state.windowMinutes > 0 ? new Date(s.getTime() + state.windowMinutes * 60000).toISOString() : null,
          label: label,
        });
      });
    }
    return out;
  }
  function formatHour(h) {
    var hr = ((h + 11) % 12) + 1;
    return hr + ":00 " + (h >= 12 ? "PM" : "AM");
  }

  function renderTimeLoading() {
    app.innerHTML =
      "<h1>Pick a day and time</h1>" +
      '<p class="lead">Loading open times…</p>' +
      '<div id="out" class="msg" role="alert"></div>';
    if (state.error) showError(state.error);
  }

  function loadSlots(stayOnTime) {
    if (!state.service) return showError("Please pick a service.");
    if (demo) {
      state.slots = demoSlots();
      state.day = "";
      state.slot = null;
      state.slotsStale = false;
      state.loading = false;
      clearError();
      if (!stayOnTime) state.step += 1;
      return render();
    }
    state.loading = true;
    var url = API + "/book-view?k=" + encodeURIComponent(key) + "&slots=1&job_type_id=" + encodeURIComponent(state.service.id);
    if (state.zip) url += "&zip=" + encodeURIComponent(state.zip);
    fetch(url, { headers: headers() })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw Object.assign(new Error(j.error || "Could not load times"), j); return j; }); })
      .then(function (d) {
        state.slots = d.slots || [];
        state.tz = d.tz || state.tz;
        state.day = "";
        state.slot = null;
        state.slotsStale = false;
        state.loading = false;
        clearError();
        if (!stayOnTime) state.step += 1;
        render();
      })
      .catch(function (e) {
        state.loading = false;
        if (e.code === "out_of_area") {
          clearError();
          state.stop = { kind: "zip", message: e.out_of_area_message || e.message || state.outOfArea };
          render();
          return;
        }
        if (stayOnTime || current() === "time") {
          renderTimeLoading();
          showError(e.message || "Could not load times");
          return;
        }
        showError(e.message || "Could not load times");
      });
  }

  function renderScreening() {
    var html = "<h1>A couple of quick questions</h1><p class=\"lead\">This helps us send the right person.</p>";
    state.screening.forEach(function (q, i) {
      var ans = state.answers[q.id] || "";
      var qid = "q-" + i;
      html += '<div class="q"><p id="' + qid + '">' + esc(q.question) + '</p><div class="yn" role="group" aria-labelledby="' + qid + '">' +
        '<button class="pill' + (ans === "yes" ? " on" : "") + '" type="button" data-id="' + esc(q.id) + '" data-ans="yes" aria-pressed="' + (ans === "yes" ? "true" : "false") + '">Yes</button>' +
        '<button class="pill' + (ans === "no" ? " on" : "") + '" type="button" data-id="' + esc(q.id) + '" data-ans="no" aria-pressed="' + (ans === "no" ? "true" : "false") + '">No</button>' +
        "</div></div>";
    });
    var ready = state.screening.every(function (q) { return state.answers[q.id] === "yes" || state.answers[q.id] === "no"; }) && !stopAnswerSelected();
    html += '<button class="go" id="go" type="button"' + (ready ? "" : " disabled") + ">Continue →</button><div id=\"out\" class=\"msg\" role=\"alert\"></div>";
    app.innerHTML = html;
    Array.prototype.forEach.call(app.querySelectorAll(".pill"), function (btn) {
      btn.onclick = function () {
        var id = btn.getAttribute("data-id");
        var ans = btn.getAttribute("data-ans");
        state.answers[id] = ans;
        var q = state.screening.filter(function (x) { return x.id === id; })[0];
        if (q && q.stop_on && q.stop_on === ans) {
          clearError();
          state.stop = { kind: "screen", message: q.stop_message || "Please call us so we can help with this right away." };
        }
        render('.pill[data-id="' + id + '"][data-ans="' + ans + '"]');
      };
    });
    var go = document.getElementById("go");
    if (go) go.onclick = function () { if (!stopAnswerSelected()) { clearError(); state.step += 1; render(); } };
  }

  function dayKey(iso) {
    return new Date(iso).toLocaleDateString("en-CA", { timeZone: state.tz });
  }
  function dayLabel(iso) {
    var dt = new Date(iso);
    return {
      dow: dt.toLocaleDateString("en-US", { timeZone: state.tz, weekday: "short" }),
      day: dt.toLocaleDateString("en-US", { timeZone: state.tz, month: "short", day: "numeric" }),
    };
  }

  function renderTime() {
    var days = [];
    var seen = {};
    state.slots.forEach(function (slot) {
      var keyDay = dayKey(slot.start);
      if (!seen[keyDay]) { seen[keyDay] = true; days.push(keyDay); }
    });
    if (!state.day && days.length) state.day = days[0];
    var dayBtns = days.map(function (d) {
      var sample = state.slots.filter(function (s) { return dayKey(s.start) === d; })[0];
      var lab = dayLabel(sample.start);
      var on = state.day === d;
      return '<button class="day' + (on ? " on" : "") + '" type="button" data-day="' + d + '" aria-pressed="' + (on ? "true" : "false") + '"><small>' + esc(lab.dow) + "</small>" + esc(lab.day) + "</button>";
    }).join("");
    var slots = state.slots.filter(function (s) { return dayKey(s.start) === state.day; }).map(function (s) {
      var on = state.slot && state.slot.start === s.start;
      return '<button class="slot' + (on ? " on" : "") + '" type="button" data-start="' + esc(s.start) + '" aria-pressed="' + (on ? "true" : "false") + '">' + esc(s.label) + "</button>";
    }).join("");
    app.innerHTML =
      "<h1>Pick a day and time</h1>" +
      '<p class="lead">' + (state.windowMinutes > 0 ? "Choose an arrival window that works for you." : "Choose an open time.") + "</p>" +
      (days.length ? '<div class="days">' + dayBtns + '</div><div class="stack" style="margin-top:12px">' + slots + "</div>" : '<p class="lead">No open times right now. Please call us.</p>') +
      '<button class="go" id="go" type="button"' + (state.slot ? "" : " disabled") + ">Continue →</button>" +
      '<div id="out" class="msg" role="alert"></div>';
    Array.prototype.forEach.call(app.querySelectorAll(".day"), function (btn) {
      btn.onclick = function () {
        state.day = btn.getAttribute("data-day");
        state.slot = null;
        render('.day[data-day="' + state.day + '"]');
      };
    });
    Array.prototype.forEach.call(app.querySelectorAll(".slot"), function (btn) {
      btn.onclick = function () {
        var start = btn.getAttribute("data-start");
        state.slot = state.slots.filter(function (s) { return s.start === start; })[0] || null;
        render('.slot[data-start="' + start + '"]');
      };
    });
    document.getElementById("go").onclick = function () { if (state.slot) { clearError(); state.step += 1; render(); } };
  }

  function summaryText() {
    var when = "";
    if (state.slot) {
      var day = new Date(state.slot.start).toLocaleDateString("en-US", { timeZone: state.tz, weekday: "short", month: "short", day: "numeric" });
      when = day + " · " + state.slot.label;
    }
    return (state.service ? state.service.name : "Visit") + (when ? " · " + when : "");
  }

  function goToTimeStep() {
    rememberDetails();
    clearError();
    var list = steps();
    state.step = list.indexOf("time");
    if (state.slotsStale) state.slots = [];
    render();
  }

  function renderDetails() {
    var zipBadge = state.hasZip && state.zip ? '<div class="zip-badge">ZIP ' + esc(state.zip) + "</div>" : "";
    app.innerHTML =
      '<div class="summary"><div>' + esc(summaryText()) + '</div><button type="button" id="change">Change</button></div>' +
      "<h1>Your details</h1>" +
      zipBadge +
      '<div class="fields">' +
      '<label>Your name<input id="name" autocomplete="name" value="' + esc(state.form.name) + '" /></label>' +
      '<label>Phone number<input id="phoneIn" type="tel" autocomplete="tel" value="' + esc(state.form.phone) + '" /></label>' +
      '<label>Street address<input id="address" autocomplete="street-address" value="' + esc(state.form.address) + '" /></label>' +
      '<label>Email <span style="font-weight:500;color:#64748b">(optional)</span><input id="email" type="email" autocomplete="email" value="' + esc(state.form.email) + '" /></label>' +
      '<label>Short note <span style="font-weight:500;color:#64748b">(optional)</span><textarea id="notes" placeholder="Anything that will help us prepare">' + esc(state.form.notes) + "</textarea></label>" +
      '<div class="hp" aria-hidden="true"><label>Leave blank<input id="hp" tabindex="-1" autocomplete="off" /></label></div>' +
      "</div>" +
      '<button class="go" id="go" type="button">Book my visit</button>' +
      '<div id="out" class="msg" role="alert"></div>' +
      '<p class="hint">We will confirm this visit on our schedule.</p>';
    document.getElementById("change").onclick = goToTimeStep;
    document.getElementById("go").onclick = submit;
    if (state.error) showError(state.error);
  }

  function submit() {
    rememberDetails();
    var name = document.getElementById("name").value.trim();
    var phone = document.getElementById("phoneIn").value.trim();
    var address = document.getElementById("address").value.trim();
    var email = document.getElementById("email").value.trim();
    var notes = document.getElementById("notes").value.trim();
    var hp = document.getElementById("hp").value;
    if (!name) return showError("Please enter your name.");
    if (!phone) return showError("Please enter a phone number.");
    if (!isStreetAddress(address)) return showError("Please enter the street address.");
    if (state.zip && address.indexOf(state.zip) < 0) address = address + ", " + state.zip;
    if (demo || preview) {
      var start = state.slot.start;
      state.done = {
        date_label: new Date(start).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" }),
        window_label: state.slot.label,
        arrival_window: !!state.slot.window_end,
        service_name: state.service.name,
        address: address,
        business_phone: state.business.phone,
        price_label: state.service.booking_price_label || "",
      };
      return render();
    }
    var go = document.getElementById("go");
    go.disabled = true;
    var answers = state.screening.map(function (q) {
      return { id: q.id, question: q.question, answer: state.answers[q.id] || "" };
    });
    var body = {
      k: key,
      name: name,
      phone: phone,
      email: email,
      address: address,
      notes: notes,
      job_type_id: state.service.id,
      start: state.slot.start,
      zip: state.zip,
      hp: hp,
      intake_answers: answers,
      screening_answers: answers,
    };
    if (state.slot.window_end) body.arrival_window_end = state.slot.window_end;
    fetch(API + "/book-create", { method: "POST", headers: headers(true), body: JSON.stringify(body) })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw Object.assign(new Error(j.error || "Could not book"), j); return j; }); })
      .then(function (j) { state.done = j; clearError(); render(); })
      .catch(function (e) {
        if (e.code === "screening_stopped") {
          clearError();
          state.stop = { kind: "screen", message: e.stop_message || e.message };
          render();
          return;
        }
        if (e.code === "out_of_area") {
          clearError();
          state.stop = { kind: "zip", message: e.out_of_area_message || e.message || state.outOfArea };
          render();
          return;
        }
        if (e.code === "slot_taken" || e.code === "daily_limit_reached" || /just taken|fully booked/i.test(e.message || "")) {
          state.slotsStale = true;
        }
        showError(e.message || "Could not book");
        go.disabled = false;
      });
  }

  function render(focusSelector) {
    setProgress();
    if (state.stop) renderStop();
    else if (state.done) renderDone();
    else {
      var step = current();
      if (step === "zip") renderZip();
      else if (step === "service") renderService();
      else if (step === "screening") renderScreening();
      else if (step === "time") {
        if (state.slotsStale) {
          state.slots = [];
          renderTimeLoading();
          if (!state.loading) loadSlots(true);
        } else renderTime();
      } else renderDetails();
    }
    if (state.error && !state.stop && !state.done) showError(state.error);
    if (!maybeFocusHeading()) restoreFocus(focusSelector);
  }

  backBtn.onclick = function () {
    rememberDetails();
    clearError();
    if (state.stop) {
      if (state.stop.kind === "screen") {
        state.screening.forEach(function (q) {
          if (q.stop_on && state.answers[q.id] === q.stop_on) delete state.answers[q.id];
        });
      }
      state.stop = null;
      render();
      return;
    }
    if (state.step > 0) { state.step -= 1; render(); }
  };

  function applyConfig(d) {
    setBrand(d.business || {});
    state.tz = d.tz || state.tz;
    state.services = d.services || [];
    state.screening = d.screening_questions || [];
    state.hasZip = !!d.has_zip_gate;
    state.allowedZips = d.allowed_zips || [];
    state.outOfArea = d.out_of_area_message || "Sorry, we don't currently service that ZIP code.";
    state.nextDayOnly = !!d.next_working_day_only;
    state.windowMinutes = d.arrival_window_minutes || 0;
    state.jobMinutes = d.job_minutes || 120;
    render();
  }

  if (preview) {
    var pill = document.createElement("div");
    pill.className = "preview-pill";
    pill.setAttribute("role", "status");
    pill.textContent = "Preview mode — test bookings won't save";
    var card = document.querySelector(".card");
    if (card) card.insertBefore(pill, document.getElementById("app"));
  }
  if (demo) {
    applyConfig({
      business: { name: q.get("n") || "C&C Plumbing Pros", phone: "9162957155", accent: "#c2410c", logo: window.previewWordmark ? window.previewWordmark("C&C Plumbing Pros", "#c2410c") : "" },
      services: [
        { id: "svc1", name: "Find a leak", duration_minutes: 240, booking_price_label: "$75 toward repair", booking_description: "Leak visit: $75, and it goes toward the repair if you hire us. We'll spend up to an hour tracking it down. If it needs a deeper search, we'll give you a price before we do any more." },
        { id: "svc2", name: "Fix a leak", duration_minutes: 240, booking_price_label: "$75 toward repair", booking_description: "Leak repair visit: $75, and it goes toward the repair if you hire us. We'll look at the leak, show you what it needs, and give you a clear written estimate before any work starts." },
        { id: "svc3", name: "Water service line estimate", duration_minutes: 120, booking_price_label: "Free estimate", booking_description: "Free on-site estimate for water service line repair or replacement." },
        { id: "svc4", name: "Water heater estimate", duration_minutes: 120, booking_price_label: "$75 toward work", booking_description: "$75 visit fee, applied toward the work if you hire us." },
        { id: "svc5", name: "Toilet, faucet, or shower valve", duration_minutes: 120 },
        { id: "svc6", name: "Backflow test", duration_minutes: 120 },
        { id: "svc7", name: "Second opinion / Something else", duration_minutes: 120 },
      ],
      has_zip_gate: !simpleDemo,
      allowed_zips: simpleDemo ? [] : ["95678", "95648", "95661", "95662", "95608", "95610"],
      out_of_area_message: "Sorry, we don't currently service that ZIP code. Please call or text (916) 295-7155.",
      screening_questions: simpleDemo ? [] : [
        { id: "own", question: "Do you own the home?" },
        { id: "leak", question: "Is water leaking right now?", stop_on: "yes", stop_message: "Active water leak? Please call us right away at (916) 295-7155 instead of booking online." },
      ],
      next_working_day_only: true,
      arrival_window_minutes: 120,
      job_minutes: 120,
      tz: "America/Los_Angeles",
    });
    return;
  }
  if (!key) {
    app.innerHTML = '<p class="lead">This booking link is not valid.</p>';
    return;
  }
  fetch(API + "/book-view?k=" + encodeURIComponent(key), { headers: headers() })
    .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || "Could not load booking"); return j; }); })
    .then(applyConfig)
    .catch(function (e) { app.innerHTML = '<p class="msg err" role="alert">' + esc(e.message || "Could not load booking") + "</p>"; });
})();
