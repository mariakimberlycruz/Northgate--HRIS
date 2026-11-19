// Concept 01 · Ledger — editorial light (paper, serif figures, hairline rules, top navigation under a masthead). Alt = "night edition".
(function () {
  const D = window.D, I = window.I, CH = window.CH;
  const SCREENS = new Set(["overview", "people", "approvals", "payroll", "states"]);
  const kindOf = (s) => s.toLowerCase().replace(/\s+/g, "-");
  const KIND = { leave: "Leave", overtime: "Overtime", correction: "Correction", payroll: "Payroll" };
  const slaClass = (a) => (a.sla === "Escalated" ? "late" : a.slaPct >= 60 ? "warn" : "ok");
  const svgBar = (parts, w = 300, h = 12) => {
    const tot = parts.reduce((s, p) => s + p.v, 0); let x = 0;
    return `<svg class="seg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">${parts.map((p) => { const pw = (p.v / tot) * w; const r = `<rect x="${x.toFixed(1)}" y="0" width="${Math.max(0, pw - 2).toFixed(1)}" height="${h}" class="${p.c}"/>`; x += pw; return r; }).join("")}</svg>`;
  };

  // ---------------------------------------------------------------------------------------------------------------- shell
  function shell(inner, cur) {
    const nav = D.nav.map((n) => {
      const go = SCREENS.has(n.id) ? `data-go="${n.id}"` : `data-toast="${n.label} is not part of this concept preview"`;
      return `<li><a href="#" ${go} ${n.id === cur ? 'aria-current="page"' : ""}>${n.label}${n.count ? `<span class="cnt">${n.count}</span>` : ""}</a></li>`;
    }).join("");
    return `<div class="lg">
      <a class="skip" href="#lg-main">Skip to content</a>
      <div class="strip">
        <span class="strip-l">${D.today} <span class="sep">·</span> ${D.company} <span class="sep">·</span> <span class="mono">${D.tenant}</span></span>
        <span class="badge-rules" title="Statutory rules are not verified by a payroll specialist">${I("alert", 13, 2)} Rules unverified</span>
      </div>
      <header class="mast">
        <a href="#" class="word" data-go="overview" aria-label="Northgate HRIS, overview"><span class="word-n">Northgate</span><span class="word-s">HRIS · The people ledger</span></a>
        <div class="mast-tools">
          <button type="button" class="srch" data-open="palette">${I("search", 16)}<span>Search or jump to…</span><kbd>Ctrl K</kbd></button>
          <button type="button" class="ib" data-toast="3 new notifications" aria-label="Notifications, 3 new">${I("bell", 18)}<i class="pip"></i></button>
          <button type="button" class="ib" data-mode-toggle aria-label="Switch edition (theme)">${I("moon", 18)}</button>
          <button type="button" class="me" data-toast="Signed in as Maria Santos · Payroll Admin"><span class="av">MS</span><span class="me-t"><b>Maria Santos</b><small>Payroll Admin</small></span></button>
        </div>
      </header>
      <nav class="sections" aria-label="Main"><ul>${nav}</ul></nav>
      <main id="lg-main" class="page" tabindex="-1">${inner}</main>
      <footer class="colophon"><span>Northgate HRIS · development build · fake data only</span><span>Audit chain verified 02:00 · unbroken</span></footer>
      ${palette()}
    </div>`;
  }
  function palette() {
    const go = [["overview", "Overview", "grid"], ["people", "People", "users"], ["approvals", "Approvals", "inbox"], ["payroll", "Payroll run SM-2026-11B", "wallet"], ["states", "Interface states", "file"]];
    return `<div class="sheet pal" data-sheet="palette" role="dialog" aria-modal="true" aria-label="Search and commands">
      <div class="pal-box" data-scope>
        <label class="pal-in">${I("search", 18)}<span class="sr">Search</span><input data-search placeholder="Type a name, a page or a command" autocomplete="off"><kbd>Esc</kbd></label>
        <div class="pal-list">
          <p class="pal-h">Go to</p>${go.map(([k, l, i]) => `<button type="button" class="pal-r" data-row data-go="${k}">${I(i, 16)}<span>${l}</span></button>`).join("")}
          <p class="pal-h">People</p>${D.people.slice(0, 4).map((p) => `<button type="button" class="pal-r" data-row data-go="people"><span class="av sm">${p.ini}</span><span>${p.n}</span><small>${p.pos}</small></button>`).join("")}
          <p class="pal-h">Commands</p>
          <button type="button" class="pal-r" data-row data-toast="Clocked out at 12:08 · server time">${I("clock", 16)}<span>Clock out</span></button>
          <button type="button" class="pal-r" data-row data-mode-toggle>${I("moon", 16)}<span>Switch edition</span></button>
        </div>
      </div></div>`;
  }

  // ---------------------------------------------------------------------------------------------------------------- overview
  function apRow(a, compact) {
    return `<li class="ap" data-row data-kind="${a.kind}">
      <span class="av">${a.ini}</span>
      <div class="ap-b"><p class="ap-t"><b>${a.who}</b> <span class="tag ${a.kind}">${KIND[a.kind]}</span></p><p class="ap-s">${a.what} · ${a.when}</p></div>
      <span class="sla ${slaClass(a)}">${a.sla}</span>
      <div class="ap-a">${compact ? "" : ""}<button type="button" class="btn sm pri" data-act="approve">Approve</button><button type="button" class="btn sm" data-act="decline">Decline</button></div>
      <span class="ap-state" aria-live="polite"></span>
    </li>`;
  }
  function overview() {
    const k = D.kpi, last = D.netTrend[D.netTrend.length - 1];
    return `
      <section class="lede">
        <p class="kicker">Operations · ${D.today}</p>
        <h1 class="hl">Six requests wait on you, and pay run <em>SM-2026-11B</em> is computed and ready for review.</h1>
        <p class="deck">Eleven of fourteen people are in today. One time-in is missing and two people were late. Net pay is up 1.9% on the last run.</p>
      </section>
      <section class="figs" aria-label="Key figures">
        <div class="fig"><span class="fig-l">Headcount</span><span class="fig-n">${k.headcount}<sup>1</sup></span><span class="fig-c spark">${CH.line(D.headcount12, 120, 30, "currentColor", null, 1.6)}</span><span class="fig-f">Seats ${k.seats}</span></div>
        <div class="fig"><span class="fig-l">Present now</span><span class="fig-n">${k.present}</span><span class="fig-f">${k.onLeave} on leave · ${k.absent} absent</span></div>
        <div class="fig"><span class="fig-l">Awaiting you</span><span class="fig-n acc">${k.pending}</span><span class="fig-f">1 escalated past its deadline</span></div>
        <div class="fig"><span class="fig-l">Exceptions</span><span class="fig-n terra">${k.exceptions}</span><span class="fig-f">Missing punch, late ×2</span></div>
        <div class="fig"><span class="fig-l">Next pay day</span><span class="fig-n">${k.nextPay}</span><span class="fig-f">Run computed<sup>2</sup></span></div>
      </section>
      <div class="cols">
        <div class="col-main">
          <section class="blk">
            <header class="blk-h"><h2>Net pay, last six runs</h2><span class="blk-m">₱ thousands · semi-monthly</span></header>
            <div class="chart-net">${CH.line(D.netTrend.map((t) => t.v), 640, 190, "currentColor", "currentColor", 2, true)}
              <span class="chart-tag">₱${last.v}k<small>${last.p}</small></span></div>
            <ol class="axis">${D.netTrend.map((t) => `<li>${t.p}</li>`).join("")}</ol>
          </section>
          <section class="blk" data-scope>
            <header class="blk-h"><h2>Awaiting your decision</h2><a href="#" class="more" data-go="approvals">All approvals ${I("chev", 14)}</a></header>
            <ul class="aps">${D.approvals.slice(0, 4).map((a) => apRow(a)).join("")}</ul>
          </section>
          <section class="blk">
            <header class="blk-h"><h2>This week's attendance</h2><span class="blk-m">present · late · leave · absent</span></header>
            <div class="wk">${D.attendanceWeek.map((d) => `<div class="wk-r"><span class="wk-d">${d.d}</span>${svgBar([{ v: d.p, c: "s-p" }, { v: d.l, c: "s-l" }, { v: d.v, c: "s-v" }, { v: d.a || 0.0001, c: "s-a" }])}<span class="wk-n">${d.p}/${d.p + d.l + d.v + d.a}</span></div>`).join("")}</div>
            <ul class="legend"><li><i class="s-p"></i>Present</li><li><i class="s-l"></i>Late</li><li><i class="s-v"></i>On leave</li><li><i class="s-a"></i>Absent</li></ul>
          </section>
        </div>
        <aside class="col-side">
          <section class="blk clock">
            <p class="kicker">Time clock</p>
            <p class="clock-n">4h 12m</p>
            <p class="clock-s"><span class="live"></span>Clocked in since <b>07:56</b> · shift ${D.clock.shift}</p>
            <div class="row-btns"><button type="button" class="btn pri" data-toast="Clocked out at 12:08 · server time">Clock out</button><button type="button" class="btn" data-toast="Correction form opened">Request correction</button></div>
            <p class="note">The server's clock is used, not this computer's.</p>
          </section>
          <section class="blk">
            <header class="blk-h"><h2>Next pay run</h2><a href="#" class="more" data-go="payroll">Open ${I("chev", 14)}</a></header>
            <p class="run-code">${D.run.code}</p>
            <p class="muted">${D.run.period} · pays ${D.run.pay}</p>
            <ol class="mini-steps">${D.run.stages.map((s, i) => `<li class="${i < 1 ? "done" : i === 1 ? "cur" : ""}" title="${s}"><span class="sr">${s}</span></li>`).join("")}</ol>
            <p class="run-net"><span>Net</span><b>₱${D.run.net}</b><span class="delta up">${D.run.delta}</span></p>
          </section>
          <section class="blk">
            <header class="blk-h"><h2>Exceptions today</h2><a href="#" class="more" data-toast="Attendance is not part of this preview">Attendance ${I("chev", 14)}</a></header>
            <ul class="exc">${D.exceptions.map((e) => `<li><span class="exc-k">${e.what.startsWith("Late") ? "Late" : "Missing"}</span><div><b>${e.who}</b><p>${e.what} · ${e.day}</p></div></li>`).join("")}</ul>
          </section>
          <section class="blk">
            <header class="blk-h"><h2>The record</h2><span class="blk-m">audit log</span></header>
            <ol class="feed">${D.audit.map((a) => `<li><time>${a.t}</time><p><b>${a.who}</b> ${a.act.charAt(0).toLowerCase() + a.act.slice(1)} <span class="obj">${a.obj}</span></p></li>`).join("")}</ol>
          </section>
        </aside>
      </div>
      <footer class="notes"><p><sup>1</sup> Active employees on today's date, including those on leave; seats are the licensed limit for acme-demo.</p><p><sup>2</sup> Computed with rules version PH 2026.2, which is <b>unverified</b>. It cannot be used to pay people until a payroll specialist verifies it.</p></footer>`;
  }

  // ---------------------------------------------------------------------------------------------------------------- people
  function people() {
    const statuses = ["Active", "On leave", "Absent", "Onboarding"];
    const count = (s) => D.people.filter((p) => p.status === s).length;
    const max = Math.max(...D.depts.map((d) => d.c));
    return `
      <section class="lede tight run-lede"><div><p class="kicker">Directory</p><h1 class="hl sm">People</h1><p class="deck">Fourteen people across four departments and three locations.</p></div>
        <div class="row-btns"><button type="button" class="btn" data-toast="Export queued · CSV to your downloads">${I("download", 16)}Export</button><button type="button" class="btn pri" data-toast="New employee form opened">${I("plus", 16)}Add person</button></div></section>
      <div class="cols wide">
        <div class="col-main" data-scope>
          <div class="toolbar">
            <label class="field srch-f">${I("search", 16)}<span class="sr">Search people</span><input data-search placeholder="Search by name, position, ID"></label>
            <div class="chips" data-filters role="group" aria-label="Filter by status">
              <button type="button" class="chip on" data-filter="all" aria-pressed="true">All <span>${D.people.length}</span></button>
              ${statuses.map((s) => `<button type="button" class="chip" data-filter="${kindOf(s)}" aria-pressed="false">${s} <span>${count(s)}</span></button>`).join("")}
            </div>
          </div>
          <div class="bulk" data-bulk><span><b data-selcount>0</b> selected</span><button type="button" class="btn sm" data-toast="Message drafted to the selected people">Message</button><button type="button" class="btn sm" data-toast="Export of the selection queued">Export</button><button type="button" class="btn sm" data-toast="Department change form opened">Change department</button></div>
          <div class="tbl-wrap"><table class="tbl ppl">
            <thead><tr><th class="ck"><input type="checkbox" data-check-all aria-label="Select all"></th><th><button type="button" data-sort>Name ${I("sort", 12)}</button></th><th><button type="button" data-sort>Position ${I("sort", 12)}</button></th><th><button type="button" data-sort>Department ${I("sort", 12)}</button></th><th>Type</th><th><button type="button" data-sort>Status ${I("sort", 12)}</button></th><th><button type="button" data-sort>Hired ${I("sort", 12)}</button></th><th>Location</th><th class="ck"><span class="sr">Actions</span></th></tr></thead>
            <tbody>${D.people.map((p) => `<tr data-row data-kind="${kindOf(p.status)}">
              <td class="ck"><input type="checkbox" data-check aria-label="Select ${p.n}"></td>
              <td data-label="Name" data-v="${p.n}"><span class="who"><span class="av">${p.ini}</span><span><b>${p.n}</b><small class="mono">${p.id}</small></span></span></td>
              <td data-label="Position">${p.pos}</td><td data-label="Department">${p.dept}</td><td data-label="Type">${p.type}</td>
              <td data-label="Status"><span class="st ${kindOf(p.status)}">${p.status}</span></td>
              <td data-label="Hired" class="num" data-v="${p.hired}">${new Date(p.hired).toLocaleDateString("en-PH", { day: "numeric", month: "short", year: "numeric" })}</td>
              <td data-label="Location">${p.loc}</td>
              <td class="ck"><button type="button" class="ib sm" data-toast="Actions for ${p.n}: view, edit, offboard" aria-label="Actions for ${p.n}">${I("more", 18)}</button></td></tr>`).join("")}</tbody>
          </table></div>
          <div class="pager"><span>Showing 1–14 of 14</span><div><button type="button" class="btn sm" disabled>Previous</button><button type="button" class="btn sm" disabled>Next</button></div></div>
        </div>
        <aside class="col-side">
          <section class="blk"><header class="blk-h"><h2>By department</h2></header>
            <ul class="hbars">${D.depts.map((d) => `<li><span>${d.n}</span><svg viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true"><rect width="${(d.c / max) * 100}" height="8" class="s-p"/></svg><b>${d.c}</b></li>`).join("")}</ul></section>
          <section class="blk"><header class="blk-h"><h2>Recently joined</h2></header>
            <ul class="exc">${D.people.filter((p) => p.hired >= "2026-06").map((p) => `<li><span class="av">${p.ini}</span><div><b>${p.n}</b><p>${p.pos} · ${p.type}</p></div></li>`).join("")}</ul></section>
          <p class="note">Government numbers (TIN, SSS, PhilHealth, Pag-IBIG) are encrypted. Revealing one asks for a reason and is written to the audit log.</p>
        </aside>
      </div>`;
  }

  // ---------------------------------------------------------------------------------------------------------------- approvals
  function detail(a) {
    return `<article class="det" data-row>
      <p class="kicker">${KIND[a.kind]} request</p>
      <h2 class="det-h">${a.what}</h2>
      <p class="det-who"><span class="av">${a.ini}</span><span><b>${a.who}</b><small>${(D.people.find((p) => p.n === a.who) || { pos: "Payroll" }).pos}</small></span></p>
      <dl class="dl"><div><dt>When</dt><dd>${a.when}</dd></div><div><dt>Reason given</dt><dd>${a.note}</dd></div><div><dt>Decision due</dt><dd><span class="sla ${slaClass(a)}">${a.sla}</span></dd></div></dl>
      <div class="meter ${slaClass(a)}"><svg viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true"><rect width="100" height="6" class="trk"/><rect width="${a.slaPct}" height="6" class="fil"/></svg><span>${a.slaPct}% of the response time used</span></div>
      ${a.kind === "leave" ? `<p class="note">Balance after approval: Vacation 5.5 of 15 days. Nobody else on the team is away on these dates.</p>` : ""}
      ${a.kind === "payroll" ? `<p class="note warn">You prepared this run, so another approver must approve it.</p>` : ""}
      <ol class="trail"><li><time>Submitted</time>${a.who}</li><li><time>Routed</time>to you as their manager</li><li class="pend"><time>Pending</time>your decision</li></ol>
      <div class="row-btns"><button type="button" class="btn pri" data-act="approve" ${a.kind === "payroll" ? "disabled" : ""}>Approve</button><button type="button" class="btn" data-open="decline">Decline…</button></div>
      <span class="ap-state" aria-live="polite"></span>
    </article>`;
  }
  function approvals() {
    const kinds = ["all", "leave", "overtime", "correction", "payroll"];
    const n = (k) => (k === "all" ? D.approvals.length : D.approvals.filter((a) => a.kind === k).length);
    return `
      <section class="lede tight"><p class="kicker">Inbox</p><h1 class="hl sm">Approvals</h1><p class="deck">Six requests, oldest deadline first. One has passed its deadline and was escalated to you.</p></section>
      <div class="split" data-scope>
        <div class="split-l">
          <div class="chips" data-filters role="group" aria-label="Filter by kind">${kinds.map((k, i) => `<button type="button" class="chip ${i ? "" : "on"}" data-filter="${k}" aria-pressed="${!i}">${k === "all" ? "All" : KIND[k]} <span>${n(k)}</span></button>`).join("")}</div>
          <ul class="inbox">${[...D.approvals].sort((a, b) => b.slaPct - a.slaPct).map((a, i) => `<li data-kind="${a.kind}"><button type="button" class="ib-row ${i ? "" : "on"}" data-pick="${a.id}">
            <span class="av">${a.ini}</span><span class="ib-b"><b>${a.who}</b><span>${a.what}</span><small>${a.when}</small></span><span class="sla ${slaClass(a)}">${a.sla}</span></button></li>`).join("")}</ul>
        </div>
        <div class="split-r" data-detail>${detail([...D.approvals].sort((a, b) => b.slaPct - a.slaPct)[0])}</div>
      </div>
      <div class="sheet" data-sheet="decline" role="dialog" aria-modal="true" aria-labelledby="dec-h"><div class="dlg" data-row>
        <h2 id="dec-h">Decline this request?</h2><p class="muted">The requester sees your reason. It is kept with the request in the audit log.</p>
        <label class="fl"><span>Reason <em>required</em></span><textarea rows="3">Coverage is short that week; please pick other dates.</textarea></label>
        <div class="row-btns end"><button type="button" class="btn" data-close>Cancel</button><button type="button" class="btn danger" data-act="decline">Decline request</button></div>
      </div></div>`;
  }

  // ---------------------------------------------------------------------------------------------------------------- payroll
  function payroll() {
    const r = D.run, cur = r.stages.indexOf(r.state);
    return `
      <div class="banner warn" role="note">${I("alert", 18)}<p><b>Rules unverified — not for production pay.</b> This run uses Country Pack PH 2026.2, which a payroll specialist has not verified yet.</p></div>
      <section class="lede tight run-lede">
        <div><p class="kicker">Pay run · ${r.group}</p><h1 class="hl sm">${r.code}</h1><p class="deck">${r.period} · ${r.people} people · pays ${r.pay}</p></div>
        <div class="row-btns"><button type="button" class="btn" data-toast="Recompute queued · 14 people">${I("refresh", 16)}Recompute</button><button type="button" class="btn" data-open="lock">${I("lock", 16)}Lock run</button><button type="button" class="btn pri" data-toast="Marked reviewed · waiting for an approver">Mark reviewed</button></div>
      </section>
      <ol class="steps" aria-label="Run stages">${r.stages.map((s, i) => `<li class="${i < cur ? "done" : i === cur ? "cur" : ""}" ${i === cur ? 'aria-current="step"' : ""}><span class="st-n">${i < cur ? I("check", 14, 2.4) : i + 1}</span><span class="st-l">${s[0].toUpperCase() + s.slice(1)}</span></li>`).join("")}</ol>
      <section class="figs three" aria-label="Run totals">
        <div class="fig"><span class="fig-l">Gross pay</span><span class="fig-n">₱${r.gross}</span></div>
        <div class="fig"><span class="fig-l">Deductions</span><span class="fig-n">₱${r.ded}</span></div>
        <div class="fig"><span class="fig-l">Net pay</span><span class="fig-n acc">₱${r.net}</span><span class="fig-f"><span class="delta up">${r.delta}</span> vs ₱${r.prev} last run</span></div>
      </section>
      <div class="cols">
        <div class="col-main">
          <section class="blk"><header class="blk-h"><h2>Lines</h2><span class="blk-m">5 of 14 shown · flagged first</span></header>
            <div class="tbl-wrap"><table class="tbl">
              <thead><tr><th><button type="button" data-sort>Employee ${I("sort", 12)}</button></th><th class="num"><button type="button" data-sort>Gross ${I("sort", 12)}</button></th><th class="num"><button type="button" data-sort>Deductions ${I("sort", 12)}</button></th><th class="num"><button type="button" data-sort>Net ${I("sort", 12)}</button></th><th>Note</th></tr></thead>
              <tbody>${r.lines.map((l) => `<tr><td data-label="Employee"><b>${l.n}</b></td><td data-label="Gross" class="num">₱${l.g}</td><td data-label="Deductions" class="num">₱${l.d}</td><td data-label="Net" class="num"><b>₱${l.net}</b></td><td data-label="Note">${l.flag ? `<span class="tag ${l.flag.startsWith("OT") ? "overtime" : l.flag.startsWith("Leave") ? "leave" : "correction"}">${l.flag}</span>` : `<span class="muted">—</span>`}</td></tr>`).join("")}</tbody>
              <tfoot><tr><td>Total (14)</td><td class="num">₱${r.gross}</td><td class="num">₱${r.ded}</td><td class="num">₱${r.net}</td><td></td></tr></tfoot>
            </table></div>
          </section>
        </div>
        <aside class="col-side">
          <section class="blk sod"><p class="kicker">Separation of duties</p><p class="sod-t">You prepared this run, so another approver must approve it.</p>
            <ol class="trail"><li><time>Prepared</time>${r.preparedBy}</li><li><time>Computed</time>${r.computedBy} · 10:15</li><li class="pend"><time>Review</time>waiting</li><li class="pend"><time>Approve</time>any approver except you</li></ol></section>
          <section class="blk"><header class="blk-h"><h2>Earlier runs</h2></header>
            <table class="tbl mini"><tbody>${D.runHistory.map((h) => `<tr><td><b>${h.code}</b><small>${h.period}</small></td><td class="num">₱${h.net}</td><td><span class="st active">${h.state}</span></td></tr>`).join("")}</tbody></table></section>
        </aside>
      </div>
      <div class="sheet" data-sheet="lock" role="dialog" aria-modal="true" aria-labelledby="lock-h"><div class="dlg">
        <h2 id="lock-h">Lock ${r.code}?</h2>
        <p>A locked run is <b>permanent</b>: no line can be changed, recomputed or deleted. Corrections go into a later run as adjustments.</p>
        <p class="note warn">This run is still <b>computed</b>. It must be reviewed and approved by someone other than you before it can be locked.</p>
        <div class="row-btns end"><button type="button" class="btn" data-close>Cancel</button><button type="button" class="btn pri" disabled>Lock run</button></div>
      </div></div>`;
  }

  // ---------------------------------------------------------------------------------------------------------------- states
  function states() {
    return `
      <section class="lede tight"><p class="kicker">Specimens</p><h1 class="hl sm">Interface states</h1><p class="deck">How the ledger reads when there is nothing, when it is waiting, when something fails and when it works.</p></section>
      <div class="specs">
        <section class="blk spec"><p class="kicker">Empty</p>
          <div class="empty">${I("inbox", 34, 1.4)}<h3>Nothing waits on you</h3><p>New leave, overtime and correction requests from your team appear here.</p><button type="button" class="btn" data-go="people">View your team</button></div></section>
        <section class="blk spec"><p class="kicker">Loading</p>
          <div class="ld"><div class="ld-real"><p class="fig-n">₱384,131.60</p><p class="muted">Net pay · SM-2026-11B</p><p>14 people · computed 10:15</p></div>
            <div class="ld-skel" aria-hidden="true"><i class="sk w60 tall"></i><i class="sk w40"></i><i class="sk w80"></i></div></div>
          <button type="button" class="btn sm" data-reload>${I("refresh", 14)}Show loading</button></section>
        <section class="blk spec"><p class="kicker">Error</p>
          <div class="banner err" role="alert">${I("alert", 18)}<p><b>The pay run could not be loaded.</b> The server did not answer in time. Nothing was changed. <span class="mono">ref 7f3a-21</span></p></div>
          <button type="button" class="btn" data-toast="Retrying…">${I("refresh", 16)}Try again</button></section>
        <section class="blk spec"><p class="kicker">Success</p>
          <div class="done-box">${I("check", 26, 2.2)}<div><h3>Leave approved</h3><p>Juan dela Cruz is notified. Vacation balance is now 5.5 days.</p></div></div>
          <button type="button" class="btn sm" data-toast="Approved · the requester is notified">Show toast</button></section>
        <section class="blk spec wide"><p class="kicker">Form with errors</p>
          <form class="form" novalidate>
            <div class="banner err" role="alert">${I("alert", 18)}<p>Two fields need attention before this request can be sent.</p></div>
            <div class="form-g">
              <label class="fl"><span>Leave type</span><select><option>Vacation</option><option>Sick</option></select></label>
              <label class="fl bad"><span>First day</span><input value="2026-11-31" aria-invalid="true" aria-describedby="e1"><small id="e1">November has 30 days. Choose a real date.</small></label>
              <label class="fl"><span>Last day</span><input value="2026-11-26"></label>
              <label class="fl bad full"><span>Reason <em>required</em></span><textarea rows="2" aria-invalid="true" aria-describedby="e2"></textarea><small id="e2">Tell your manager why, in a few words.</small></label>
            </div>
            <div class="row-btns"><button type="button" class="btn pri" data-toast="Fix the two fields first">Send request</button><button type="button" class="btn">Save draft</button></div>
          </form></section>
        <section class="blk spec"><p class="kicker">Banners</p>
          <div class="banner info" role="note">${I("eye", 18)}<p>Revealing a TIN is logged with your reason.</p></div>
          <div class="banner warn" role="note">${I("alert", 18)}<p>Rules unverified — not for production pay.</p></div>
          <div class="banner ok" role="status">${I("check", 18)}<p>Audit chain verified at 02:00 · unbroken.</p></div></section>
      </div>`;
  }

  window.CONCEPT = {
    num: "01", name: "Ledger", tag: "Editorial · annual-report light",
    desc: "A people ledger read like an annual report: a masthead, section navigation across the top, serif figures, hairline rules and footnotes instead of boxes. Night edition for dark.",
    swatches: ["#FBF8F3", "#1C1A17", "#1F5C4A", "#A4481F", "#E8E1D5"],
    shell, screens: { overview, people, approvals, payroll, states },
    onPick(id, root) { const a = D.approvals.find((x) => String(x.id) === id); root.querySelector("[data-detail]").innerHTML = detail(a); },
    init(root) {
      root.addEventListener("click", (e) => { if (e.target.closest("[data-sheet] [data-act]")) setTimeout(() => root.querySelectorAll("[data-sheet].open").forEach((s) => s.classList.remove("open")), 150); });
    },
  };
})();
