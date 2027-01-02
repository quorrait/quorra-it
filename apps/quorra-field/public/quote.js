(function () {
  var API = "https://vlwsrrbofnnatctezsmn.supabase.co/functions/v1";
  var q = new URLSearchParams(location.search), t = q.get("t");
  var api = API;
  var app = document.getElementById("app");
  var usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
  var money = function (c) { return usd.format(c / 100); };
  var lineCents = function (qty, unit) {
    var q = Math.abs(Number(qty) || 0).toFixed(4).split(".");
    var digits = BigInt(q[0] + (q[1] + "0000").slice(0, 4));
    var prod = digits * BigInt(Math.trunc(Math.abs(Number(unit) || 0)));
    var n = Number((prod + 5000n) / 10000n);
    return (Number(qty) < 0) !== (Number(unit) < 0) ? -n : n;
  };
  var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };
  var fmt = function (iso) { return new Date(iso).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" }); };
  function fail(m) { app.innerHTML = '<div class="card empty"><b>' + esc(m) + "</b></div>"; }
  var demo = q.get("demo") === "1";
  if (!t && !demo) return fail("This quote link is not valid.");

  function post(body) {
    if (demo) return Promise.reject(new Error("Preview only. On a live account this sends your answer."));
    body.t = t;
    return fetch(api + "/quote-respond", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || "Something went wrong"); return j; }); });
  }

  var changing = false;
  var fmtT = function (iso) { return new Date(iso).toLocaleString("en-US", { weekday: "long", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); };
  // Same wording as formatOffer() in src/lib/offerSlots.ts. Always the business time zone.
  function clockPart(iso, tz) {
    var bits = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit", hour12: true }).formatToParts(new Date(iso));
    var hour = "", minute = "", raw = "";
    bits.forEach(function (p) { if (p.type === "hour") hour = p.value; if (p.type === "minute") minute = p.value; if (p.type === "dayPeriod") raw = p.value; });
    var period = String(raw).toLowerCase().replace(/\./g, "").replace(/\s/g, "");
    if (!hour || (period !== "am" && period !== "pm")) return null;
    return { hm: minute === "00" ? hour : hour + ":" + minute, period: period };
  }
  function formatOffer(start, end, tz) {
    var day = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric" }).format(new Date(start));
    var a = clockPart(start, tz), b = clockPart(end, tz);
    if (!a || !b) return day;
    var range = a.period === b.period ? a.hm + "\u2013" + b.hm + a.period : a.hm + a.period + "\u2013" + b.hm + b.period;
    return day + ", " + range;
  }
  function offeredList(d) {
    var tz = d.tz || "America/Los_Angeles";
    var now = Date.now();
    return (d.offered_slots || []).filter(function (s) {
      return s && s.start && s.end && new Date(s.start).getTime() > now;
    }).map(function (s) { return { start: s.start, end: s.end, label: formatOffer(s.start, s.end, tz) }; });
  }
  function render(d) {
    var b = d.business || {};
    if (window.applyContractorBrand) b = Object.assign({}, b, window.applyContractorBrand(b, { page: "Your quote" }));
    window.__quotePlans = Array.isArray(d.offered_plans) ? d.offered_plans : [];
    var first = String(d.customer || "").trim().split(/\s+/)[0] || "there";
    var h = "";
    var member = (d.items || []).some(function (li) { return li.member_label; });
    var saved = 0;
    (d.items || []).forEach(function (li) {
      if (li.member_label && li.list_unit_cents != null && li.list_unit_cents > li.unit_cents) saved += lineCents(li.qty, li.list_unit_cents - li.unit_cents);
    });
    h += '<div class="card"><div class="hello">Hi <b>' + esc(first) + '</b></div><div class="kicker">Quote #' + esc(d.number) + (member ? ' <span class="badge">Member</span>' : "") + " · valid until " + esc(fmt(d.valid_until)) + "</div><h1 style=\"margin-top:8px\">" + esc(d.title) + "</h1>";
    if (d.option_image && /^data:image\/(png|jpe?g|gif|webp);base64,/i.test(d.option_image)) h += '<img src="' + d.option_image.replace(/"/g, "") + '" alt="" style="max-width:100%;max-height:220px;object-fit:contain;border-radius:12px;margin:10px 0" />';
    (d.items || []).forEach(function (li) {
      var note = li.member_label ? '<div class="member-note" style="color:#137a3c">' + esc(li.member_label) + (li.list_unit_cents != null && li.list_unit_cents > li.unit_cents ? " · was <s>" + esc(money(li.list_unit_cents)) + "</s>" : "") + "</div>" : "";
      h += '<div class="li"><div>' + esc(li.description || "Item") + note + '<div class="muted">' + esc(li.qty) + " × " + esc(money(li.unit_cents)) + "</div></div><b>" + esc(money(lineCents(li.qty, li.unit_cents))) + "</b></div>";
    });
    if (saved > 0) h += '<div class="tot save" style="color:#137a3c"><span>Member savings</span><span>\u2212' + esc(money(saved)) + "</span></div>";
    h += '<div class="tot muted"><span>Subtotal</span><span>' + esc(money(d.subtotal_cents)) + "</span></div>";
    h += '<div class="tot muted"><span>Tax (' + esc(d.tax_rate) + '%)</span><span>' + esc(money(d.total_cents - d.subtotal_cents)) + "</span></div>";
    h += '<div class="tot g"><span>Total</span><span>' + esc(money(d.total_cents)) + "</span></div>";
    if (d.deposit_cents > 0) h += '<div class="tot"><span>Deposit</span><span>' + esc(money(d.deposit_cents)) + "</span></div>";
    if (d.notes) h += '<p class="muted" style="white-space:pre-wrap;margin-top:12px">' + esc(d.notes) + "</p>";
    h += "</div>";
    h += planOfferHtml(d);

    var offers = offeredList(d);
    var offerPick = !!d.times_offered && !d.scheduled_for && !changing && (d.status === "sent" || d.status === "approved");
    var declineBox = '<details><summary>Decline this quote</summary><label>Reason (optional)<select id="why"><option value="">Select a reason</option><option>Price too high</option><option>Went with someone else</option><option>Not ready yet</option><option>Other</option></select></label><label id="whyo" style="display:none">Tell us more<input id="whyt" type="text" maxlength="150" placeholder="Type your reason"></label><button class="decline" id="dec">Decline quote</button></details>';
    var picking = d.status === "approved" && (!d.scheduled_for || changing) && !offerPick;
    if (d.status === "approved" && d.scheduled_for && !changing) {
      var canChange = d.job_status === "scheduled" && d.slots;
      h += '<div class="card"><div class="msg ok">Quote accepted. You are scheduled for ' + esc(fmtT(d.scheduled_for)) + ".</div>" +
        '<button class="accept" id="ics">Add to my phone calendar</button><a id="gcal" class="quiet" target="_blank" rel="noopener" style="display:block;text-align:center;margin-top:10px;font-weight:700">Add to Google Calendar</a>' +
        (d.job_status === "scheduled" ? '<button class="decline" id="chg">Reschedule</button>' : "") + "</div>";
    } else if (picking) {
      var days = {}, order = [];
      (d.slots || []).forEach(function (iso) { var k = new Date(iso).toDateString(); if (!days[k]) { days[k] = []; order.push(k); } days[k].push(iso); });
      h += '<div class="card actions"><b>' + (changing ? "Pick a new time" : "Quote accepted. Pick a time") + '</b><div class="muted">These are the times we have open. Pick one and we will text you a confirmation.</div>';
      if (!order.length) h += '<div class="msg">No online times are open right now. Please call ' + esc(b.phone || "us") + " to schedule.</div>";
      else {
        h += '<div class="cal" id="cal"></div><div class="muted" id="dlabel" style="margin-top:10px">Pick a day to see open times.</div>';
        h += '<div id="times" class="times"></div>';
        h += '<button class="accept" id="book" disabled>Confirm time</button>';
      }
      h += (changing ? '<button class="decline" id="keep">Keep my current time</button>' : "") + '<div id="out" role="status"></div></div>';
    } else if (d.status === "declined") {
      h += '<div class="card"><div class="msg">This quote was declined. If you change your mind, please contact us.</div></div>';
    } else if (offerPick) {
      h += '<div class="card actions"><b>' + (offers.length ? "Pick a time to approve" : "Those times are no longer open") + "</b>";
      h += '<div class="muted">' + (offers.length ? "Choose one of the times we set aside. We will book it and text you a confirmation." : "None of the times we offered are still open. Tell us what works and we will get back to you.") + "</div>";
      if (d.schedule_note) h += '<div class="msg ok">We have your note: ' + esc(d.schedule_note) + (offers.length ? ". You can still pick a time below, or wait for us to call." : ". We will be in touch.") + "</div>";
      if (offers.length) {
        h += '<div class="offer-list">';
        offers.forEach(function (s) { h += '<button type="button" class="offer" data-start="' + esc(s.start) + '" data-end="' + esc(s.end) + '">' + esc(s.label) + "</button>"; });
        h += '</div><button class="accept" id="bookslot" disabled>Approve and book this time</button>';
      }
      h += '<details><summary>None of these times work</summary><label>What works better? (optional)<textarea id="note" maxlength="500" placeholder="Tue after 3, or next week"></textarea></label><button class="alt" id="ask">Request other times</button></details>';
      if (d.status === "sent") h += declineBox;
      h += '<div id="out" role="status"></div></div>';
    } else if (d.status === "sent") {
      h += '<div class="card actions"><b>Accept this quote</b><div class="muted">Next you will choose a time that works for you.</div>' +
        '<button class="accept" id="acc">Accept quote</button>' +
        declineBox +
        '<div id="out" role="status"></div></div>';
    } else {
      h += '<div class="card"><div class="msg">This quote is not available to accept yet.</div></div>';
    }
    var manageUrl = "";
    try {
      var manage = new URL(String(b.manage_url || ""));
      var host = manage.hostname.toLowerCase();
      var path = manage.pathname.replace(/\/+$/, "");
      var key = manage.searchParams.get("k") || "";
      var slug = (path.match(/^\/p\/([a-z0-9]+(?:-[a-z0-9]+)*)$/) || [])[1] || "";
      var slugOk = window.portalSlugOk ? window.portalSlugOk(slug) : "";
      if (manage.protocol === "https:" && !manage.username && (host === "quorradispatch.com" || host === "www.quorradispatch.com")) {
        if ((path === "/app/manage.html" || path === "/app/manage") && /^[a-zA-Z0-9]{16,64}$/.test(key)) manageUrl = manage.origin + path + "?k=" + encodeURIComponent(key);
        else if (slugOk && !manage.search) manageUrl = manage.origin + "/p/" + slugOk;
      }
    } catch (e) { manageUrl = ""; }
    if (manageUrl) h += '<p class="muted" style="text-align:center"><a href="' + esc(manageUrl) + '">Already a member? Manage your plan</a></p>';
    app.innerHTML = h;

    var out = function (cls, m) { var o = document.getElementById("out"); if (o) { o.className = "msg " + cls; o.textContent = m; } };
    var chosenOffer = null;
    Array.prototype.forEach.call(document.querySelectorAll(".offer"), function (el) {
      el.onclick = function () {
        chosenOffer = { start: el.getAttribute("data-start"), end: el.getAttribute("data-end") };
        var book = document.getElementById("bookslot");
        if (book) book.disabled = false;
        Array.prototype.forEach.call(document.querySelectorAll(".offer"), function (x) { x.classList.toggle("on", x === el); });
      };
    });
    var bookSlot = document.getElementById("bookslot");
    if (bookSlot) bookSlot.onclick = function () {
      if (!chosenOffer) return;
      bookSlot.disabled = true; bookSlot.textContent = "Booking...";
      post({ action: "schedule", start: chosenOffer.start, end: chosenOffer.end, return_to: location.href.split("?")[0], api: api })
        .then(function () { changing = false; return load(); })
        .catch(function (e) { bookSlot.disabled = false; bookSlot.textContent = "Approve and book this time"; out("err", e.message); });
    };
    var ask = document.getElementById("ask");
    if (ask) ask.onclick = function () {
      ask.disabled = true;
      var noteEl = document.getElementById("note");
      post({ action: "request_times", note: noteEl ? noteEl.value : "", return_to: location.href.split("?")[0], api: api })
        .then(function () { return load(); })
        .catch(function (e) { ask.disabled = false; out("err", e.message); });
    };
    var acc = document.getElementById("acc");
    if (acc) acc.onclick = function () {
      acc.disabled = true;
      post({ action: "accept", return_to: location.href.split("?")[0], api: api }).then(function () { return load(); }).catch(function (e) { acc.disabled = false; out("err", e.message); });
    };
    var icsBtn = document.getElementById("ics");
    if (icsBtn) {
      var st = new Date(d.scheduled_for), en = new Date(d.scheduled_end || (st.getTime() + 7200000));
      var z = function (x) { return x.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, ""); };
      var ttl = (d.title || "Service visit") + " - " + (b.name || "");
      var prod = String(b.name || "Visit").replace(/[\r\n,;\\]/g, " ").trim().slice(0, 60) || "Visit";
      var ics = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//" + prod + "//EN\r\nBEGIN:VEVENT\r\nUID:" + z(st) + "-" + (d.number || "q") + "@visit\r\nDTSTAMP:" + z(new Date()) + "\r\nDTSTART:" + z(st) + "\r\nDTEND:" + z(en) + "\r\nSUMMARY:" + ttl.replace(/[,;]/g, " ") + "\r\nDESCRIPTION:" + (b.phone ? "Questions? Call " + b.phone : "") + "\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
      icsBtn.onclick = function () {
        var blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
        var a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "visit.ics"; document.body.appendChild(a); a.click(); a.remove();
      };
      document.getElementById("gcal").href = "https://calendar.google.com/calendar/render?action=TEMPLATE&text=" + encodeURIComponent(ttl) + "&dates=" + z(st) + "/" + z(en) + "&details=" + encodeURIComponent(b.phone ? "Questions? Call " + b.phone : "");
    }
    var chg = document.getElementById("chg");
    if (chg) chg.onclick = function () { changing = true; load(); };
    var keep = document.getElementById("keep");
    if (keep) keep.onclick = function () { changing = false; load(); };
    var calEl = document.getElementById("cal");
    if (calEl) {
      var chosen = "", book = document.getElementById("book");
      var first = new Date(days[order[0]][0]); var cur = new Date(first.getFullYear(), first.getMonth(), 1);
      var lastD = new Date(days[order[order.length - 1]][0]); var lastM = new Date(lastD.getFullYear(), lastD.getMonth(), 1);
      var selKey = "";
      var showTimes = function (k) {
        selKey = k; chosen = ""; book.disabled = true;
        document.getElementById("dlabel").textContent = new Date(days[k][0]).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
        document.getElementById("times").innerHTML = days[k].map(function (iso) {
          return '<button type="button" class="slot" data-iso="' + esc(iso) + '">' + esc(new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })) + "</button>";
        }).join("");
        Array.prototype.forEach.call(document.querySelectorAll(".slot"), function (el) {
          el.onclick = function () {
            chosen = el.getAttribute("data-iso"); book.disabled = false;
            Array.prototype.forEach.call(document.querySelectorAll(".slot"), function (x) { x.classList.toggle("on", x === el); });
          };
        });
        drawCal();
      };
      var drawCal = function () {
        var y = cur.getFullYear(), m = cur.getMonth();
        var h2 = '<div class="cal-h"><button type="button" id="pm"' + (cur <= new Date(first.getFullYear(), first.getMonth(), 1) ? " disabled" : "") + '>&lsaquo;</button><span>' + cur.toLocaleDateString("en-US", { month: "long", year: "numeric" }) + '</span><button type="button" id="nm"' + (cur >= lastM ? " disabled" : "") + '>&rsaquo;</button></div><div class="cal-g">';
        ["S", "M", "T", "W", "T", "F", "S"].forEach(function (w) { h2 += "<b>" + w + "</b>"; });
        for (var i = 0; i < new Date(y, m, 1).getDay(); i++) h2 += "<span></span>";
        for (var d = 1; d <= new Date(y, m + 1, 0).getDate(); d++) {
          var k = new Date(y, m, d).toDateString(), has = !!days[k];
          h2 += '<button type="button" class="d' + (has ? " has" : "") + (k === new Date().toDateString() ? " today" : "") + (k === selKey ? " sel" : "") + '" data-k="' + esc(k) + '"' + (has ? "" : " disabled") + ">" + esc(d) + "</button>";
        }
        calEl.innerHTML = h2 + '</div><div class="cal-key"><span><i class="swatch-open"></i>Open days</span><span><i style="box-shadow:inset 0 0 0 2px #0f1b2d"></i>Today, ' + new Date().toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" }) + "</span></div>";
        document.getElementById("pm").onclick = function () { cur = new Date(y, m - 1, 1); drawCal(); };
        document.getElementById("nm").onclick = function () { cur = new Date(y, m + 1, 1); drawCal(); };
        Array.prototype.forEach.call(calEl.querySelectorAll(".d.has"), function (el) { el.onclick = function () { showTimes(el.getAttribute("data-k")); }; });
      };
      drawCal();
      book.onclick = function () {
        if (!chosen) return;
        book.disabled = true; book.textContent = "Booking...";
        post({ action: "schedule", start: chosen, return_to: location.href.split("?")[0], api: api })
          .then(function () { changing = false; return load(); })
          .catch(function (e) { book.disabled = false; book.textContent = "Confirm time"; out("err", e.message); });
      };
    }
    var whySel = document.getElementById("why");
    if (whySel) whySel.onchange = function () { document.getElementById("whyo").style.display = whySel.value === "Other" ? "block" : "none"; };
    var dec = document.getElementById("dec");
    if (dec) dec.onclick = function () {
      dec.disabled = true;
      post({ action: "decline", reason: (function () { var v = document.getElementById("why").value; var o = document.getElementById("whyt").value.trim(); return v === "Other" && o ? "Other: " + o : v; })() })
        .then(function () { return load(); })
        .catch(function (e) { dec.disabled = false; out("err", e.message); });
    };
    bindPlanOffer();
  }

  function introOf(p, interval) {
    var regular = interval === "year" ? p.yearly_price_cents : p.monthly_price_cents;
    var intro = interval === "year" ? p.yearly_intro_price_cents : p.monthly_intro_price_cents;
    if (regular == null || intro == null || !(intro > 0) || intro >= regular) return null;
    var months = interval === "month" ? Math.min(24, Math.max(1, Math.floor(Number(p.monthly_intro_months) || 12))) : null;
    return { intro: intro, regular: regular, months: months };
  }
  function compactMoney(c) { return c % 100 === 0 ? "$" + (c / 100) : money(c); }
  function planPickHtml(p, selected) {
    var h = '<div class="plan-pick">';
    ["month", "year"].forEach(function (interval) {
      var cents = interval === "year" ? p.yearly_price_cents : p.monthly_price_cents;
      if (cents == null) return;
      var intro = introOf(p, interval);
      var on = selected === interval ? " on" : "";
      h += '<button type="button" class="plan-card' + on + '" data-interval-pick="' + esc(p.id) + '" data-interval="' + interval + '">';
      h += '<span class="plan-card-kicker">' + (interval === "year" ? "Yearly" : "Monthly") + "</span>";
      if (intro) {
        h += '<span class="plan-card-price">' + esc(interval === "year" ? compactMoney(intro.intro) : money(intro.intro) + "/mo") + "</span>";
        h += '<span class="plan-card-sub">' + esc(interval === "year" ? "First year, then " + compactMoney(intro.regular) + "/yr" : "First " + intro.months + " mos, then " + compactMoney(intro.regular) + "/mo") + "</span>";
      } else {
        h += '<span class="plan-card-price">' + esc(money(cents) + (interval === "year" ? "/yr" : "/mo")) + "</span>";
      }
      h += "</button>";
    });
    return h + "</div>";
  }
  function renewalText(name, cents, interval, minimumMonths, mode, flatCents, intro) {
    var every = interval === "year" ? "year" : "month";
    var months = every === "month" ? Math.floor(Number(minimumMonths) || 0) : 0;
    var introOn = intro && intro.intro > 0 && intro.intro < cents;
    var introPrice = introOn ? money(intro.intro) : "";
    var introMonths = introOn && interval === "month" ? intro.months : 12;
    var leave = "You can cancel online after that term ends. Until then the membership continues.";
    if (mode === "flat" && Math.floor(Number(flatCents) || 0) > 0) leave = "You can cancel online during the term by paying a " + money(flatCents) + " early-cancellation fee.";
    if (mode === "remaining") leave = "You can cancel online during the term by paying the monthly price for each month left in the term.";
    if (introOn && interval === "month" && months > 0) {
      return name + " is " + introPrice + " every month for the first " + introMonths + " months, then renews automatically at " + money(cents) + " every month. You agree to a minimum term of " + months + " months. Your card is charged " + introPrice + " today and again each month. " + leave + " After the term it continues month to month until you cancel. If you cancel after the term, you keep member pricing until the end of the period you already paid for, and you will not be charged again.";
    }
    if (introOn && interval === "month") {
      return name + " is " + introPrice + " every month for the first " + introMonths + " months, then renews automatically at " + money(cents) + " every month until you cancel. Your card is charged " + introPrice + " today and again each month during the intro period, then " + money(cents) + ". You can cancel online anytime from your customer portal. If you cancel, you keep member pricing until the end of the period you already paid for, and you will not be charged again.";
    }
    if (introOn && interval === "year") {
      return name + " is " + introPrice + " for the first year, then renews automatically at " + money(cents) + " every year until you cancel. Your card is charged " + introPrice + " today and " + money(cents) + " at the start of each following year. You can cancel online anytime from your customer portal. If you cancel, you keep member pricing until the end of the period you already paid for, and you will not be charged again.";
    }
    if (months > 0) {
      return name + " renews automatically at " + money(cents) + " every month. You agree to a minimum term of " + months + " months. Your card is charged today and again each month. " + leave + " After the term it continues month to month until you cancel. If you cancel after the term, you keep member pricing until the end of the period you already paid for, and you will not be charged again.";
    }
    return name + " renews automatically at " + money(cents) + " every " + every + " until you cancel. Your card is charged today and again at the start of each " + every + ". You can cancel online anytime from your customer portal. If you cancel, you keep member pricing until the end of the period you already paid for, and you will not be charged again.";
  }
  function planOfferHtml(d) {
    var plans = Array.isArray(d.offered_plans) ? d.offered_plans : [];
    if (!plans.length) return "";
    var h = '<div class="card" id="plan-offer"><b>Membership options</b>';
    if (q.get("membership")) h += '<div class="msg ok">You are signed up. This membership renews automatically until you cancel. You can cancel from your customer portal.</div>';
    if (d.already_member) {
      h += '<div class="muted" style="margin-top:8px">You already have ' + esc(d.member_plan_name || "a membership") + ". These options are for customers who want to join.</div>";
      return h + "</div>";
    }
    h += '<div class="muted" style="margin-top:6px">Join a plan if you want. You can still accept this quote without joining.</div>';
    plans.forEach(function (p) {
      var month = p.monthly_price_cents != null;
      var year = p.yearly_price_cents != null;
      var start = month ? "month" : "year";
      h += '<div class="terms" data-plan="' + esc(p.id) + '"><b>' + esc(p.name) + "</b>";
      if (p.description) h += '<div class="muted">' + esc(p.description) + "</div>";
      if (p.perks) h += '<ul class="perk">' + String(p.perks).split(/\n/).filter(Boolean).map(function (line) { return "<li>" + esc(line) + "</li>"; }).join("") + "</ul>";
      if (!d.can_join_plan) {
        var prices = [];
        if (month) {
          var monthIntro = introOf(p, "month");
          prices.push(monthIntro ? money(monthIntro.intro) + "/mo for " + monthIntro.months + " mos, then " + money(p.monthly_price_cents) + "/mo" : money(p.monthly_price_cents) + "/mo");
        }
        if (year) {
          var yearIntro = introOf(p, "year");
          prices.push(yearIntro ? compactMoney(yearIntro.intro) + " first year, then " + money(p.yearly_price_cents) + "/yr" : money(p.yearly_price_cents) + "/yr");
        }
        if (prices.length) h += '<div class="muted" style="margin-top:8px">' + esc(prices.join(" · ")) + "</div>";
      } else {
        h += planPickHtml(p, start);
        h += planJoinHtml(p, start);
      }
      h += "</div>";
    });
    if (!d.can_join_plan) h += '<div class="msg">Online signup is not available yet. Please contact ' + esc((d.business || {}).name || "the business") + ".</div>";
    h += "</div>";
    return h;
  }
  function planJoinHtml(p, interval) {
    var cents = interval === "year" ? p.yearly_price_cents : p.monthly_price_cents;
    if (cents == null) return "";
    var intro = introOf(p, interval);
    var charge = intro ? intro.intro : cents;
    var id = p.id + "-" + interval;
    var termMonths = Math.floor(Number(p.minimum_months) || 0);
    var agree = "I agree that this membership renews automatically until I cancel.";
    if (termMonths > 0 && interval === "month" && p.early_cancel_mode === "flat" && Math.floor(Number(p.early_cancel_flat_cents) || 0) > 0) {
      agree = "I agree to a " + termMonths + "-month minimum term. If I cancel during the term, my card is charged a " + money(p.early_cancel_flat_cents) + " early-cancellation fee. After the term, this membership renews month to month until I cancel.";
    } else if (termMonths > 0 && interval === "month" && p.early_cancel_mode === "remaining") {
      agree = "I agree to a " + termMonths + "-month minimum term. If I cancel during the term, my card is charged the monthly price for each month left. After the term, this membership renews month to month until I cancel.";
    } else if (termMonths > 0 && interval === "month") {
      agree = "I agree to a " + termMonths + "-month minimum term. After that, this membership renews month to month until I cancel.";
    }
    var h = '<div class="plan-join" data-plan-join="' + esc(p.id) + '">';
    h += '<p style="margin:10px 0 0"><b>Automatic renewal</b><br>' + esc(renewalText(p.name, cents, interval, p.minimum_months, p.early_cancel_mode, p.early_cancel_flat_cents, intro)) + "</p>";
    h += '<label class="agree"><input type="checkbox" data-agree="' + esc(id) + '"> ' + esc(agree) + "</label>";
    h += '<button type="button" class="accept" data-join="' + esc(p.id) + '" data-interval="' + interval + '" data-need="' + esc(id) + '" disabled>Join · ' + esc(money(charge)) + (interval === "year" ? "/yr" : "/mo") + "</button>";
    h += '<div class="pout" role="status"></div></div>';
    return h;
  }
  function bindPlanOffer() {
    Array.prototype.forEach.call(document.querySelectorAll("[data-interval-pick]"), function (chip) {
      chip.onclick = function () {
        var planId = chip.getAttribute("data-interval-pick");
        var interval = chip.getAttribute("data-interval");
        var card = chip.closest("[data-plan]");
        if (!card) return;
        Array.prototype.forEach.call(card.querySelectorAll("[data-interval-pick]"), function (x) { x.classList.toggle("on", x === chip); });
        var join = card.querySelector("[data-plan-join]");
        var plan = null;
        // The last loaded quote is kept on window so a month/year tap can redraw one plan.
        var plans = (window.__quotePlans || []);
        plans.forEach(function (p) { if (p.id === planId) plan = p; });
        if (join && plan) join.outerHTML = planJoinHtml(plan, interval);
        bindPlanJoin();
      };
    });
    bindPlanJoin();
  }
  function bindPlanJoin() {
    Array.prototype.forEach.call(document.querySelectorAll("[data-agree]"), function (box) {
      box.onchange = function () {
        var id = box.getAttribute("data-agree");
        Array.prototype.forEach.call(document.querySelectorAll('[data-need="' + id + '"]'), function (btn) { btn.disabled = !box.checked; });
      };
    });
    Array.prototype.forEach.call(document.querySelectorAll("[data-join]"), function (btn) {
      btn.onclick = function () {
        function pout(cls, message) {
          var box = btn.parentNode ? btn.parentNode.querySelector(".pout") : null;
          if (box) { box.className = "msg pout " + cls; box.textContent = message; }
        }
        if (demo) { pout("info", "Preview only: on a live account this opens a secure page to add a card. The membership renews until the customer cancels."); return; }
        var need = document.querySelector('[data-agree="' + btn.getAttribute("data-need") + '"]');
        if (!need || !need.checked) { pout("err", "Agree to the automatic renewal terms to continue."); return; }
        btn.disabled = true;
        fetch(api + "/membership-checkout", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ quote_t: t, plan_id: btn.getAttribute("data-join"), interval: btn.getAttribute("data-interval"), terms_accepted: true, return_to: location.href.split("?")[0] + "?t=" + encodeURIComponent(t) }) })
          .then(function (r) { return r.json().then(function (j) { if (!r.ok || !j.url) throw new Error(j.error || "Could not start signup"); location.href = j.url; }); })
          .catch(function (e) { btn.disabled = false; pout("err", e.message); });
      };
    });
  }

  function load() {
    if (demo) {
      var soon = new Date(Date.now() + 14 * 86400000).toISOString();
      var sample = {
        number: 311, title: "Water heater replacement", status: "sent", customer: "Dana Whitfield", valid_until: soon,
        tax_rate: 0, subtotal_cents: 136400, total_cents: 136400, notes: "Includes haul-away of the old unit.",
        business: { name: "Summit Home Services", phone: "(916) 555-0142", email: "office@summithome.example", accent: /^#[0-9a-f]{6}$/i.test(q.get("accent") || "") ? q.get("accent") : "#0F2742", logo: window.previewWordmark ? window.previewWordmark("Summit Home Services", /^#[0-9a-f]{6}$/i.test(q.get("accent") || "") ? q.get("accent") : "#0F2742") : "" },
        items: [
          { description: "40 gal water heater", qty: 1, unit_cents: 98900 },
          { description: "Labor", qty: 3, unit_cents: 12500 }
        ],
        offered_plans: [{ id: "care", name: "Care Plan", description: "Member pricing and a yearly inspection.", perks: "Priority scheduling\nService call member price\nAnnual inspection", monthly_price_cents: 1500, yearly_price_cents: 15900, monthly_intro_price_cents: 995, monthly_intro_months: 12, yearly_intro_price_cents: 9900 }],
        can_join_plan: true,
        already_member: false
      };
      if (q.get("offer") === "1") {
        sample.times_offered = true;
        sample.tz = "America/Los_Angeles";
        sample.offered_slots = [
          { start: "2026-12-15T16:00:00.000Z", end: "2026-12-15T18:00:00.000Z" },
          { start: "2026-12-16T21:00:00.000Z", end: "2026-12-16T23:00:00.000Z" }
        ];
      }
      return render(sample);
    }
    return fetch(api + "/quote-view?slots=1&t=" + encodeURIComponent(t))
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || (r.status === 404 ? "The online quote is not switched on yet (the quote-view function is not deployed)." : r.status === 401 ? "The online quote needs to be redeployed with Verify JWT turned off." : (j.message || j.msg || "Could not load this quote (error " + r.status + ")"))); return j; }); })
      .then(render)
      .catch(function (e) { fail(e.message); });
  }
  load();
})();
