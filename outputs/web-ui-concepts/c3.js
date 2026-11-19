// Concept 03 · Adaptive Split — the web edition of the phone app's chosen design (D173).
(function () {
  const D = window.D, I = window.I;
  const STATUS = { "Active": "ok", "On leave": "info", "Absent": "bad", "Onboarding": "warn" };
  const slug = (s) => s.toLowerCase().replace(/\s+/g, "-");
  const KIND = { leave: ["Leave", "info"], overtime: ["Overtime", "warn"], correction: ["Correction", "neutral"], payroll: ["Payroll", "accent"] };
  const pill = (t, c) => `<span class="pill ${c}">${t}</span>`;
  const av = (ini, cls = "") => `<span class="av ${cls}" aria-hidden="true">${ini}</span>`;
  const sla = (a) => `<span class="sla ${a.slaPct >= 100 ? "bad" : a.slaPct >= 60 ? "warn" : "ok"}"><span class="sla-bar"><i class="w${Math.min(100, Math.round(a.slaPct / 10) * 10)}"></i></span><span>${a.sla}</span></span>`;
  const peso = (s) => `<span class="num">₱${s}</span>`;

  // An area chart drawn with classes (theme colours come from CSS, no style attributes).
  function area(vals, labels, h = 180) {
    const w = 600, pad = 12, mn = Math.min(...vals) - 8, mx = Math.max(...vals) + 4;
    const pts = vals.map((v, i) => [pad + (i * (w - pad * 2)) / (vals.length - 1), h - 8 - ((v - mn) / (mx - mn)) * (h - 28)]);
    const d = pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join("");
    const grid = [0.25, 0.5, 0.75].map((f) => `<line class="ch-grid" x1="0" x2="${w}" y1="${(h * f).toFixed(0)}" y2="${(h * f).toFixed(0)}"/>`).join("");
    return `<div class="ch-area"><svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="Net pay by period, ${labels[0]} to ${labels[labels.length - 1]}, rising from ₱${vals[0]}k to ₱${vals[vals.length - 1]}k">
      <defs><linearGradient id="c3g" x1="0" x2="0" y1="0" y2="1"><stop offset="0" class="ch-stop1"/><stop offset="1" class="ch-stop2"/></linearGradient></defs>
      ${grid}<path class="ch-fill" d="${d}L${pts[pts.length - 1][0]},${h}L${pts[0][0]},${h}Z"/><path class="ch-line" d="${d}" vector-effect="non-scaling-stroke"/>
      ${pts.map((p, i) => `<circle class="ch-dot${i === pts.length - 1 ? " last" : ""}" cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="${i === pts.length - 1 ? 4.5 : 3}"/>`).join("")}
    </svg><div class="ch-x">${labels.map((l) => `<span>${l}</span>`).join("")}</div></div>`;
  }
  // Stacked attendance bars (present / late / leave / absent per day)
  function stack(days) {
    const tot = 14;
    return `<div class="stack" role="img" aria-label="Attendance this week">${days.map((d) => `<div class="stack-col"><div class="stack-bar">
      ${[["p", d.p], ["l", d.l], ["v", d.v], ["a", d.a]].map(([k, v]) => `<i class="s-${k} h${Math.round((v / tot) * 20) * 5}"></i>`).join("")}</div><span>${d.d}</span></div>`).join("")}
      ${["Thu", "Fri"].map((d) => `<div class="stack-col future"><div class="stack-bar"></div><span>${d}</span></div>`).join("")}</div>`;
  }

  // ---------------------------------------------------------------- shell
  function shell(inner, screen) {
    const groups = [...new Set(D.nav.map((n) => n.group))];
    const item = (n) => `<a href="#" class="nv${n.id === screen ? " on" : ""}" data-go="${D.nav.some((x) => x.id === n.id && ["overview", "people", "approvals", "payroll"].includes(n.id)) ? n.id : "states"}" ${n.id === screen ? 'aria-current="page"' : ""} title="${n.label}">
        ${I(n.icon, 19)}<span class="nv-l">${n.label}</span>${n.count ? `<span class="nv-c">${n.count}</span>` : ""}</a>`;
    const tabs = ["overview", "people", "approvals", "payroll"].map((id) => D.nav.find((n) => n.id === id));
    const title = { overview: "Overview", people: "People", approvals: "Approvals", payroll: "Payroll", states: "Interface states" }[screen];
    return `
    <a class="skip" href="#c3main">Skip to content</a>
    <aside class="side" aria-label="Main navigation">
      <div class="side-top">
        <span class="logo" aria-hidden="true"><svg viewBox="0 0 32 32" width="22" height="22"><path d="M8 25V7M24 25V7" stroke="#fff" stroke-width="3.2" stroke-linecap="round"/><path d="M10 18l6-5 6 5" stroke="#2BC4A9" stroke-width="3.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/><circle cx="16" cy="6.5" r="2.2" fill="#8B8DF8"/></svg></span>
        <button type="button" class="tenant" data-toast="One company on this account">
          <span class="tenant-n">Acme Demo Corporation</span><span class="tenant-s">acme-demo · Head office</span></button>
      </div>
      <nav class="side-nav">${groups.map((g) => `<div class="nv-g"><p class="nv-h">${g}</p>${D.nav.filter((n) => n.group === g).map(item).join("")}</div>`).join("")}</nav>
      <div class="side-foot">
        <button type="button" class="me" data-toast="Profile and sign-out live here">${av(D.me.initials, "av-side")}<span class="me-t"><strong>${D.me.name}</strong><span>${D.me.title}</span></span></button>
        <button type="button" class="collapse" data-collapse aria-label="Collapse or expand the side menu">${I("sidebar", 18)}<span class="nv-l">Collapse</span></button>
      </div>
    </aside>
    <div class="main">
      <header class="top">
        <div class="crumbs"><span class="crumb-t">Acme Demo</span><span class="crumb-s" aria-hidden="true">/</span><strong>${title}</strong></div>
        <span class="badge-rules" title="Statutory rules are not yet verified by a payroll specialist">${I("alert", 14, 2.2)}<span>Rules unverified</span></span>
        <button type="button" class="search" data-open="palette">${I("search", 17)}<span class="search-t">Search people, runs, requests…</span><kbd>Ctrl K</kbd></button>
        <button type="button" class="ib" data-open="notif" aria-label="Notifications, 3 new">${I("bell", 19)}<span class="dotc" aria-hidden="true"></span></button>
        <button type="button" class="ib" data-mode-toggle aria-label="Switch light or dark theme">${I("moon", 19)}</button>
        <span class="top-av">${av(D.me.initials)}</span>
      </header>
      <main id="c3main" class="content" tabindex="-1">${inner}</main>
      <nav class="tabs" aria-label="Main">
        ${tabs.map((n) => `<a href="#" data-go="${n.id}" class="${n.id === screen ? "on" : ""}" ${n.id === screen ? 'aria-current="page"' : ""}>${I(n.icon, 21)}<span>${n.label}</span>${n.count ? `<i class="tab-c">${n.count}</i>` : ""}</a>`).join("")}
        <a href="#" data-open="palette">${I("menu", 21)}<span>More</span></a>
      </nav>
    </div>
    ${palette()}${notif()}${dialogs()}`;
  }

  function palette() {
    const go = D.nav.map((n) => `<li><button type="button" data-go="${["overview", "people", "approvals", "payroll"].includes(n.id) ? n.id : "states"}">${I(n.icon, 17)}<span>${n.label}</span><kbd>G ${n.label[0]}</kbd></button></li>`).join("");
    return `<div class="scrim" data-sheet="palette"><div class="palette" role="dialog" aria-modal="true" aria-label="Search and commands">
      <div class="pal-in">${I("search", 18)}<label class="sr-only" for="c3pal">Search</label><input id="c3pal" placeholder="Type a name, a run, or a command" autocomplete="off"><kbd>Esc</kbd></div>
      <div class="pal-body">
        <p class="pal-h">Suggested</p><ul>
          <li><button type="button" data-go="approvals">${I("inbox", 17)}<span>Review 3 approvals due today</span><kbd>A</kbd></button></li>
          <li><button type="button" data-go="payroll">${I("wallet", 17)}<span>Open pay run SM-2026-11B</span><kbd>R</kbd></button></li>
          <li><button type="button" data-toast="Clocked out at server time">${I("clock", 17)}<span>Clock out</span><kbd>T</kbd></button></li></ul>
        <p class="pal-h">Go to</p><ul>${go}</ul>
        <p class="pal-h">People</p><ul>${D.people.slice(0, 3).map((p) => `<li><button type="button" data-go="people">${av(p.ini, "av-xs")}<span>${p.n}</span><span class="pal-m">${p.pos}</span></button></li>`).join("")}</ul>
      </div></div></div>`;
  }
  function notif() {
    const rows = [["inbox", "Mark Villanueva's punch correction was escalated", "8 min ago"], ["wallet", "Ramon Cruz computed SM-2026-11B", "27 min ago"], ["shield", "Audit chain verified · unbroken", "02:00"]];
    return `<div class="pop-scrim" data-sheet="notif"><div class="pop" role="dialog" aria-label="Notifications"><div class="pop-h"><strong>Notifications</strong><button type="button" class="link" data-close>Mark all read</button></div>
      <ul>${rows.map(([i, t, w]) => `<li><span class="pop-i">${I(i, 16)}</span><span><span class="pop-t">${t}</span><span class="pop-w">${w}</span></span></li>`).join("")}</ul></div></div>`;
  }
  function dialogs() {
    return `
    <div class="scrim" data-sheet="decline"><div class="dlg" role="dialog" aria-modal="true" aria-labelledby="c3dt">
      <h2 id="c3dt">Decline this request?</h2><p class="muted">The requester sees your reason. It is kept in the audit log.</p>
      <label class="fl" for="c3reason">Reason <span class="req">required</span></label>
      <textarea id="c3reason" rows="3">Coverage needed on those dates; please choose another week.</textarea>
      <div class="dlg-a"><button type="button" class="btn" data-close>Cancel</button><button type="button" class="btn danger" data-confirm="decline" data-toast="Declined · a reason was recorded">Decline request</button></div></div></div>
    <div class="scrim" data-sheet="lock"><div class="dlg" role="dialog" aria-modal="true" aria-labelledby="c3lt">
      <span class="dlg-ic warn">${I("lock", 22)}</span>
      <h2 id="c3lt">Lock SM-2026-11B?</h2>
      <p>A locked run <strong>cannot be changed</strong>. Corrections go into a later run as adjustments. Payslips and bank files are produced from the locked figures.</p>
      <ul class="checks"><li class="ok">${I("check", 15, 2.4)} Approved by a second person</li><li class="ok">${I("check", 15, 2.4)} No computation errors</li><li class="bad">${I("alert", 15, 2.2)} Rules unverified — not for production pay</li></ul>
      <div class="dlg-a"><button type="button" class="btn" data-close>Cancel</button><button type="button" class="btn primary" data-confirm="lock" data-toast="Demo only · a run cannot be locked while the rules are unverified">Lock run</button></div></div></div>
    <div class="scrim right" data-sheet="person"><div class="slide" role="dialog" aria-modal="true" aria-labelledby="c3pn"><div class="slide-body" id="c3person"></div></div></div>`;
  }

  // ---------------------------------------------------------------- overview
  function overview() {
    const k = D.kpi, r = D.run;
    const kpi = (lbl, val, sub, extra, cls = "") => `<section class="card kpi ${cls}"><p class="kpi-l">${lbl}</p><p class="kpi-v">${val}</p><p class="kpi-s">${sub}</p>${extra || ""}</section>`;
    return `
    <div class="ph"><div><p class="eyebrow">${D.today}</p><h1>Good morning, ${D.me.first}</h1><p class="muted">6 requests are waiting and pay run SM-2026-11B is ready for review.</p></div>
      <div class="ph-a"><button type="button" class="btn" data-toast="Report queued · you'll get a notification">${I("download", 17)}Export</button><button type="button" class="btn primary" data-go="approvals">${I("inbox", 17)}Review approvals</button></div></div>
    <div class="kpis">
      ${kpi("Headcount", k.headcount, `Seats ${k.seats}`, `<div class="spark">${CH.bars(D.headcount12, 120, 34, "currentColor", null, 3, 2)}</div>`)}
      ${kpi("Present today", `${k.present}<span class="of">/${k.headcount}</span>`, `${k.onLeave} on leave · ${k.absent} absent`, `<div class="ring">${CH.ring((k.present / k.headcount) * 100, 46, 6, "currentColor", "transparent")}</div>`, "has-ring")}
      ${kpi("Pending approvals", k.pending, `<span class="t-warn">1 escalated</span> · 2 due today`, `<button type="button" class="kpi-go" data-go="approvals" aria-label="Open approvals">${I("chev", 18)}</button>`)}
      ${kpi("Net pay · SM-2026-11B", `₱384.1k`, `<span class="t-ok">▲ ${r.delta}</span> vs previous run`, `<button type="button" class="kpi-go" data-go="payroll" aria-label="Open the pay run">${I("chev", 18)}</button>`)}
    </div>
    <div class="ov-grid">
      <div class="col">
        <section class="card"><div class="card-h"><div><h2>Net pay by period</h2><p class="muted sm">Semi-monthly · Head office · thousands of pesos</p></div>
          <div class="seg" role="group" aria-label="Range"><button type="button" data-seg class="on">6 periods</button><button type="button" data-seg>12</button><button type="button" data-seg>YTD</button></div></div>
          ${area(D.netTrend.map((x) => x.v), D.netTrend.map((x) => x.p))}</section>
        <section class="card" data-scope><div class="card-h"><div><h2>Waiting for you</h2><p class="muted sm">Oldest first · approve in place or open the inbox</p></div><a href="#" class="link" data-go="approvals">Open inbox ${I("chev", 15)}</a></div>
          <ul class="ap-mini">${D.approvals.slice(0, 4).map((a) => `<li data-row data-kind="${a.kind}">
            ${av(a.ini)}<div class="ap-m"><p><strong>${a.who}</strong> ${pill(KIND[a.kind][0], KIND[a.kind][1])}</p><p class="muted sm">${a.what} · ${a.when}</p></div>${sla(a)}
            <div class="ap-a"><button type="button" class="btn sm" data-act="decline">Decline</button><button type="button" class="btn sm primary" data-act="approve">Approve</button></div>
            <span class="ap-done" aria-hidden="true"></span></li>`).join("")}</ul></section>
        <section class="card"><div class="card-h"><h2>Activity</h2><span class="muted sm">Audit log · today</span></div>
          <ol class="feed">${D.audit.map((a) => `<li class="f-${a.kind}"><span class="f-t num">${a.t}</span><span class="f-d"></span><span><strong>${a.who}</strong> ${a.act.charAt(0).toLowerCase() + a.act.slice(1)} <span class="muted">· ${a.obj}</span></span></li>`).join("")}</ol></section>
      </div>
      <div class="col">
        <section class="card clock"><div class="clock-h"><span class="live">${I("clock", 16)} Clocked in</span><span class="muted sm">${D.clock.location}</span></div>
          <p class="clock-v num">4h 12m</p><p class="muted sm">Since ${D.clock.since} · shift ${D.clock.shift}</p>
          <div class="clock-track" aria-hidden="true"><i></i></div>
          <div class="clock-a"><button type="button" class="btn" data-toast="Break started">Start break</button><button type="button" class="btn primary" data-toast="Clocked out at server time">Clock out</button></div></section>
        <section class="card"><div class="card-h"><h2>Attendance this week</h2><span class="muted sm">14 people</span></div>${stack(D.attendanceWeek)}
          <ul class="legend"><li><i class="s-p"></i>Present</li><li><i class="s-l"></i>Late</li><li><i class="s-v"></i>Leave</li><li><i class="s-a"></i>Absent</li></ul>
          <h3 class="sub">Exceptions</h3><ul class="exc">${D.exceptions.map((e) => `<li><span class="exc-d"></span><span><strong>${e.who}</strong><span class="muted"> · ${e.what}</span></span><span class="muted sm">${e.day}</span></li>`).join("")}</ul></section>
        <section class="card run-mini"><div class="card-h"><h2>Next pay run</h2>${pill("Computed", "info")}</div>
          <p class="num big">₱${r.net}</p><p class="muted sm">${r.code} · pays ${r.pay} · ${r.people} people</p>
          <ol class="mini-steps" aria-label="Run stage">${r.stages.map((s, i) => `<li class="${i < 1 ? "done" : i === 1 ? "cur" : ""}" title="${s}"></li>`).join("")}</ol>
          <button type="button" class="btn block" data-go="payroll">Review the run</button></section>

      </div>
    </div>`;
  }

  // ---------------------------------------------------------------- people
  function people() {
    const statuses = ["Active", "On leave", "Absent", "Onboarding"];
    const row = (p) => `<tr data-row data-kind="${slug(p.status)}">
      <td class="ck"><input type="checkbox" data-check aria-label="Select ${p.n}"></td>
      <td><button type="button" class="person" data-pick="${p.id}" data-open="person">${av(p.ini)}<span><strong>${p.n}</strong><span class="muted sm num">${p.id}</span></span></button></td>
      <td>${p.pos}</td><td>${p.dept}</td><td>${p.type}</td><td>${pill(p.status, STATUS[p.status])}</td><td class="num" data-v="${p.hired}">${fmtDate(p.hired)}</td><td>${p.loc}</td>
      <td class="ra"><details class="rmenu"><summary aria-label="Actions for ${p.n}">${I("more", 18)}</summary><div class="rmenu-l">
        <button type="button" data-pick="${p.id}" data-open="person">View profile</button><button type="button" data-toast="Edit form opens here">Edit details</button><button type="button" data-toast="Reveal logged with your reason">Reveal TIN…</button><button type="button" class="dangertxt" data-toast="Separation flow opens here">Start separation</button></div></details></td></tr>`;
    return `
    <div class="ph"><div><h1>People</h1><p class="muted">${D.people.length} employees · 4 departments · 3 locations</p></div>
      <div class="ph-a"><button type="button" class="btn" data-toast="Import template downloaded">${I("upload", 17)}Import</button><button type="button" class="btn primary" data-toast="New employee form opens here">${I("plus", 17)}Add employee</button></div></div>
    <section class="card flush" data-scope>
      <div class="tb">
        <div class="tb-s">${I("search", 17)}<label class="sr-only" for="c3ps">Search people</label><input id="c3ps" data-search placeholder="Search name, ID, position…"></div>
        <div class="chips" data-filters role="group" aria-label="Status"><button type="button" class="chip on" data-filter="all" aria-pressed="true">All <span>${D.people.length}</span></button>
          ${statuses.map((s) => `<button type="button" class="chip" data-filter="${slug(s)}" aria-pressed="false">${s} <span>${D.people.filter((p) => p.status === s).length}</span></button>`).join("")}</div>
        <button type="button" class="btn ghost" data-toast="Department, type and location filters">${I("filter", 16)}More filters</button>
      </div>
      <div class="bulk" data-bulk><span><strong data-selcount>0</strong> selected</span><button type="button" class="btn sm" data-toast="Export started">${I("download", 15)}Export</button><button type="button" class="btn sm" data-toast="Message drafted">Send announcement</button><button type="button" class="btn sm" data-toast="Assign schedule">Assign schedule</button></div>
      <div class="tw"><table class="tbl">
        <thead><tr><th class="ck"><input type="checkbox" data-check-all aria-label="Select all"></th>
          ${["Employee", "Position", "Department", "Type", "Status", "Hired", "Location"].map((h) => `<th scope="col"><button type="button" class="th" data-sort>${h}${I("sort", 13)}</button></th>`).join("")}<th><span class="sr-only">Actions</span></th></tr></thead>
        <tbody>${D.people.map(row).join("")}</tbody></table></div>
      <div class="pg"><span class="muted sm">Showing 1–14 of 14</span><div class="pg-b"><button type="button" class="btn sm" disabled>Previous</button><span class="pg-n" aria-current="page">1</span><button type="button" class="btn sm" disabled>Next</button></div></div>
    </section>`;
  }
  const fmtDate = (s) => { const [y, m, d] = s.split("-"); return `${+d} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][+m - 1]} ${y}`; };
  function personPane(p) {
    return `<div class="slide-h">${av(p.ini, "av-lg")}<div><h2 id="c3pn">${p.n}</h2><p class="muted">${p.pos} · ${p.dept}</p>${pill(p.status, STATUS[p.status])}</div><button type="button" class="ib" data-close aria-label="Close">${I("x", 20)}</button></div>
      <div class="seg wide" role="tablist" aria-label="Profile sections"><button type="button" data-seg class="on">Job</button><button type="button" data-seg>Time</button><button type="button" data-seg>Pay</button><button type="button" data-seg>Documents</button></div>
      <dl class="dl">${[["Employee ID", p.id], ["Employment type", p.type], ["Date hired", fmtDate(p.hired)], ["Location", p.loc], ["Reports to", p.mgr], ["Work email", `${p.n.split(" ")[0].toLowerCase()}@acme-demo.test`]].map(([a, b]) => `<div><dt>${a}</dt><dd>${b}</dd></div>`).join("")}
        <div><dt>TIN</dt><dd><span class="masked num">•••-•••-•••-000</span> <button type="button" class="link" data-toast="Reveal needs a reason; it is logged">Reveal</button></dd></div></dl>
      <div class="note">${I("shield", 16)}<span>Government IDs and bank details are encrypted. Every reveal is written to the audit log with your reason.</span></div>
      <div class="slide-a"><button type="button" class="btn" data-toast="Edit form opens here">Edit</button><button type="button" class="btn primary" data-toast="Certificate of employment drafted">Issue COE</button></div>`;
  }

  // ---------------------------------------------------------------- approvals
  function approvals() {
    const a0 = D.approvals[0];
    return `
    <div class="ph"><div><h1>Approvals</h1><p class="muted">6 waiting · 1 escalated · 3 due within 24 hours</p></div>
      <div class="ph-a"><button type="button" class="btn" data-toast="Delegation set until Friday">Delegate…</button></div></div>
    <div class="split" data-scope>
      <section class="card flush list-pane" aria-label="Requests">
        <div class="lp-h"><div class="chips" data-filters role="group" aria-label="Kind"><button type="button" class="chip on" data-filter="all" aria-pressed="true">All <span>6</span></button>
          ${Object.entries(KIND).map(([k, v]) => `<button type="button" class="chip" data-filter="${k}" aria-pressed="false">${v[0]} <span>${D.approvals.filter((a) => a.kind === k).length}</span></button>`).join("")}</div></div>
        <ul class="ap-list" role="listbox" aria-label="Requests">${D.approvals.map((a, i) => `<li data-kind="${a.kind}"><button type="button" class="ap-it${i === 0 ? " on" : ""}" data-pick="${a.id}" role="option" aria-selected="${i === 0}">
          ${av(a.ini)}<span class="ap-b"><span class="ap-top"><strong>${a.who}</strong><span class="muted sm">${a.when}</span></span><span class="muted sm">${a.what}</span><span class="ap-tags">${pill(KIND[a.kind][0], KIND[a.kind][1])}${sla(a)}</span></span></button></li>`).join("")}</ul>
      </section>
      <section class="card detail" id="c3detail" data-row aria-live="polite">${detail(a0)}</section>
    </div>`;
  }
  function detail(a) {
    const facts = a.kind === "leave" ? [["Type", a.what.split(" ·")[0]], ["Dates", a.when], ["Balance after", a.what.includes("Sick") ? "5.0 of 15 days" : "5.5 of 15 days"], ["Team away", "Grace Villanueva (17–21 Nov)"]]
      : a.kind === "overtime" ? [["Hours", a.what.split("· ")[1]], ["When", a.when], ["Pre-approved", "No"], ["Pay effect", "Computed in the next run"]]
      : a.kind === "correction" ? [["Field", "Time-in"], ["Proposed", a.when], ["Recorded", "No punch"], ["Source", "Self-service request"]]
      : [["Run", "SM-2026-11B"], ["Period", a.when], ["Net", "₱384,131.60"], ["People", "14"]];
    const sod = a.kind === "payroll";
    return `<div class="dt-h">${av(a.ini, "av-lg")}<div><h2>${a.who}</h2><p class="muted">${a.what}</p></div>${pill(KIND[a.kind][0], KIND[a.kind][1])}</div>
      <div class="dt-sla ${a.slaPct >= 100 ? "bad" : a.slaPct >= 60 ? "warn" : ""}">${I(a.slaPct >= 100 ? "alert" : "clock", 16)}<span>${a.slaPct >= 100 ? "Escalated to HR after 48 hours without a decision" : `Decision due · ${a.sla}`}</span><span class="sla-bar"><i class="w${Math.min(100, Math.round(a.slaPct / 10) * 10)}"></i></span></div>
      <dl class="dl two">${facts.map(([x, y]) => `<div><dt>${x}</dt><dd>${y}</dd></div>`).join("")}</dl>
      <div class="quote"><p class="muted sm">Note from ${a.who.split(" ")[0]}</p><p>“${a.note}”</p></div>
      ${sod ? `<div class="banner info">${I("shield", 17)}<span>You prepared this run, so another approver must approve it.</span></div>` : ""}
      <h3 class="sub">History</h3>
      <ol class="hist"><li><span class="hd"></span><span><strong>Submitted</strong> by ${a.who} <span class="muted">· ${a.when.split(",")[0]}</span></span></li><li><span class="hd"></span><span><strong>Routed</strong> to ${D.me.name} (direct manager)</span></li>${a.slaPct >= 100 ? `<li class="bad"><span class="hd"></span><span><strong>Escalated</strong> to HR · no decision in 48 h</span></li>` : ""}</ol>
      <div class="dt-a"><button type="button" class="btn" data-open="decline">Decline…</button><button type="button" class="btn primary" data-act="approve" ${sod ? "disabled" : ""}>${I("check", 17, 2.2)}Approve</button></div>
      <p class="done-msg" aria-hidden="true"></p>`;
  }

  // ---------------------------------------------------------------- payroll
  function payroll() {
    const r = D.run, cur = r.stages.indexOf(r.state);
    return `
    <div class="ph"><div><p class="eyebrow">${r.group}</p><h1>Pay run ${r.code}</h1><p class="muted">Period ${r.period} · pays ${r.pay} · prepared by ${r.preparedBy}, computed by ${r.computedBy}</p></div>
      <div class="ph-a"><button type="button" class="btn" data-toast="Register exported (draft, watermarked)">${I("download", 17)}Register</button><button type="button" class="btn" data-toast="Recompute queued">${I("refresh", 17)}Recompute</button><button type="button" class="btn primary" data-open="lock">${I("lock", 17)}Lock run</button></div></div>
    <div class="banner warn">${I("alert", 18)}<span><strong>Rules unverified — not for production pay.</strong> The PH rules version is a draft until a payroll specialist verifies it.</span></div>
    <section class="card"><ol class="steps">${r.stages.map((s, i) => `<li class="${i < cur ? "done" : i === cur ? "cur" : ""}"><span class="st-dot">${i < cur ? I("check", 13, 3) : i + 1}</span><span class="st-l">${s[0].toUpperCase() + s.slice(1)}</span></li>`).join("")}</ol></section>
    <div class="tot">
      <section class="card t"><p class="kpi-l">Gross</p><p class="kpi-v num">₱${r.gross}</p><p class="kpi-s">${r.people} people</p></section>
      <section class="card t"><p class="kpi-l">Deductions</p><p class="kpi-v num">₱${r.ded}</p><p class="kpi-s">Contributions, tax, loans</p></section>
      <section class="card t net"><p class="kpi-l">Net pay</p><p class="kpi-v num">₱${r.net}</p><p class="kpi-s"><span class="t-ok">▲ ${r.delta}</span> vs ₱${r.prev}</p></section>
    </div>
    <div class="banner info">${I("shield", 17)}<span><strong>Separation of duties.</strong> You prepared this run, so another approver must approve it. You can still review and leave notes.</span></div>
    <div class="pr-grid">
      <section class="card flush"><div class="card-h pad"><h2>People in this run</h2><span class="muted sm">5 of 14 shown</span></div>
        <div class="tw"><table class="tbl"><thead><tr><th scope="col"><button type="button" class="th" data-sort>Employee${I("sort", 13)}</button></th><th scope="col" class="r"><button type="button" class="th" data-sort>Gross${I("sort", 13)}</button></th><th scope="col" class="r"><button type="button" class="th" data-sort>Deductions${I("sort", 13)}</button></th><th scope="col" class="r"><button type="button" class="th" data-sort>Net${I("sort", 13)}</button></th><th scope="col">Flags</th></tr></thead>
        <tbody>${r.lines.map((l) => `<tr><td><span class="person nb">${av(l.n.split(" ").filter((x) => x[0] === x[0].toUpperCase()).map((x) => x[0]).join("").slice(0, 2))}<strong>${l.n}</strong></span></td><td class="r num">₱${l.g}</td><td class="r num">₱${l.d}</td><td class="r num strong">₱${l.net}</td><td>${l.flag ? pill(l.flag, "neutral") : '<span class="muted">—</span>'}</td></tr>`).join("")}</tbody></table></div></section>
      <div class="col">
        <section class="card"><div class="card-h"><h2>Checks</h2>${pill("2 of 3 passed", "warn")}</div><ul class="checks">
          <li class="ok">${I("check", 15, 2.4)} Every active employee is in the run</li><li class="ok">${I("check", 15, 2.4)} Net change within 5% of the last run</li><li class="bad">${I("alert", 15, 2.2)} Rules version is unverified</li></ul></section>
        <section class="card"><div class="card-h"><h2>Run history</h2></div><ul class="hist-runs">${D.runHistory.map((h) => `<li><span><strong class="num">${h.code}</strong><span class="muted sm">${h.period} · ${h.people} people</span></span><span class="r"><span class="num">₱${h.net}</span>${pill("Posted", "ok")}</span></li>`).join("")}</ul></section>
      </div>
    </div>`;
  }

  // ---------------------------------------------------------------- states
  function states() {
    return `
    <div class="ph"><div><h1>Interface states</h1><p class="muted">How every screen looks when it is empty, loading, failing or done.</p></div>
      <div class="ph-a"><button type="button" class="btn" data-reload>${I("refresh", 17)}Simulate loading</button><button type="button" class="btn primary" data-toast="Saved · changes are in the audit log">Show a toast</button></div></div>
    <div class="banner info">${I("bell", 17)}<span>Payslips for 1 – 15 Nov are published. Employees were notified by email.</span></div>
    <div class="banner warn">${I("alert", 17)}<span>2 people have no bank account on file. They will be paid by cheque.</span></div>
    <div class="banner err">${I("x", 17)}<span>The bank file could not be produced: account number missing for E-0011.</span></div>
    <div class="st-grid">
      <section class="card st"><h2 class="sth">Empty</h2><div class="empty"><span class="empty-ic">${I("inbox", 28)}</span><h3>You're all caught up</h3><p class="muted">No requests are waiting for you. New ones appear here and in your notifications.</p><button type="button" class="btn" data-go="overview">Back to overview</button></div></section>
      <section class="card st"><h2 class="sth">Loading</h2><div class="sk-wrap" aria-busy="true" aria-label="Loading">${[1, 2, 3, 4].map(() => `<div class="sk-row"><i class="sk c"></i><span><i class="sk l1"></i><i class="sk l2"></i></span></div>`).join("")}</div></section>
      <section class="card st"><h2 class="sth">Error</h2><div class="empty"><span class="empty-ic bad">${I("wifi", 28)}</span><h3>We couldn't load the directory</h3><p class="muted">The server did not answer in time. Your changes are safe. Reference <span class="num">req-7f3a</span>.</p><button type="button" class="btn primary" data-reload>${I("refresh", 16)}Try again</button></div></section>
      <section class="card st"><h2 class="sth">Success</h2><div class="empty"><span class="empty-ic ok">${I("check", 28, 2.4)}</span><h3>Leave request sent</h3><p class="muted">Rosa Lim will review it. You'll get a notification when it is decided.</p><button type="button" class="btn" data-toast="Request withdrawn">Withdraw</button></div></section>
      <section class="card st wide2"><h2 class="sth">Form with errors</h2>
        <form class="form" novalidate>
          <div class="banner err sm" role="alert">${I("alert", 16)}<span>2 fields need your attention.</span></div>
          <div class="fgrid">
            <div class="f"><label class="fl" for="c3lt1">Leave type</label><select id="c3lt1"><option>Vacation</option><option>Sick</option></select></div>
            <div class="f"><label class="fl" for="c3days">Days</label><input id="c3days" value="1.0" class="num"><p class="hint">Balance after: 7.5 days</p></div>
            <div class="f bad"><label class="fl" for="c3from">From</label><input id="c3from" value="31 Nov 2026" aria-invalid="true" aria-describedby="c3fe"><p class="ferr" id="c3fe">${I("alert", 14, 2.2)}Enter a real date, like 30 Nov 2026.</p></div>
            <div class="f bad"><label class="fl" for="c3to">To</label><input id="c3to" value="" aria-invalid="true" aria-describedby="c3te"><p class="ferr" id="c3te">${I("alert", 14, 2.2)}Choose the last day of your leave.</p></div>
            <div class="f full"><label class="fl" for="c3why">Reason <span class="opt">optional</span></label><textarea id="c3why" rows="2">Family event in Iloilo</textarea></div>
          </div>
          <div class="dlg-a"><button type="button" class="btn">Cancel</button><button type="button" class="btn primary" data-toast="Fix the 2 fields first">Send request</button></div>
        </form></section>
      <section class="card st"><h2 class="sth">Skeleton on reload</h2><p class="muted sm">Press “Simulate loading”: the rows below turn into placeholders while data loads.</p>
        <ul class="ld">${D.people.slice(0, 4).map((p) => `<li>${av(p.ini)}<span class="ld-real"><strong>${p.n}</strong><span class="muted sm">${p.pos}</span></span><span class="ld-skel"><i class="sk l1"></i><i class="sk l2"></i></span></li>`).join("")}</ul></section>
    </div>`;
  }

  window.CONCEPT = {
    num: "03", name: "Adaptive Split", tag: "Phone app's design, on web",
    desc: "The phone app's chosen design carried to the browser: slate neutrals, one blue action colour, a grouped sidebar that folds to a rail and then to bottom tabs, and list + detail panes.",
    swatches: ["#0F172A", "#F6F8FB", "#2563EB", "#15803D", "#B45309"],
    shell, screens: { overview, people, approvals, payroll, states },
    onPick(id, root) {
      if (id.startsWith("E-")) { const p = D.people.find((x) => x.id === id); root.querySelector("#c3person").innerHTML = personPane(p); return; }
      const a = D.approvals.find((x) => String(x.id) === id), d = root.querySelector("#c3detail");
      d.className = "card detail"; delete d.dataset.done; d.innerHTML = detail(a);
      root.querySelectorAll(".ap-it").forEach((b) => { b.setAttribute("aria-selected", String(b.dataset.pick === id)); b.classList.toggle("on", b.dataset.pick === id); });
    },
    init(root) {
      root.addEventListener("click", (e) => {
        const c = e.target.closest("[data-confirm]");
        if (!c) return;
        root.querySelectorAll("[data-sheet].open").forEach((s) => s.classList.remove("open"));
        if (c.dataset.confirm === "decline") { const d = root.querySelector("#c3detail"); if (d) d.classList.add("done", "decline"); const on = root.querySelector(".ap-it.on"); if (on) on.classList.add("gone"); }
      });
      root.addEventListener("click", (e) => { const a = e.target.closest("#c3detail [data-act]"); if (a) { const on = root.querySelector(".ap-it.on"); if (on) on.classList.add("gone"); } });
    },
  };
})();
