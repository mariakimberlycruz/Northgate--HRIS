// Concept 02 · Bento Glass — dark aurora, frosted tiles in a bento grid, a floating dock for navigation. Alt = light frost.
(function () {
  const D = window.D, I = window.I, CH = window.CH;
  const SCREENS = new Set(["overview", "people", "approvals", "payroll", "states"]);
  const KIND = { leave: "Leave", overtime: "Overtime", correction: "Correction", payroll: "Payroll" };
  const kindOf = (s) => s.toLowerCase().replace(/\s+/g, "-");
  const sla = (a) => (a.sla === "Escalated" ? "late" : a.slaPct >= 60 ? "warn" : "ok");
  const ring = (pct, size, sw, cls) => {
    const R = (size - sw) / 2, C = 2 * Math.PI * R;
    return `<svg class="ring ${cls || ""}" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" aria-hidden="true"><circle class="trk" cx="${size / 2}" cy="${size / 2}" r="${R}" fill="none" stroke-width="${sw}"/><circle class="fil" cx="${size / 2}" cy="${size / 2}" r="${R}" fill="none" stroke-width="${sw}" stroke-linecap="round" stroke-dasharray="${((pct / 100) * C).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 ${size / 2} ${size / 2})"/></svg>`;
  };
  const logo = `<svg viewBox="0 0 32 32" width="30" height="30" aria-hidden="true"><rect width="32" height="32" rx="9" fill="#0F1B33"/><path d="M10 24V9M22 24V9" stroke="#fff" stroke-width="3" stroke-linecap="round"/><path d="M10 18l6-5 6 5" stroke="#2BC4A9" stroke-width="3" fill="none" stroke-linecap="round" stroke-linejoin="round"/><circle cx="16" cy="7" r="2" fill="#8B8DF8"/></svg>`;

  // ---------------------------------------------------------------------------------------------------------------- shell
  function shell(inner, cur) {
    const dock = D.nav.map((n) => {
      const go = SCREENS.has(n.id) ? `data-go="${n.id}"` : `data-toast="${n.label} is not part of this concept preview"`;
      return `<li class="${["reports", "privacy", "settings", "time"].includes(n.id) ? "xtra" : ""}"><a href="#" ${go} ${n.id === cur ? 'aria-current="page"' : ""}><span class="d-ic">${I(n.icon, 22)}${n.count ? `<i class="d-ct">${n.count}</i>` : ""}</span><span class="d-l">${n.label}</span></a></li>`;
    }).join("");
    return `<div class="bg">
      <div class="aura" aria-hidden="true"></div>
      <a class="skip" href="#bg-main">Skip to content</a>
      <header class="top">
        <a href="#" class="brand" data-go="overview" aria-label="Northgate HRIS, overview">${logo}<span class="brand-t"><b>Northgate</b><small>Acme Demo Corporation · acme-demo</small></span></a>
        <span class="rules">${I("alert", 14, 2)}Rules unverified</span>
        <button type="button" class="srch" data-open="palette">${I("search", 17)}<span>Search people, runs, commands</span><kbd>Ctrl K</kbd></button>
        <div class="top-r">
          <button type="button" class="gb" data-toast="3 new notifications" aria-label="Notifications, 3 new">${I("bell", 19)}<i class="pip"></i></button>
          <button type="button" class="gb" data-mode-toggle aria-label="Switch theme">${I("sun", 19)}</button>
          <button type="button" class="me" data-toast="Signed in as Maria Santos · Payroll Admin"><span class="av grad">MS</span><span class="me-t"><b>Maria Santos</b><small>Payroll Admin</small></span></button>
        </div>
      </header>
      <main id="bg-main" class="main" tabindex="-1">${inner}</main>
      <nav class="dock" aria-label="Main"><ul>${dock}<li class="more-li"><a href="#" data-toast="More: Time & leave, Reports, Privacy, Settings"><span class="d-ic">${I("more", 22)}</span><span class="d-l">More</span></a></li></ul></nav>
      ${palette()}
    </div>`;
  }
  function palette() {
    const go = [["overview", "Overview", "grid"], ["people", "People", "users"], ["approvals", "Approvals", "inbox"], ["payroll", "Payroll run SM-2026-11B", "wallet"], ["states", "Interface states", "file"]];
    return `<div class="sheet" data-sheet="palette" role="dialog" aria-modal="true" aria-label="Search and commands"><div class="pal glass" data-scope>
      <label class="pal-in">${I("search", 20)}<span class="sr">Search</span><input data-search placeholder="Search or type a command…" autocomplete="off"><kbd>Esc</kbd></label>
      <div class="pal-l">
        <p class="pal-h">Jump to</p>${go.map(([k, l, i]) => `<button type="button" class="pal-r" data-row data-go="${k}"><span class="pal-ic">${I(i, 17)}</span>${l}<kbd>↵</kbd></button>`).join("")}
        <p class="pal-h">People</p>${D.people.slice(0, 4).map((p) => `<button type="button" class="pal-r" data-row data-go="people"><span class="av sm">${p.ini}</span>${p.n}<small>${p.dept}</small></button>`).join("")}
        <p class="pal-h">Actions</p>
        <button type="button" class="pal-r" data-row data-toast="Clocked out at 12:08 · server time"><span class="pal-ic">${I("clock", 17)}</span>Clock out</button>
        <button type="button" class="pal-r" data-row data-mode-toggle><span class="pal-ic">${I("sun", 17)}</span>Switch theme</button>
      </div></div></div>`;
  }

  // ---------------------------------------------------------------------------------------------------------------- overview
  function overview() {
    const k = D.kpi, r = D.run, cur = r.stages.indexOf(r.state);
    return `
      <div class="hello"><div><p class="eyebrow">${D.today}</p><h1>Good morning, Maria</h1></div><div class="hello-r"><button type="button" class="btn ghost" data-reload>${I("refresh", 16)}Refresh</button><button type="button" class="btn pri" data-go="approvals">${I("inbox", 16)}Review 6 requests</button></div></div>
      <div class="bento ov">
        <section class="tile hero glow-v">
          <div class="t-h"><span class="t-eyebrow">${I("wallet", 15)} Pay run · ${r.code}</span><span class="pill warn">Computed</span></div>
          <p class="hero-l">Net pay this run</p>
          <p class="hero-n">₱${r.net}</p>
          <p class="hero-s"><span class="delta up">▲ ${r.delta}</span> vs ₱${r.prev} · ${r.people} people · pays ${r.pay}</p>
          <div class="hero-ch">${CH.line(D.netTrend.map((t) => t.v), 600, 150, "currentColor", "currentColor", 2.5, true)}</div>
          <ol class="axis">${D.netTrend.map((t) => `<li>${t.p}</li>`).join("")}</ol>
          <div class="hero-f"><ol class="dots">${r.stages.map((s, i) => `<li class="${i < cur ? "done" : i === cur ? "cur" : ""}"><span>${s}</span></li>`).join("")}</ol><button type="button" class="btn" data-go="payroll">Open run ${I("chev", 15)}</button></div>
        </section>
        <section class="tile clock glow-t">
          <div class="t-h"><span class="t-eyebrow">${I("clock", 15)} Time clock</span><span class="live">Live</span></div>
          <div class="clock-b">${ring(47, 104, 10, "teal")}<div class="clock-c"><b>4h 12m</b><small>of 9h shift</small></div></div>
          <p class="t-s">In since <b>07:56</b> · server time</p>
          <ul class="wkh">${D.week.map((d) => `<li class="${d.s}"><svg viewBox="0 0 10 40" preserveAspectRatio="none" aria-hidden="true"><rect class="trk" width="10" height="40" rx="3"/><rect class="fil" y="${40 - Math.min(40, (d.h / 10) * 40)}" width="10" height="${Math.min(40, (d.h / 10) * 40)}" rx="3"/></svg><b>${d.h ? d.h + "h" : "–"}</b><span>${d.d}</span></li>`).join("")}</ul>
          <button type="button" class="btn pri teal full" data-toast="Clocked out at 12:08 · server time">Clock out</button>
        </section>
        <section class="tile kpi"><span class="t-eyebrow">${I("users", 15)} Headcount</span><p class="kpi-n">${k.headcount}</p><p class="t-s">Seats ${k.seats}</p><div class="kpi-ch"><svg viewBox="0 0 120 44" preserveAspectRatio="none" aria-hidden="true">${D.headcount12.map((v, i) => `<rect class="${i === 11 ? "hi" : ""}" x="${i * 10 + 1.5}" y="${44 - (v / 14) * 44}" width="7" height="${(v / 14) * 44}" rx="2"/>`).join("")}</svg><span class="t-s">12 months · +4</span></div></section>
        <section class="tile kpi"><span class="t-eyebrow">${I("check", 15)} Present now</span><div class="kpi-row"><p class="kpi-n">${k.present}<small>/14</small></p>${ring(79, 56, 7, "teal")}</div><p class="t-s">${k.onLeave} on leave · ${k.absent} absent</p></section>
        <section class="tile kpi"><span class="t-eyebrow">${I("inbox", 15)} Awaiting you</span><p class="kpi-n violet">${k.pending}</p><p class="t-s"><span class="pill late">1 escalated</span></p></section>
        <section class="tile kpi"><span class="t-eyebrow">${I("alert", 15)} Exceptions</span><p class="kpi-n amber">${k.exceptions}</p><p class="t-s">Missing punch · late ×2</p></section>
        <section class="tile aps" data-scope>
          <div class="t-h"><h2>Approvals</h2><a href="#" class="lnk" data-go="approvals">See all ${I("chev", 14)}</a></div>
          <ul class="ap-l">${D.approvals.slice(0, 4).map((a) => `<li class="ap" data-row data-kind="${a.kind}"><span class="av">${a.ini}</span><div class="ap-b"><b>${a.who}</b><span>${a.what} · ${a.when}</span></div><span class="pill ${sla(a)}">${a.sla}</span><div class="ap-a"><button type="button" class="ic-btn ok" data-act="approve" aria-label="Approve ${a.who}">${I("check", 17, 2.4)}</button><button type="button" class="ic-btn no" data-act="decline" aria-label="Decline ${a.who}">${I("x", 17, 2.4)}</button></div><span class="ap-st"></span></li>`).join("")}</ul>
        </section>
        <section class="tile att">
          <div class="t-h"><h2>Attendance</h2><span class="t-s">this week</span></div>
          <div class="vbars">${D.attendanceWeek.map((d) => { const t = d.p + d.l + d.v + d.a; return `<div class="vb"><svg viewBox="0 0 30 120" aria-hidden="true"><rect class="s-a" x="0" y="0" width="30" height="${(d.a / t) * 120}" rx="4"/><rect class="s-v" x="0" y="${(d.a / t) * 120}" width="30" height="${(d.v / t) * 120}" rx="4"/><rect class="s-l" x="0" y="${((d.a + d.v) / t) * 120}" width="30" height="${(d.l / t) * 120}" rx="4"/><rect class="s-p" x="0" y="${((d.a + d.v + d.l) / t) * 120}" width="30" height="${(d.p / t) * 120}" rx="4"/></svg><span>${d.d}</span></div>`; }).join("")}${["Thu", "Fri"].map((d) => `<div class="vb fut"><svg viewBox="0 0 30 120" aria-hidden="true"><rect class="fut-r" x="1" y="1" width="28" height="118" rx="4"/></svg><span>${d}</span></div>`).join("")}
            <ul class="lgd"><li><i class="s-p"></i>Present</li><li><i class="s-l"></i>Late</li><li><i class="s-v"></i>Leave</li><li><i class="s-a"></i>Absent</li></ul></div>
          <ul class="exc">${D.exceptions.map((e) => `<li><span class="pill ${e.what.startsWith("Late") ? "warn" : "late"}">${e.what.startsWith("Late") ? "Late" : "Missing"}</span><b>${e.who}</b><small>${e.what.replace(/^Late /, "")}</small></li>`).join("")}</ul>
        </section>
        <section class="tile feed">
          <div class="t-h"><h2>Activity</h2><span class="chain">${I("lock", 13, 2)}Chain intact</span></div>
          <ol class="fd">${D.audit.map((a) => `<li class="k-${a.kind}"><i></i><div><p><b>${a.who}</b> ${a.act.charAt(0).toLowerCase() + a.act.slice(1)}</p><small>${a.t} · ${a.obj}</small></div></li>`).join("")}</ol>
        </section>
      </div>`;
  }

  // ---------------------------------------------------------------------------------------------------------------- people
  function people() {
    const statuses = ["Active", "On leave", "Absent", "Onboarding"];
    const count = (s) => D.people.filter((p) => p.status === s).length;
    const max = Math.max(...D.depts.map((d) => d.c));
    return `
      <div class="hello"><div><p class="eyebrow">Directory</p><h1>People</h1></div><div class="hello-r"><button type="button" class="btn ghost" data-toast="Export queued · CSV">${I("download", 16)}Export</button><button type="button" class="btn pri" data-toast="New employee form opened">${I("plus", 16)}Add person</button></div></div>
      <div class="bento strip">${D.depts.map((d, i) => `<section class="tile mini ${["glow-v", "glow-t", "", ""][i]}"><span class="t-eyebrow">${I("building", 15)} ${d.n}</span><p class="kpi-n sm">${d.c}<small> people</small></p><svg class="mbar" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true"><rect class="trk" width="100" height="6" rx="3"/><rect class="fil" width="${(d.c / max) * 100}" height="6" rx="3"/></svg></section>`).join("")}</div>
      <section class="tile tblt" data-scope>
        <div class="tb">
          <label class="field">${I("search", 17)}<span class="sr">Search people</span><input data-search placeholder="Search name, position, ID"></label>
          <div class="seg" data-filters role="group" aria-label="Filter by status"><button type="button" class="on" data-filter="all" aria-pressed="true">All <i>${D.people.length}</i></button>${statuses.map((s) => `<button type="button" data-filter="${kindOf(s)}" aria-pressed="false">${s} <i>${count(s)}</i></button>`).join("")}</div>
          <button type="button" class="btn ghost sm" data-toast="Filter panel: department, type, location">${I("filter", 15)}More filters</button>
        </div>
        <div class="bulk" data-bulk><span><b data-selcount>0</b> selected</span><button type="button" class="btn sm" data-toast="Message drafted">${I("send", 14)}Message</button><button type="button" class="btn sm" data-toast="Export queued">${I("download", 14)}Export</button><button type="button" class="btn sm" data-toast="Department change opened">Move</button></div>
        <div class="tw"><table class="tbl ppl">
          <thead><tr><th class="ck"><input type="checkbox" data-check-all aria-label="Select all"></th><th><button type="button" data-sort>Name ${I("sort", 12)}</button></th><th><button type="button" data-sort>Position ${I("sort", 12)}</button></th><th><button type="button" data-sort>Department ${I("sort", 12)}</button></th><th>Type</th><th><button type="button" data-sort>Status ${I("sort", 12)}</button></th><th><button type="button" data-sort>Hired ${I("sort", 12)}</button></th><th>Location</th><th class="ck"><span class="sr">Actions</span></th></tr></thead>
          <tbody>${D.people.map((p, i) => `<tr data-row data-kind="${kindOf(p.status)}">
            <td class="ck"><input type="checkbox" data-check aria-label="Select ${p.n}"></td>
            <td data-label="Name" data-v="${p.n}"><span class="who"><span class="av c${i % 5}">${p.ini}</span><span><b>${p.n}</b><small>${p.id}</small></span></span></td>
            <td data-label="Position">${p.pos}</td><td data-label="Department">${p.dept}</td><td data-label="Type">${p.type}</td>
            <td data-label="Status"><span class="pill st-${kindOf(p.status)}">${p.status}</span></td>
            <td data-label="Hired" data-v="${p.hired}">${new Date(p.hired).toLocaleDateString("en-PH", { day: "numeric", month: "short", year: "numeric" })}</td>
            <td data-label="Location">${p.loc}</td>
            <td class="ck"><button type="button" class="gb sm" data-toast="Actions for ${p.n}: view, edit, offboard" aria-label="Actions for ${p.n}">${I("more", 18)}</button></td></tr>`).join("")}</tbody>
        </table></div>
        <div class="pager"><span>1–14 of 14 people</span><div><button type="button" class="gb sm" disabled aria-label="Previous page">${I("back", 16)}</button><span class="pg-on">1</span><button type="button" class="gb sm" disabled aria-label="Next page">${I("chev", 16)}</button></div></div>
      </section>`;
  }

  // ---------------------------------------------------------------------------------------------------------------- approvals
  function approvals() {
    const kinds = ["all", "leave", "overtime", "correction", "payroll"];
    const n = (k) => (k === "all" ? D.approvals.length : D.approvals.filter((a) => a.kind === k).length);
    return `
      <div class="hello"><div><p class="eyebrow">Inbox</p><h1>Approvals</h1></div><div class="hello-r"><span class="t-s">Sorted by deadline</span></div></div>
      <div data-scope>
        <div class="seg big" data-filters role="group" aria-label="Filter by kind">${kinds.map((k, i) => `<button type="button" class="${i ? "" : "on"}" data-filter="${k}" aria-pressed="${!i}">${k === "all" ? "All" : KIND[k]} <i>${n(k)}</i></button>`).join("")}</div>
        <div class="bento cards">${[...D.approvals].sort((a, b) => b.slaPct - a.slaPct).map((a) => `
          <article class="tile card k-${a.kind} ${a.sla === "Escalated" ? "esc" : ""}" data-row data-kind="${a.kind}">
            <div class="t-h"><span class="pill kind-${a.kind}">${KIND[a.kind]}</span><span class="sla-r">${ring(a.slaPct, 40, 5, sla(a))}<span><b>${a.sla}</b><small>${a.slaPct}% used</small></span></span></div>
            <div class="card-who"><span class="av grad">${a.ini}</span><div><b>${a.who}</b><small>${(D.people.find((p) => p.n === a.who) || { pos: "Payroll" }).pos}</small></div></div>
            <p class="card-what">${a.what}</p>
            <p class="t-s">${I("cal", 14)} ${a.when}</p>
            <blockquote>“${a.note}”</blockquote>
            ${a.kind === "payroll" ? `<p class="sod-mini">${I("shield", 14)} You prepared this run, so another approver must approve it.</p>` : ""}
            <div class="card-a"><button type="button" class="btn pri full" data-act="approve" ${a.kind === "payroll" ? "disabled" : ""}>${I("check", 16, 2.4)}Approve</button><button type="button" class="btn ghost" data-open="decline">Decline</button></div>
            <span class="ap-st"></span>
          </article>`).join("")}</div>
      </div>
      <div class="sheet" data-sheet="decline" role="dialog" aria-modal="true" aria-labelledby="dec-h"><div class="dlg glass" data-row>
        <h2 id="dec-h">Decline request</h2><p class="t-s">The requester sees your reason, and it is kept in the audit log.</p>
        <label class="fl"><span>Reason <em>(required)</em></span><textarea rows="3">Coverage is short that week; please pick other dates.</textarea></label>
        <div class="dlg-a"><button type="button" class="btn ghost" data-close>Cancel</button><button type="button" class="btn danger" data-act="decline">Decline</button></div>
      </div></div>`;
  }

  // ---------------------------------------------------------------------------------------------------------------- payroll
  function payroll() {
    const r = D.run, cur = r.stages.indexOf(r.state);
    return `
      <div class="hello"><div><p class="eyebrow">${r.group}</p><h1>${r.code}</h1></div><div class="hello-r"><button type="button" class="btn ghost" data-toast="Recompute queued · 14 people">${I("refresh", 16)}Recompute</button><button type="button" class="btn ghost" data-open="lock">${I("lock", 16)}Lock</button><button type="button" class="btn pri" data-toast="Marked reviewed">Mark reviewed</button></div></div>
      <div class="bento pay">
        <section class="tile warnt" role="note">${I("alert", 22)}<div><b>Rules unverified — not for production pay.</b><p>This run uses Country Pack PH 2026.2. A payroll specialist has not verified it yet.</p></div></section>
        <section class="tile stepper"><ol>${r.stages.map((s, i) => `<li class="${i < cur ? "done" : i === cur ? "cur" : ""}" ${i === cur ? 'aria-current="step"' : ""}><span class="sn">${i < cur ? I("check", 15, 2.6) : i + 1}</span><span class="sl">${s}</span></li>`).join("")}</ol></section>
        <section class="tile net glow-v"><span class="t-eyebrow">Net pay</span><p class="hero-n">₱${r.net}</p><p class="hero-s"><span class="delta up">▲ ${r.delta}</span> vs ₱${r.prev}</p><div class="hero-ch sm">${CH.line(D.netTrend.map((t) => t.v), 400, 70, "currentColor", "currentColor", 2.2, false)}</div></section>
        <section class="tile kpi"><span class="t-eyebrow">Gross</span><p class="kpi-n md">₱${r.gross}</p><p class="t-s">${r.people} people · ${r.period}</p></section>
        <section class="tile kpi"><span class="t-eyebrow">Deductions</span><p class="kpi-n md">₱${r.ded}</p><p class="t-s">${((parseFloat(r.ded.replace(/,/g, "")) / parseFloat(r.gross.replace(/,/g, ""))) * 100).toFixed(1)}% of gross</p></section>
        <section class="tile sod glow-t"><span class="t-eyebrow">${I("shield", 15)} Separation of duties</span><p class="sod-t">You prepared this run, so another approver must approve it.</p>
          <ul class="who-l"><li><span class="av sm grad">MS</span>Prepared · Maria Santos</li><li><span class="av sm">RC</span>Computed · Ramon Cruz · 10:15</li><li><span class="av sm ghost">?</span>Approver · anyone but you</li></ul></section>
        <section class="tile lines"><div class="t-h"><h2>Lines</h2><span class="t-s">5 of 14 · flagged first</span></div>
          <div class="tw"><table class="tbl">
            <thead><tr><th><button type="button" data-sort>Employee ${I("sort", 12)}</button></th><th class="num"><button type="button" data-sort>Gross ${I("sort", 12)}</button></th><th class="num"><button type="button" data-sort>Deductions ${I("sort", 12)}</button></th><th class="num"><button type="button" data-sort>Net ${I("sort", 12)}</button></th><th>Flag</th></tr></thead>
            <tbody>${r.lines.map((l) => `<tr><td><b>${l.n}</b></td><td class="num">₱${l.g}</td><td class="num">₱${l.d}</td><td class="num"><b>₱${l.net}</b></td><td>${l.flag ? `<span class="pill ${l.flag.startsWith("OT") ? "warn" : l.flag.startsWith("Leave") ? "st-on-leave" : "late"}">${l.flag}</span>` : `<span class="t-s">—</span>`}</td></tr>`).join("")}</tbody>
            <tfoot><tr><td>Total · 14</td><td class="num">₱${r.gross}</td><td class="num">₱${r.ded}</td><td class="num">₱${r.net}</td><td></td></tr></tfoot>
          </table></div></section>
        <section class="tile hist"><div class="t-h"><h2>History</h2></div>
          <ul class="hl">${D.runHistory.map((h) => `<li><div><b>${h.code}</b><small>${h.period} · ${h.people} people</small></div><span class="num">₱${h.net}</span><span class="pill ok">${h.state}</span></li>`).join("")}</ul></section>
      </div>
      <div class="sheet" data-sheet="lock" role="dialog" aria-modal="true" aria-labelledby="lock-h"><div class="dlg glass">
        <span class="dlg-ic">${I("lock", 24)}</span>
        <h2 id="lock-h">Lock ${r.code}?</h2>
        <p>Locking is <b>permanent</b>. A locked run is immutable: no line can be edited, recomputed or deleted, and corrections go into a later run.</p>
        <p class="sod-mini">${I("alert", 14)} The run is only <b>computed</b>. It needs review and approval by someone other than you first.</p>
        <div class="dlg-a"><button type="button" class="btn ghost" data-close>Cancel</button><button type="button" class="btn pri" disabled>Lock run</button></div>
      </div></div>`;
  }

  // ---------------------------------------------------------------------------------------------------------------- states
  function states() {
    return `
      <div class="hello"><div><p class="eyebrow">Specimens</p><h1>Interface states</h1></div></div>
      <div class="bento specs">
        <section class="tile sp-empty"><span class="t-eyebrow">Empty</span><div class="empty"><span class="em-ic">${I("inbox", 30, 1.6)}</span><h3>Inbox zero</h3><p>New leave, overtime and correction requests from your team land here.</p><button type="button" class="btn ghost" data-go="people">View team</button></div></section>
        <section class="tile sp-load"><span class="t-eyebrow">Loading</span><div class="ld"><div class="ld-real"><p class="kpi-n md">₱384,131.60</p><p class="t-s">Net pay · SM-2026-11B · 14 people</p></div><div class="ld-sk" aria-hidden="true"><i class="sk w70 tall"></i><i class="sk w50"></i><i class="sk w90"></i></div></div><button type="button" class="btn ghost sm" data-reload>${I("refresh", 14)}Show loading</button></section>
        <section class="tile sp-err"><span class="t-eyebrow">Error</span><div class="ban err" role="alert">${I("alert", 18)}<div><b>Couldn't load the pay run</b><p>The server did not answer in time. Nothing changed. Ref 7f3a-21</p></div></div><button type="button" class="btn ghost" data-toast="Retrying…">${I("refresh", 15)}Try again</button></section>
        <section class="tile sp-ok glow-t"><span class="t-eyebrow">Success</span><div class="okb"><span class="ok-ic">${I("check", 26, 2.6)}</span><h3>Leave approved</h3><p>Juan dela Cruz is notified.</p></div><button type="button" class="btn ghost sm" data-toast="Approved · the requester is notified">Show toast</button></section>
        <section class="tile sp-form"><span class="t-eyebrow">Form with errors</span>
          <form class="form" novalidate>
            <div class="ban err" role="alert">${I("alert", 18)}<div><b>2 fields need attention</b></div></div>
            <div class="fg">
              <label class="fl"><span>Leave type</span><select><option>Vacation</option><option>Sick</option></select></label>
              <label class="fl bad"><span>First day</span><input value="2026-11-31" aria-invalid="true" aria-describedby="b-e1"><small id="b-e1">November has 30 days.</small></label>
              <label class="fl"><span>Last day</span><input value="2026-11-26"></label>
              <label class="fl bad wide"><span>Reason</span><textarea rows="2" aria-invalid="true" aria-describedby="b-e2"></textarea><small id="b-e2">Add a short reason for your manager.</small></label>
            </div>
            <div class="dlg-a start"><button type="button" class="btn pri" data-toast="Fix the two fields first">Send request</button><button type="button" class="btn ghost">Save draft</button></div>
          </form></section>
        <section class="tile sp-ban"><span class="t-eyebrow">Banners</span>
          <div class="ban info">${I("eye", 18)}<div><p>Revealing a TIN is logged with your reason.</p></div></div>
          <div class="ban warn">${I("alert", 18)}<div><p>Rules unverified — not for production pay.</p></div></div>
          <div class="ban ok">${I("check", 18)}<div><p>Audit chain verified at 02:00 · unbroken.</p></div></div></section>
      </div>`;
  }

  window.CONCEPT = {
    num: "02", name: "Bento Glass", tag: "Dark aurora · bento · dock",
    desc: "Frosted tiles of different sizes on a dark aurora, with a floating dock for navigation. The pay run is the hero tile; approvals become rich cards. Light frost for daytime.",
    swatches: ["#070B1A", "#8B8DF8", "#2BC4A9", "#F5B83D", "#EEF1FA"],
    shell, screens: { overview, people, approvals, payroll, states },
    init(root) {
      root.addEventListener("click", (e) => { if (e.target.closest("[data-sheet] [data-act]")) setTimeout(() => root.querySelectorAll("[data-sheet].open").forEach((s) => s.classList.remove("open")), 150); });
    },
  };
})();
