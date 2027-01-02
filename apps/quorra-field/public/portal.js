(function () {
  var API = "https://vlwsrrbofnnatctezsmn.supabase.co/functions/v1";
  var q = new URLSearchParams(location.search), t = q.get("t");
  var api = API;
  var demo = q.get("demo") === "1";
  var app = document.getElementById("app");
  var usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
  var money = function (c) { return usd.format(c / 100); };
  // Same integer-cent multiply as the invoice. Float Math.round(qty * cents) is a cent or two low.
  var lineCents = function (qty, unit) {
    var q = Math.abs(Number(qty) || 0).toFixed(4).split(".");
    var digits = BigInt(q[0] + (q[1] + "0000").slice(0, 4));
    var prod = digits * BigInt(Math.trunc(Math.abs(Number(unit) || 0)));
    var n = Number((prod + 5000n) / 10000n);
    return (Number(qty) < 0) !== (Number(unit) < 0) ? -n : n;
  };
  var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };
  var fmt = function (iso) { return new Date(String(iso).length === 10 ? iso + "T12:00:00" : iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }); };
  var day = function (n) { return new Date(Date.now() + n * 86400000).toISOString().slice(0, 10); };
  function fail(m) { app.innerHTML = '<div class="card empty"><b>' + esc(m) + "</b></div>"; }
  if (!demo && !t) return fail("This link is not valid.");
  var here = location.origin + location.pathname + "?" + (demo ? "demo=1" : "t=" + encodeURIComponent(t));
  // Keep identical to quotePageUrl in src/lib/customerPage.ts.
  // /app/portal (the address after the .html redirect) must still open /app/quote.html.
  function quotePageUrl(pageUrl) {
    var url = new URL(pageUrl);
    var path = url.pathname.replace(/\/+$/, "").replace(/\.html$/i, "");
    var slash = path.lastIndexOf("/");
    var dir = slash >= 0 ? path.slice(0, slash) : "";
    url.pathname = dir + "/quote.html";
    url.search = "";
    url.hash = "";
    return url.origin + url.pathname;
  }
  var quoteBase = quotePageUrl(location.href);

  var SAMPLE = {
    customer: "Dana Whitfield", can_pay: true,
    business: { name: "Summit Home Services", phone: "(916) 555-0142", email: "office@summithome.example", accent: "#0F2742" },
    invoices: [
      { id: "d1", number: 1042, status: "sent", issued_at: day(-20), due_at: day(-6), items: [{ description: "Replace kitchen faucet", qty: 1, unit_cents: 89000, list_unit_cents: 98000, member_label: "Member price" }, { description: "Labor", qty: 6, unit_cents: 14333 }], total_cents: 183998, paid_cents: 50000, balance_cents: 133998, payments: [{ amount_cents: 50000, date: day(-18), method: "card" }] },
      { id: "d2", number: 1051, status: "sent", issued_at: day(-3), due_at: day(11), total_cents: 42500, paid_cents: 0, balance_cents: 42500, payments: [] },
      { id: "d3", number: 1018, status: "paid", issued_at: day(-70), due_at: day(-56), total_cents: 96000, paid_cents: 96000, balance_cents: 0, payments: [{ amount_cents: 96000, date: day(-60), method: "card" }] }
    ],
    quotes: [{ number: 311, title: "Water heater replacement", status: "sent", token: "demo", total_cents: 136400, offers_plans: true }, { number: 288, title: "Drain cleaning", status: "approved", token: "demo", total_cents: 18500 }],
    can_join: true,
    membership: null,
    plans: [{ id: "care", name: "Care Plan", description: "Member pricing and a yearly inspection.", perks: "Priority scheduling\nService call member price\nAnnual inspection", monthly_price_cents: 1500, yearly_price_cents: 15900, monthly_intro_price_cents: 995, monthly_intro_months: 12, yearly_intro_price_cents: 9900 }],
    checkups: [
      { id: "r-new", report_id: "r-new", title: "Whole-Home Plumbing Health Report", done_at: day(-30), url: "" },
      { id: "visit-old", report_id: null, title: "Care Plan - Yearly Visit", done_at: day(-400), url: "" }
    ]
  };

  function itemNote(li) {
    if (!li || !li.member_label) return "";
    var was = li.list_unit_cents != null && li.list_unit_cents > li.unit_cents ? " · was <s>" + esc(money(li.list_unit_cents)) + "</s>" : "";
    return '<div class="member-note" style="color:#137a3c">' + esc(li.member_label) + was + "</div>";
  }
  function savingsLine(items) {
    var saved = 0;
    (items || []).forEach(function (li) {
      if (li && li.member_label && li.list_unit_cents != null && li.list_unit_cents > li.unit_cents) saved += lineCents(li.qty, li.list_unit_cents - li.unit_cents);
    });
    if (saved <= 0) return "";
    return '<div class="save" style="color:#137a3c"><span>Member savings</span><span>\u2212' + esc(money(saved)) + "</span></div>";
  }
  function termNote(m) {
    var when = m.minimum_term_ends_at ? fmt(m.minimum_term_ends_at) : "";
    var n = Math.floor(Number(m.minimum_months) || 0);
    var term = n > 0 ? "a " + n + "-month minimum term" : "a minimum term";
    return "This membership has " + term + ". You can cancel online after " + (when || "that date") + ". Until then it renews each month.";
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
  function agreeText(p, interval) {
    var termMonths = Math.floor(Number(p.minimum_months) || 0);
    if (termMonths > 0 && interval === "month" && p.early_cancel_mode === "flat" && Math.floor(Number(p.early_cancel_flat_cents) || 0) > 0) {
      return "I agree to a " + termMonths + "-month minimum term. If I cancel during the term, my card is charged a " + money(p.early_cancel_flat_cents) + " early-cancellation fee. After the term, this membership renews month to month until I cancel.";
    }
    if (termMonths > 0 && interval === "month" && p.early_cancel_mode === "remaining") {
      return "I agree to a " + termMonths + "-month minimum term. If I cancel during the term, my card is charged the monthly price for each month left. After the term, this membership renews month to month until I cancel.";
    }
    if (termMonths > 0 && interval === "month") {
      return "I agree to a " + termMonths + "-month minimum term. After that, this membership renews month to month until I cancel.";
    }
    return "I agree that this membership renews automatically until I cancel.";
  }
  function joinHtml(p, interval) {
    var cents = interval === "year" ? p.yearly_price_cents : p.monthly_price_cents;
    if (cents == null) return "";
    var intro = introOf(p, interval);
    var charge = intro ? intro.intro : cents;
    var id = p.id + "-" + interval;
    var h = '<div class="plan-join" data-plan-join="' + esc(p.id) + '">';
    h += '<p style="margin:10px 0 0"><b>Automatic renewal</b><br>' + esc(renewalText(p.name, cents, interval, p.minimum_months, p.early_cancel_mode, p.early_cancel_flat_cents, intro)) + "</p>";
    h += '<label class="agree"><input type="checkbox" data-agree="' + esc(id) + '"> ' + esc(agreeText(p, interval)) + "</label>";
    h += '<button type="button" data-join="' + esc(p.id) + '" data-interval="' + interval + '" data-need="' + esc(id) + '" disabled>Join · ' + esc(money(charge)) + (interval === "year" ? "/yr" : "/mo") + "</button>";
    h += "</div>";
    return h;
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
      return name + " is " + introPrice + " every month for the first " + introMonths + " months, then renews automatically at " + money(cents) + " every month until you cancel. Your card is charged " + introPrice + " today and again each month during the intro period, then " + money(cents) + ". You can cancel online anytime from this page. If you cancel, you keep member pricing until the end of the period you already paid for, and you will not be charged again.";
    }
    if (introOn && interval === "year") {
      return name + " is " + introPrice + " for the first year, then renews automatically at " + money(cents) + " every year until you cancel. Your card is charged " + introPrice + " today and " + money(cents) + " at the start of each following year. You can cancel online anytime from this page. If you cancel, you keep member pricing until the end of the period you already paid for, and you will not be charged again.";
    }
    if (months > 0) {
      return name + " renews automatically at " + money(cents) + " every month. You agree to a minimum term of " + months + " months. Your card is charged today and again each month. " + leave + " After the term it continues month to month until you cancel. If you cancel after the term, you keep member pricing until the end of the period you already paid for, and you will not be charged again.";
    }
    return name + " renews automatically at " + money(cents) + " every " + every + " until you cancel. Your card is charged today and again at the start of each " + every + ". You can cancel online anytime from this page. If you cancel, you keep member pricing until the end of the period you already paid for, and you will not be charged again.";
  }
  function membershipHtml(d) {
    var m = d.membership;
    var plans = d.plans || [];
    if (!m && !plans.length) return "";
    var h = '<div class="card" id="member"><h2>Membership</h2>';
    if (q.get("membership")) h += '<div class="msg ok">You are signed up. This membership renews automatically until you cancel. You can cancel on this page.</div>';
    if (m) {
      var when = m.current_period_end ? fmt(m.current_period_end) : "";
      var cancelWhen = "";
      if (m.current_period_end) {
        var end = new Date(m.current_period_end);
        var endYear = new Intl.DateTimeFormat("en-US", { year: "numeric", timeZone: "America/Los_Angeles" }).format(end);
        var nowYear = new Intl.DateTimeFormat("en-US", { year: "numeric", timeZone: "America/Los_Angeles" }).format(new Date());
        var dateOpts = { month: "short", day: "numeric", timeZone: "America/Los_Angeles" };
        if (endYear !== nowYear) dateOpts.year = "numeric";
        cancelWhen = end.toLocaleDateString("en-US", dateOpts);
      }
      var scheduled = m.status !== "canceled" && m.cancel_at_period_end;
      var badge = m.status === "active" && !m.cancel_at_period_end ? "paid" : m.status === "past_due" || scheduled ? "late" : "";
      var cancelLabel = (m.status === "past_due" ? "Past due · " : "") + "Cancels " + esc(cancelWhen || "at period end");
      var label = scheduled ? cancelLabel : m.status === "active" ? "Active" : m.status === "past_due" ? "Payment failed" : m.status === "incomplete" ? "Signup not finished" : esc(m.status);
      h += '<div class="row"><div><b>' + esc(m.plan_name || "Membership") + '</b> <span class="badge ' + badge + '">' + label + '</span>';
      var introOpen = m.intro_ends_at && new Date(m.intro_ends_at).getTime() > Date.now() && m.intro_price_cents > 0;
      var shown = introOpen ? m.intro_price_cents : m.price_cents;
      h += '<div class="muted">' + esc(money(shown)) + " / " + (m.interval === "year" ? "year" : "month");
      if (introOpen) h += " intro, then " + esc(money(m.price_cents));
      if (when && m.status === "active" && !m.cancel_at_period_end) h += " · renews " + esc(when);
      if (when && m.cancel_at_period_end) h += " · member pricing until " + esc(when);
      h += "</div></div></div>";
      if (m.perks) h += "<ul class=\"perk\">" + String(m.perks).split(/\n/).filter(Boolean).map(function (line) { return "<li>" + esc(line) + "</li>"; }).join("") + "</ul>";
      if (m.status === "past_due" && !m.cancel_at_period_end) h += '<div class="msg err">The last renewal did not go through. Update your card to keep this membership.</div>';
      if (m.cancel_at_period_end) h += '<div class="msg info">Automatic renewal is off. You will not be charged again.</div>';
      h += '<div class="contact">';
      if (m.status === "active" || m.status === "past_due") h += '<button type="button" class="alt" data-card="1">Update card</button>';
      var termOpen = m.minimum_term_ends_at && new Date(m.minimum_term_ends_at).getTime() > Date.now();
      var feeCents = Math.floor(Number(m.early_cancel_fee_cents) || 0);
      var feeOpen = termOpen && feeCents > 0 && !m.early_cancel_blocked;
      if (termOpen && m.early_cancel_blocked) h += '<div class="msg info">' + esc(termNote(m)) + "</div>";
      if (feeOpen) h += '<div class="msg info">Canceling during the term charges ' + esc(money(feeCents)) + " to the card on file. The membership is canceled only after that charge succeeds.</div>";
      if ((m.status === "active" || m.status === "past_due" || m.status === "incomplete") && !m.cancel_at_period_end && (!termOpen || feeOpen)) h += '<button type="button" class="danger" data-cancel="1" data-fee="' + feeCents + '">Cancel membership</button>';
      h += "</div>";
      h += '<div class="muted" style="margin-top:8px">Canceling is online and does not require a phone call. You keep the plan until the end of the period you already paid for, and you will not be charged again.</div>';
    }
    if (d.can_join && plans.length && (!m || m.status === "incomplete" || m.status === "canceled")) {
      plans.forEach(function (p) {
        var start = p.monthly_price_cents != null ? "month" : "year";
        h += '<div class="terms" data-plan="' + esc(p.id) + '"><b>' + esc(p.name) + "</b>";
        if (p.description) h += '<div class="muted">' + esc(p.description) + "</div>";
        if (p.perks) h += "<ul class=\"perk\">" + String(p.perks).split(/\n/).filter(Boolean).map(function (line) { return "<li>" + esc(line) + "</li>"; }).join("") + "</ul>";
        h += planPickHtml(p, start);
        h += joinHtml(p, start);
        h += "</div>";
      });
    } else if (!m && plans.length && !d.can_join) {
      h += '<div class="msg info">Online signup is not available yet. Please contact ' + esc((d.business || {}).name || "the business") + ".</div>";
    }
    h += '<div id="mout"></div></div>';
    return h;
  }
  function checkupCount(n) {
    if (n === 0) return "No checkups yet";
    if (n === 1) return "1 checkup";
    return n + " checkups";
  }
  function doneLabel(iso) {
    if (!iso) return "Date not recorded";
    var raw = String(iso);
    var d = new Date(raw.length === 10 ? raw + "T12:00:00" : raw);
    if (isNaN(d.getTime())) return "Date not recorded";
    return "Done " + fmt(raw);
  }
  function careRows(d) {
    var rows = Array.isArray(d.checkups) ? d.checkups : (d.reports || []).map(function (r) {
      return { id: r.id, report_id: r.id, title: r.title || "Report Card", done_at: r.created_at, url: r.url || "" };
    });
    return rows.slice().sort(function (a, b) { return String(b.done_at || "").localeCompare(String(a.done_at || "")); });
  }
  function carePlanHtml(d) {
    var known = Array.isArray(d.checkups);
    var rows = careRows(d);
    if (!known && !rows.length) return "";
    if (known && !d.membership && !rows.length) return "";
    var name = (d.membership && d.membership.plan_name) || "Care Plan";
    var kicker = String(name).trim().toLowerCase() === "care plan" ? "" : '<span class="care-kicker">Care Plan</span>';
    var h = '<details class="card care" id="care-plan"><summary><span class="care-sum">' + kicker + '<span class="care-name">' + esc(name) + '</span><span class="muted">' + esc(checkupCount(rows.length)) + '</span></span><span class="chev" aria-hidden="true"></span></summary><div class="care-body">';
    if (!rows.length) {
      h += '<div class="care-empty muted">No checkups yet. When a visit is completed, the date and a PDF of the Report Card show here.</div>';
    }
    rows.forEach(function (c) {
      var href = "";
      if (c.url) href = c.url;
      else if (!demo && c.report_id) href = api + "/portal-report?t=" + encodeURIComponent(t) + "&id=" + encodeURIComponent(c.report_id);
      h += '<div class="row report"><div><b>' + esc(c.title || "Checkup") + '</b><div class="muted">' + esc(doneLabel(c.done_at)) + "</div></div>";
      if (c.report_id || c.url) {
        if (demo) h += '<div class="right"><button type="button" class="alt demo-pdf">Open PDF</button></div>';
        else h += '<div class="right"><a class="btn alt" href="' + esc(href) + '" target="_blank" rel="noopener noreferrer">Open PDF</a></div>';
      } else h += '<div class="right"><span class="muted">Report Card not ready</span></div>';
      h += "</div>";
    });
    return h + "</div></details>";
  }
  function render(d) {
    var b = d.business || {};
    if (window.applyContractorBrand) b = Object.assign({}, b, window.applyContractorBrand(b, { page: "Your account" }));
    var today = new Date().toISOString().slice(0, 10);
    var openInv = d.invoices.filter(function (i) { return i.status === "sent" && i.balance_cents > 0; });
    var totalDue = openInv.reduce(function (s, i) { return s + i.balance_cents; }, 0);
    var waiting = d.quotes.filter(function (x) { return x.status === "sent"; }).length;
    var first = String(d.customer || "").trim().split(/\s+/)[0] || "there";
    var h = '<div class="due"><div class="hello">Hi <b>' + esc(first) + "</b></div>" +
      (totalDue > 0 ? '<div class="big">' + esc(money(totalDue)) + '</div><div class="muted">due across ' + esc(openInv.length) + (openInv.length === 1 ? " invoice" : " invoices") + "</div>" : d.invoices.length ? '<div class="big">All paid up</div><div class="muted">You have nothing due right now.</div>' : waiting ? '<div class="big">Your quote</div>' : '<div class="big">Welcome</div><div class="muted">Nothing here yet.</div>') +
      (waiting ? '<div class="muted" style="margin-top:8px">' + waiting + (waiting === 1 ? " quote is" : " quotes are") + " waiting for your answer.</div>" : "") +
      '<div class="contact">' + (b.phone ? '<a class="btn alt" href="tel:' + esc(b.phone) + '">Call</a>' : "") + (b.email ? '<a class="btn alt" href="mailto:' + esc(b.email) + '">Email</a>' : "") + "</div></div>";
    h += membershipHtml(d);
    h += carePlanHtml(d);
    if (q.get("paid") && !q.get("membership")) h += '<div class="msg ok">Thank you. Your payment is being processed and will show here shortly.</div>';
    h += '<div id="out"></div>';
    if (d.invoices.length) h += '<div class="card"><h2>Invoices</h2>';
    d.invoices.forEach(function (i) {
      var open = i.status === "sent" && i.balance_cents > 0;
      var late = open && i.due_at && String(i.due_at).slice(0, 10) < today;
      var badge = i.status === "paid" ? '<span class="badge paid">Paid</span>' : i.status === "void" ? '<span class="badge">Void</span>' : late ? '<span class="badge late">Overdue since ' + esc(fmt(i.due_at)) + "</span>" : '<span class="badge sent">Due ' + esc(fmt(i.due_at)) + "</span>";
      var pays = (i.payments || []).map(function (p) { return esc(money(p.amount_cents)) + " paid " + esc(fmt(p.date)) + (p.method && p.method !== "card" ? " (" + esc(p.method) + ")" : ""); }).join(" · ");
      h += '<div class="row"><div><b>Invoice #' + esc(i.number) + "</b> " + badge + '<div class="muted">Issued ' + esc(fmt(i.issued_at)) + "</div>" +
        (pays ? '<div class="pays">' + pays + "</div>" : "") + "</div>" +
        '<div class="right"><b>' + esc(money(open ? i.balance_cents : i.total_cents)) + "</b>" +
        (open && i.paid_cents > 0 ? '<div class="muted">of ' + esc(money(i.total_cents)) + "</div>" : "") +
        (open && d.can_pay ? '<div><button data-pay="' + esc(i.id) + '" style="margin-top:8px">Pay now</button></div>' : "") + "</div></div>" +
        (i.items && i.items.length ? '<div class="items">' + i.items.map(function (li) { return "<div><span>" + esc(li.description || "Item") + itemNote(li) + ' <span class="muted">' + (li.qty !== 1 ? esc(li.qty) + " x " + esc(money(li.unit_cents)) : "") + "</span></span><span>" + esc(money(lineCents(li.qty, li.unit_cents))) + "</span></div>"; }).join("") + savingsLine(i.items) + "</div>" : "");
    });
    if (openInv.length && !d.can_pay) h += '<div class="msg info">To pay these, please contact ' + esc(b.name || "the business") + ".</div>";
    if (d.invoices.length) h += "</div>";
    if (d.quotes.length) h += '<div class="card"><h2>Quotes</h2>';
    d.quotes.forEach(function (x) {
      var link = demo ? "#" : quoteBase + "?t=" + encodeURIComponent(x.token || "");
      h += '<div class="row"><div><b>' + esc(x.title || "Quote #" + x.number) + '</b> <span class="badge ' + (x.status === "approved" || x.status === "sent" || x.status === "paid" ? x.status : "") + '">' + esc(x.status === "approved" ? "Accepted" : x.status === "sent" ? "Awaiting your answer" : x.status) + '</span><div class="muted">Quote #' + esc(x.number) + (x.offers_plans ? " · Plan options" : "") + "</div></div>" +
        '<div class="right"><b>' + esc(money(x.total_cents)) + '</b><div><a class="btn alt' + (demo ? ' dq' : '') + '" style="margin-top:8px" href="' + esc(link) + '">' + (x.status === "sent" ? "Review" : "View") + "</a></div></div></div>";
    });
    if (d.quotes.length) h += "</div>";
    app.innerHTML = h;
    Array.prototype.forEach.call(document.querySelectorAll(".demo-pdf"), function (btn) {
      btn.onclick = function () {
        var out = document.getElementById("out");
        if (out) out.innerHTML = '<div class="msg info">Preview only: on a live account this opens the Report Card PDF.</div>';
      };
    });
    Array.prototype.forEach.call(document.querySelectorAll(".dq"), function (a) {
      a.onclick = function (e) { e.preventDefault(); document.getElementById("out").innerHTML = '<div class="msg info">Preview only: on a live account this opens the quote so the customer can accept it.</div>'; };
    });
    Array.prototype.forEach.call(document.querySelectorAll("[data-pay]"), function (btn) {
      btn.onclick = function () {
        if (demo) { document.getElementById("out").innerHTML = '<div class="msg info">Preview only: on a live account this opens a secure card payment page.</div>'; return; }
        btn.disabled = true; btn.textContent = "One moment...";
        fetch(api + "/portal-pay", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ t: t, invoice_id: btn.getAttribute("data-pay"), return_to: here }) })
          .then(function (r) { return r.json().then(function (j) { if (!r.ok || !j.url) throw new Error(j.error || "Could not start payment"); location.href = j.url; }); })
          .catch(function (e) { btn.disabled = false; btn.textContent = "Pay now"; document.getElementById("out").innerHTML = '<div class="msg err">' + esc(e.message) + "</div>"; });
      };
    });
    function mout(cls, message) { var o = document.getElementById("mout"); if (o) o.innerHTML = '<div class="msg ' + cls + '">' + esc(message) + "</div>"; }
    function bindJoin() {
      Array.prototype.forEach.call(document.querySelectorAll("[data-agree]"), function (box) {
        box.onchange = function () {
          var id = box.getAttribute("data-agree");
          Array.prototype.forEach.call(document.querySelectorAll('[data-need="' + id + '"]'), function (btn) { btn.disabled = !box.checked; });
        };
      });
      Array.prototype.forEach.call(document.querySelectorAll("[data-join]"), function (btn) {
      btn.onclick = function () {
        if (demo) { mout("info", "Preview only: on a live account this opens a secure page to add a card. The membership renews until the customer cancels."); return; }
        var need = document.querySelector('[data-agree="' + btn.getAttribute("data-need") + '"]');
        if (!need || !need.checked) { mout("err", "Agree to the automatic renewal terms to continue."); return; }
        btn.disabled = true;
        fetch(api + "/membership-checkout", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ t: t, plan_id: btn.getAttribute("data-join"), interval: btn.getAttribute("data-interval"), terms_accepted: true, return_to: here }) })
          .then(function (r) { return r.json().then(function (j) { if (!r.ok || !j.url) throw new Error(j.error || "Could not start signup"); location.href = j.url; }); })
          .catch(function (e) { btn.disabled = false; mout("err", e.message); });
      };
    });
    }
    Array.prototype.forEach.call(document.querySelectorAll("[data-interval-pick]"), function (chip) {
      chip.onclick = function () {
        var planId = chip.getAttribute("data-interval-pick");
        var interval = chip.getAttribute("data-interval");
        var card = chip.closest("[data-plan]");
        if (!card) return;
        Array.prototype.forEach.call(card.querySelectorAll("[data-interval-pick]"), function (x) { x.classList.toggle("on", x === chip); });
        var join = card.querySelector("[data-plan-join]");
        var plan = null;
        (d.plans || []).forEach(function (p) { if (p.id === planId) plan = p; });
        if (join && plan) join.outerHTML = joinHtml(plan, interval);
        bindJoin();
      };
    });
    bindJoin();
    var cardBtn = document.querySelector("[data-card]");
    if (cardBtn) cardBtn.onclick = function () {
      if (demo) { mout("info", "Preview only: on a live account this opens a secure page to update the card."); return; }
      cardBtn.disabled = true;
      fetch(api + "/membership-portal", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ t: t, action: "card", return_to: here }) })
        .then(function (r) { return r.json().then(function (j) { if (!r.ok || !j.url) throw new Error(j.error || "Could not open card update"); location.href = j.url; }); })
        .catch(function (e) { cardBtn.disabled = false; mout("err", e.message); });
    };
    var cancelBtn = document.querySelector("[data-cancel]");
    if (cancelBtn) cancelBtn.onclick = function () {
      if (demo) { mout("info", "Preview only: on a live account this cancels automatic renewal. The membership stays until the paid period ends."); return; }
      var box = document.getElementById("mout");
      if (!box) return;
      var member = d.membership || {};
      var feeDue = Math.floor(Number(cancelBtn.getAttribute("data-fee")) || 0);
      var ending = member.status === "incomplete"
        ? "This stops the signup. You will not be charged."
        : feeDue > 0
          ? "Canceling now charges " + money(feeDue) + " to the card on file. You keep member pricing until the end of the period you already paid for. The membership is canceled only after that charge succeeds. If the card is declined, use Update card and try again."
          : "You keep member pricing until the end of the period you already paid for. You will not be charged again. This does not require a phone call.";
      box.innerHTML = '<div class="terms"><b>Cancel automatic renewal?</b><p>' + esc(ending) + '</p><button type="button" id="cancel-yes" class="danger">Confirm cancel</button></div>';
      document.getElementById("cancel-yes").onclick = function () {
        this.disabled = true;
        var payload = { t: t, action: "cancel", return_to: here };
        if (feeDue > 0) payload.confirm_fee_cents = feeDue;
        fetch(api + "/membership-portal", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) })
          .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || "Could not cancel"); location.href = here + (here.indexOf("?") >= 0 ? "&" : "?") + "canceled=1"; }); })
          .catch(function (e) { mout("err", e.message); });
      };
    };
  }
  if (demo) {
    if (/^#[0-9a-f]{6}$/i.test(q.get("accent") || "")) SAMPLE.business.accent = q.get("accent");
    if (window.previewWordmark) SAMPLE.business.logo = window.previewWordmark(SAMPLE.business.name, SAMPLE.business.accent || "#0F2742");
    if (q.get("care") === "0") {
      SAMPLE.membership = { plan_name: "Care Plan", status: "active", interval: "year", price_cents: 15900, current_period_end: day(300), cancel_at_period_end: false, perks: "Priority scheduling\nAnnual inspection" };
      SAMPLE.can_join = false;
      SAMPLE.checkups = [];
    }
    return render(SAMPLE);
  }
  fetch(api + "/portal-view?t=" + encodeURIComponent(t))
    .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || (r.status === 404 ? "The customer portal is not switched on for this business yet (the portal-view function is not deployed)." : r.status === 401 ? "The customer portal needs to be redeployed with --no-verify-jwt." : (j.message || j.msg || "Could not load (error " + r.status + ")"))); return j; }); })
    .then(render).catch(function (e) { fail(e.message); });
})();
