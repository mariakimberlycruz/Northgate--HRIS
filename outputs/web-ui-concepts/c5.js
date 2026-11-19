// Concept 05 · Quiet Inspector — minimal grayscale SaaS, one indigo accent, a persistent right-hand inspector for whatever is selected.
(function () {
  const D = window.D, I = window.I;
  const slug = (s) => s.toLowerCase().replace(/[^a-z]+/g, "-");
  const peso = (s) => `₱${s}`;
  const av = (ini, big) => `<span class="av${big ? " av-lg" : ""}" aria-hidden="true">${ini}</span>`;
  const kbd = (k) => `<kbd>${k}</kbd>`;
  const KIND = { leave: "Leave", overtime: "Overtime", correction: "Correction", payroll: "Payroll" };
  const sla = (a) => (a.slaPct >= 100 ? "bad" : a.slaPct >= 60 ? "warn" : "ok");
  const statusDot = (s) => `<span class="st st-${slug(s)}"><i></i>${s}</span>`;

  // ---------- charts (class-based SVG so both themes restyle them) ----------
  function area(vals, labels) {
    const W = 600, H = 150, mn = Math.min(...vals) * 0.985, mx = Math.max(...vals) * 1.005;
    const pts = vals.map((v, i) => [(i * W) / (vals.length - 1), H - ((v - mn) / (mx - mn)) * (H - 14) - 4]);
    const d = pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join("");
    const last = pts[pts.length - 1];
    return `<div class="chart"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" class="ch-area" role="img" aria-label="Net pay by period, in thousands of pesos: ${vals.map((v, i) => `${labels[i]} ${v}`).join(", ")}">
      <line class="g" x1="0" x2="${W}" y1="${H * 0.25}" y2="${H * 0.25}"/><line class="g" x1="0" x2="${W}" y1="${H * 0.55}" y2="${H * 0.55}"/><line class="g" x1="0" x2="${W}" y1="${H * 0.85}" y2="${H * 0.85}"/>
      <path class="ar" d="${d}L${W},${H}L0,${H}Z"/><path class="ln" d="${d}" vector-effect="non-scaling-stroke"/>
      <circle class="dt" cx="${last[0] - 4}" cy="${last[1]}" r="4" vector-effect="non-scaling-stroke"/></svg>
      <div class="axis">${labels.map((l) => `<span>${l}</span>`).join("")}</div></div>`;
  }
  function bars(vals, labels) {
    const W = 360, H = 110, gap = 8, bw = (W - gap * (vals.length - 1)) / vals.length, mx = Math.max(...vals);
    return `<div class="chart"><svg viewBox="0 0 ${W} ${H}" class="ch-bars" role="img" aria-label="Headcount over 12 months: ${vals.join(", ")}">${vals
      .map((v, i) => { const h = (v / mx) * (H - 6); return `<rect class="b${i === vals.length - 1 ? " hi" : ""}" x="${(i * (bw + gap)).toFixed(1)}" y="${(H - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}" rx="3"/>`; })
      .join("")}</svg><div class="axis">${labels.map((l) => `<span>${l}</span>`).join("")}</div></div>`;
  }
  function stack(parts) {
    const tot = parts.reduce((a, p) => a + p[1], 0); let x = 0;
    return `<svg viewBox="0 0 100 8" preserveAspectRatio="none" class="ch-stack" role="img" aria-label="${parts.map((p) => `${p[1]} ${p[0]}`).join(", ")}">${parts
      .map(([n, v, c]) => { const w = (v / tot) * 100; const r = `<rect class="${c}" x="${x.toFixed(2)}" y="0" width="${Math.max(0, w - 0.6).toFixed(2)}" height="8" rx="1.5"/>`; x += w; return r; })
      .join("")}</svg>`;
  }

  // ---------- inspectors ----------
  function inspToday() {
    const c = D.clock, r = D.run;
    return `<section class="ib">
        <div class="ib-h"><h3>Time clock</h3><span class="live"><i></i>Clocked in</span></div>
        <div class="clock"><div><div class="clock-big">${c.worked}</div><div class="sub">since ${c.since} · shift ${c.shift}</div></div>
        <svg viewBox="0 0 44 44" class="ring" aria-hidden="true"><circle class="rt" cx="22" cy="22" r="18"/><circle class="rv" cx="22" cy="22" r="18" stroke-dasharray="52.8 113.1" transform="rotate(-90 22 22)"/></svg></div>
        <div class="sub">${c.location}</div>
        <div class="row-btns"><button type="button" class="btn primary" data-toast="Clocked out at 12:08 · server time">Clock out</button><button type="button" class="btn" data-toast="Correction request opened">Request correction</button></div>
      </section>
      <section class="ib">
        <div class="ib-h"><h3>Next pay run</h3><span class="pill">Computed</span></div>
        <dl class="kv"><dt>Run</dt><dd class="mono">${r.code}</dd><dt>Period</dt><dd>${r.period}</dd><dt>Pay date</dt><dd>${r.pay}</dd><dt>Net</dt><dd class="num">${peso(r.net)}</dd></dl>
        <ol class="mini-step" aria-label="Run stage: computed">${r.stages.map((s, i) => `<li class="${i < 1 ? "done" : i === 1 ? "cur" : ""}" title="${s}"></li>`).join("")}</ol>
        <button type="button" class="btn ghost w" data-go="payroll">Open run ${I("chev", 14)}</button>
      </section>
      <section class="ib">
        <div class="ib-h"><h3>Away soon</h3><span class="sub">next 14 days</span></div>
        <ul class="plain list-s">${D.leaveCal.map((l) => `<li>${av(l.ini)}<div><div>${l.who}</div><div class="sub">${l.type} · ${l.from === l.to ? `${l.from} Nov` : `${l.from}–${l.to} Nov`}</div></div></li>`).join("")}</ul>
      </section>
      <section class="ib">
        <div class="ib-h"><h3>Shortcuts</h3></div>
        <ul class="plain keys"><li><span>Search or run a command</span>${kbd("Ctrl")}${kbd("K")}</li><li><span>Collapse sidebar</span>${kbd("[")}</li><li><span>Approve selected</span>${kbd("A")}</li><li><span>Close panels</span>${kbd("Esc")}</li></ul>
      </section>`;
  }
  function inspPerson(id) {
    const p = D.people.find((x) => x.id === id) || D.people[0];
    const yrs = Math.max(0, 2026 - Number(p.hired.slice(0, 4)));
    return `<section class="ib ib-hero">${av(p.ini, true)}<div><h3 class="h-name">${p.n}</h3><div class="sub">${p.pos} · ${p.dept}</div><div class="hero-st">${statusDot(p.status)}</div></div></section>
      <section class="ib"><dl class="kv"><dt>Employee ID</dt><dd class="mono">${p.id}</dd><dt>Manager</dt><dd>${p.mgr}</dd><dt>Employment</dt><dd>${p.type}</dd><dt>Location</dt><dd>${p.loc}</dd><dt>Hired</dt><dd>${p.hired} · ${yrs ? `${yrs} yr${yrs > 1 ? "s" : ""}` : "this year"}</dd></dl></section>
      <section class="ib"><div class="ib-h"><h3>Government IDs</h3>${I("lock", 14)}</div>
        <dl class="kv"><dt>TIN</dt><dd class="mono masked">•••-•••-${p.id.slice(-3)}</dd><dt>SSS</dt><dd class="mono masked">••-•••••${p.id.slice(-2)}-•</dd></dl>
        <button type="button" class="btn ghost w" data-toast="Reveal needs a reason · every read is logged">${I("eye", 14)} Reveal with reason</button></section>
      <section class="ib"><div class="ib-h"><h3>Leave balance</h3></div>${D.leave.map((l) => `<div class="bal"><span>${l.type}</span><span class="num">${l.bal} / ${l.of}</span><svg viewBox="0 0 100 4" preserveAspectRatio="none" class="balbar" aria-hidden="true"><rect class="t" width="100" height="4" rx="2"/><rect class="v" width="${(l.bal / l.of) * 100}" height="4" rx="2"/></svg></div>`).join("")}</section>
      <div class="row-btns"><button type="button" class="btn primary" data-toast="Profile opened">Open profile</button><button type="button" class="btn" data-toast="Certificate of employment drafted">Draft COE</button></div>`;
  }
  function inspApproval(id) {
    const a = D.approvals.find((x) => String(x.id) === String(id)) || D.approvals[0];
    return `<div class="det" data-row>
      <section class="ib ib-hero">${av(a.ini, true)}<div><h3 class="h-name">${a.who}</h3><div class="sub">${KIND[a.kind]} request</div></div></section>
      <section class="ib"><dl class="kv"><dt>Request</dt><dd>${a.what}</dd><dt>When</dt><dd>${a.when}</dd><dt>Note</dt><dd>“${a.note}”</dd><dt>Response due</dt><dd><span class="sla sla-${sla(a)}">${a.sla}</span></dd></dl>
        <svg viewBox="0 0 100 4" preserveAspectRatio="none" class="slabar sla-${sla(a)}" aria-hidden="true"><rect class="t" width="100" height="4" rx="2"/><rect class="v" width="${Math.min(100, a.slaPct)}" height="4" rx="2"/></svg></section>
      <section class="ib"><div class="ib-h"><h3>Trail</h3></div><ol class="trail"><li><b>Submitted</b> by ${a.who}<span class="sub">${a.when.split(",")[0]}</span></li><li><b>Routed</b> to Maria Santos (manager)<span class="sub">rule: direct manager</span></li>${a.slaPct >= 100 ? `<li class="bad"><b>Escalated</b> past its due time<span class="sub">to HR</span></li>` : ""}<li class="pending"><b>Waiting</b> for your decision</li></ol></section>
      ${a.kind === "payroll" ? `<p class="note">${I("shield", 14)} You did not prepare this run, so you may approve it.</p>` : ""}
      <div class="row-btns sticky-acts"><button type="button" class="btn primary" data-act="approve">${I("check", 14)} Approve ${kbd("A")}</button><button type="button" class="btn" data-open="decline">Decline…</button></div>
      <p class="done-msg" role="status"></p></div>`;
  }
  function inspLine(i) {
    const l = D.run.lines[Number(i) || 0];
    return `<section class="ib ib-hero">${av(l.n.split(" ").map((w) => w[0]).join("").slice(0, 2))}<div><h3 class="h-name">${l.n}</h3><div class="sub">${D.run.code} · ${D.run.period}</div></div></section>
      <section class="ib"><div class="ib-h"><h3>Pay line</h3>${l.flag ? `<span class="pill warn">${l.flag}</span>` : `<span class="pill">No flags</span>`}</div>
        <dl class="kv"><dt>Gross</dt><dd class="num">${peso(l.g)}</dd><dt>Deductions</dt><dd class="num">− ${peso(l.d)}</dd><dt class="strong">Net pay</dt><dd class="num strong">${peso(l.net)}</dd></dl></section>
      <section class="ib"><p class="note warn">${I("alert", 14)} Statutory deductions come from the Country Pack, which is unverified. Not for production pay.</p></section>
      <div class="row-btns"><button type="button" class="btn" data-toast="Draft payslip opened (watermarked DRAFT)">Preview payslip</button><button type="button" class="btn ghost" data-toast="Line recomputed · no change">Recompute line</button></div>`;
  }
  function inspStates() {
    return `<section class="ib"><div class="ib-h"><h3>About this page</h3></div><p class="sub">Every list and form in the app uses these same states, so people learn them once.</p></section>
      <section class="ib"><ul class="plain list-s legend"><li><span class="st st-active"><i></i></span><div>Success, active, present</div></li><li><span class="st st-on-leave"><i></i></span><div>Waiting, on leave, due soon</div></li><li><span class="st st-absent"><i></i></span><div>Error, absent, escalated</div></li><li><span class="st st-onboarding"><i></i></span><div>Information, onboarding</div></li></ul></section>
      <section class="ib"><button type="button" class="btn w" data-reload>${I("refresh", 14)} Show loading skeletons</button></section>`;
  }
  const INSP = { overview: ["Today", inspToday], people: ["Person", () => inspPerson("E-0002")], approvals: ["Request", () => inspApproval(3)], payroll: ["Pay line", () => inspLine(0)], states: ["States", inspStates] };

  // ---------- screens ----------
  const pageHead = (title, sub, actions = "") => `<div class="ph"><div><h1>${title}</h1><p class="sub">${sub}</p></div><div class="ph-a">${actions}</div></div>`;

  function overview() {
    const k = D.kpi;
    const tiles = [
      ["Headcount", k.headcount, `seats ${k.seats}`, D.headcount12, ""],
      ["Present today", `${k.present}<small>/${k.headcount}</small>`, `${k.onLeave} on leave · ${k.absent} absent`, null, ""],
      ["Pending approvals", k.pending, "1 escalated", null, "warn"],
      ["Attendance exceptions", k.exceptions, "since Monday", null, ""],
    ];
    return `${pageHead(`Good morning, ${D.me.first}`, `${D.today} · ${D.company}`, `<button type="button" class="btn" data-reload>${I("refresh", 14)} Refresh</button><button type="button" class="btn primary" data-go="payroll">Review pay run</button>`)}
      <div class="kpis">${tiles.map(([l, v, s, sp, t]) => `<div class="kpi skl"><div class="kpi-l">${l}</div><div class="kpi-v">${v}</div><div class="kpi-s ${t}">${s}</div></div>`).join("")}</div>
      <div class="grid2">
        <section class="card skl"><div class="card-h"><div><h2>Net pay by period</h2><p class="sub">thousands of pesos · last 6 cutoffs</p></div><div class="seg" role="group" aria-label="Range"><button type="button" class="on" data-seg>6 cutoffs</button><button type="button" data-seg>12</button><button type="button" data-seg>YTD</button></div></div>
          <div class="big-num num">${peso(D.run.net)} <span class="delta up">${D.run.delta}</span></div>${area(D.netTrend.map((x) => x.v), D.netTrend.map((x) => x.p))}</section>
        <section class="card skl"><div class="card-h"><div><h2>Attendance today</h2><p class="sub">${D.today.split(",")[0]} · 14 people</p></div></div>
          ${stack([["present", k.present, "s-ok"], ["on leave", k.onLeave, "s-warn"], ["absent", k.absent, "s-bad"]])}
          <ul class="plain legend-row"><li><i class="lg s-ok"></i>${k.present} present</li><li><i class="lg s-warn"></i>${k.onLeave} on leave</li><li><i class="lg s-bad"></i>${k.absent} absent</li></ul>
          <div class="card-h mt"><div><h2>Headcount</h2><p class="sub">12 months</p></div><span class="delta up">+4</span></div>${bars(D.headcount12, ["D", "J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N"])}</section>
      </div>
      <div class="grid3">
        <section class="card skl"><div class="card-h"><h2>Needs your decision</h2><button type="button" class="link" data-go="approvals">All ${k.pending} ${I("chev", 12)}</button></div>
          <ul class="plain rows">${D.approvals.slice(0, 4).map((a) => `<li class="r" data-row>${av(a.ini)}<div class="r-m"><div class="r-t">${a.who}</div><div class="sub">${a.what}</div><div class="sub"><span class="sla sla-${sla(a)}">${a.sla}</span></div></div>
            <div class="r-a"><button type="button" class="ic-btn ok" data-act="approve" aria-label="Approve ${a.who}">${I("check", 15)}</button><button type="button" class="ic-btn" data-act="decline" aria-label="Decline ${a.who}">${I("x", 15)}</button></div><span class="r-done"></span></li>`).join("")}</ul></section>
        <section class="card skl"><div class="card-h"><h2>Exceptions</h2><button type="button" class="link" data-go="people">Attendance ${I("chev", 12)}</button></div>
          <ul class="plain rows">${D.exceptions.map((e) => `<li class="r"><span class="st st-${/Missing/.test(e.what) ? "absent" : "on-leave"}"><i></i></span><div class="r-m"><div class="r-t">${e.who}</div><div class="sub">${e.what} · ${e.day}</div></div><button type="button" class="btn sm" data-toast="Reminder sent to ${e.who}">Remind</button></li>`).join("")}</ul></section>
        <section class="card skl"><div class="card-h"><h2>Activity</h2><span class="chain">${I("shield", 12)} audit chain unbroken</span></div>
          <ol class="plain feed">${D.audit.map((e) => `<li><time>${e.t}</time><div><b>${e.who}</b> ${e.act.charAt(0).toLowerCase() + e.act.slice(1)} <span class="mono">${e.obj}</span></div></li>`).join("")}</ol></section>
      </div>`;
  }

  function people() {
    const counts = (s) => D.people.filter((p) => p.status === s).length;
    return `${pageHead("People", `${D.people.length} people · ${D.depts.length} departments`, `<button type="button" class="btn" data-toast="Import template downloaded">${I("upload", 14)} Import</button><button type="button" class="btn primary" data-toast="New person form opened">${I("plus", 14)} Add person</button>`)}
      <div data-scope>
      <div class="toolbar">
        <label class="search">${I("search", 15)}<span class="sr-only">Search people</span><input type="search" placeholder="Search name, ID, position…" data-search></label>
        <div class="chips" data-filters role="group" aria-label="Status">${[["all", "All", D.people.length], ["active", "Active", counts("Active")], ["on-leave", "On leave", counts("On leave")], ["absent", "Absent", counts("Absent")], ["onboarding", "Onboarding", counts("Onboarding")]]
          .map(([v, l, n], i) => `<button type="button" class="chip${i ? "" : " on"}" data-filter="${v}" aria-pressed="${!i}">${l}<span>${n}</span></button>`).join("")}</div>
        <button type="button" class="btn ghost" data-toast="Saved view: Head office, regular">${I("filter", 14)} View</button>
      </div>
      <div class="bulk" data-bulk><span><b data-selcount>0</b> selected</span><button type="button" class="btn sm" data-toast="Export queued · the download is logged">${I("download", 13)} Export</button><button type="button" class="btn sm" data-toast="Notice drafted (not sent)">Send notice</button><button type="button" class="btn sm" data-toast="Choose a new manager">Change manager</button></div>
      <div class="tbl-wrap card"><table class="tbl ppl">
        <thead><tr><th class="cb"><input type="checkbox" data-check-all aria-label="Select all"></th><th><button type="button" data-sort>Name ${I("sort", 12)}</button></th><th><button type="button" data-sort>Position ${I("sort", 12)}</button></th><th><button type="button" data-sort>Department ${I("sort", 12)}</button></th><th class="hide-t"><button type="button" data-sort>Type ${I("sort", 12)}</button></th><th><button type="button" data-sort>Status ${I("sort", 12)}</button></th><th class="hide-t"><button type="button" data-sort>Hired ${I("sort", 12)}</button></th><th class="act"><span class="sr-only">Actions</span></th></tr></thead>
        <tbody>${D.people.map((p, i) => `<tr data-row data-kind="${slug(p.status)}" data-pick="${p.id}" class="${p.id === "E-0002" ? "on" : ""}">
          <td class="cb"><input type="checkbox" data-check aria-label="Select ${p.n}"></td>
          <td data-v="${p.n}"><div class="who">${av(p.ini)}<div><div class="nm">${p.n}</div><div class="sub mono">${p.id}</div></div></div></td>
          <td>${p.pos}</td><td>${p.dept}</td><td class="hide-t">${p.type}</td><td data-v="${p.status}">${statusDot(p.status)}</td><td class="hide-t num">${p.hired}</td>
          <td class="act"><details class="menu"><summary aria-label="Actions for ${p.n}">${I("more", 16)}</summary><div class="menu-p"><button type="button" data-toast="Profile opened">Open profile</button><button type="button" data-toast="Edit form opened">Edit</button><button type="button" data-toast="Record exported · logged">Export record</button><button type="button" class="danger" data-toast="Separation checklist started">Start separation</button></div></details></td></tr>`).join("")}</tbody></table>
        <div class="tfoot"><span class="sub">Showing 1–${D.people.length} of ${D.people.length}</span><label class="rpp">Rows <select><option>25</option><option>50</option><option>100</option></select></label><div class="pager"><button type="button" class="ic-btn" disabled aria-label="Previous page">${I("back", 14)}</button><button type="button" class="ic-btn" disabled aria-label="Next page">${I("chev", 14)}</button></div></div>
      </div></div>`;
  }

  function approvals() {
    const n = (k) => D.approvals.filter((a) => a.kind === k).length;
    return `${pageHead("Approvals", "Requests waiting for you, oldest due first", `<button type="button" class="btn" data-toast="Delegation set for 24–26 Nov">Delegate…</button>`)}
      <div data-scope>
      <div class="toolbar"><div class="chips" data-filters role="group" aria-label="Kind">${[["all", "All", D.approvals.length], ["leave", "Leave", n("leave")], ["overtime", "Overtime", n("overtime")], ["correction", "Correction", n("correction")], ["payroll", "Payroll", n("payroll")]]
        .map(([v, l, c], i) => `<button type="button" class="chip${i ? "" : " on"}" data-filter="${v}" aria-pressed="${!i}">${l}<span>${c}</span></button>`).join("")}</div>
        <span class="sub hint">${kbd("J")} ${kbd("K")} move · ${kbd("A")} approve</span></div>
      <div class="card"><ul class="plain alist">${D.approvals.slice().sort((a, b) => b.slaPct - a.slaPct).map((a) => `<li class="ar-row${a.id === 3 ? " on" : ""}" data-row data-kind="${a.kind}" data-pick="${a.id}" tabindex="0">
          ${av(a.ini)}<div class="r-m"><div class="r-t">${a.who} <span class="tag">${KIND[a.kind]}</span></div><div class="sub">${a.what} · ${a.when}</div></div>
          <div class="slacol"><span class="sla sla-${sla(a)}">${a.sla}</span><svg viewBox="0 0 100 4" preserveAspectRatio="none" class="slabar sla-${sla(a)}" aria-hidden="true"><rect class="t" width="100" height="4" rx="2"/><rect class="v" width="${Math.min(100, a.slaPct)}" height="4" rx="2"/></svg></div>
          <div class="r-a"><button type="button" class="ic-btn ok" data-act="approve" aria-label="Approve ${a.who}">${I("check", 15)}</button><button type="button" class="ic-btn" data-act="decline" aria-label="Decline ${a.who}">${I("x", 15)}</button></div><span class="r-done"></span></li>`).join("")}</ul></div></div>
      <div class="sheet" data-sheet="decline"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="dcl-t"><h2 id="dcl-t">Decline this request?</h2><p class="sub">The requester sees your reason. It is kept in the request's history.</p>
        <label class="fld"><span>Reason</span><textarea rows="3" placeholder="e.g. Overlaps the month-end close; please move to 1 Dec"></textarea></label>
        <div class="row-btns end"><button type="button" class="btn" data-close>Cancel</button><button type="button" class="btn danger-solid" data-act="decline" data-dismiss>Decline request</button></div></div></div>`;
  }

  function payroll() {
    const r = D.run, cur = r.stages.indexOf(r.state);
    return `${pageHead(`${r.code}`, `${r.group} · ${r.period} · pays ${r.pay}`, `<button type="button" class="btn" data-toast="Run recomputed · no change">${I("refresh", 14)} Recompute</button><button type="button" class="btn" data-toast="Marked reviewed">Mark reviewed</button><button type="button" class="btn primary" data-open="lock">${I("lock", 14)} Lock run</button>`)}
      <div class="banner warn" role="note">${I("alert", 16)}<div><b>Rules unverified — not for production pay.</b> The PH Country Pack has not been checked by a payroll specialist. Amounts here are for testing.</div></div>
      <ol class="stepper" aria-label="Run stages">${r.stages.map((s, i) => `<li class="${i < cur ? "done" : i === cur ? "cur" : ""}"${i === cur ? ' aria-current="step"' : ""}><span class="sd">${i < cur ? I("check", 12, 2.5) : i + 1}</span><span class="sl">${s}</span></li>`).join("")}</ol>
      <div class="kpis k3">
        <div class="kpi"><div class="kpi-l">Gross</div><div class="kpi-v num">${peso(r.gross)}</div><div class="kpi-s">${r.people} people</div></div>
        <div class="kpi"><div class="kpi-l">Deductions</div><div class="kpi-v num">${peso(r.ded)}</div><div class="kpi-s">statutory + loans</div></div>
        <div class="kpi"><div class="kpi-l">Net pay</div><div class="kpi-v num">${peso(r.net)}</div><div class="kpi-s"><span class="delta up">${r.delta}</span> vs ${peso(r.prev)}</div></div>
      </div>
      <p class="note">${I("shield", 14)} <span><b>Separation of duties.</b> You prepared this run, so another approver must approve it. Computed by ${r.computedBy}.</span></p>
      <section class="card"><div class="card-h"><div><h2>Pay lines</h2><p class="sub">Showing ${r.lines.length} of ${r.people} · flagged first</p></div><label class="search sm">${I("search", 14)}<span class="sr-only">Search lines</span><input type="search" placeholder="Filter lines" data-search></label></div>
        <div class="tbl-wrap" data-scope><table class="tbl lines"><thead><tr><th><button type="button" data-sort>Employee ${I("sort", 12)}</button></th><th class="r"><button type="button" data-sort>Gross ${I("sort", 12)}</button></th><th class="r"><button type="button" data-sort>Deductions ${I("sort", 12)}</button></th><th class="r"><button type="button" data-sort>Net ${I("sort", 12)}</button></th><th>Flags</th></tr></thead>
        <tbody>${r.lines.map((l, i) => `<tr data-row data-pick="${i}" class="${i ? "" : "on"}"><td>${l.n}</td><td class="r num">${peso(l.g)}</td><td class="r num">${peso(l.d)}</td><td class="r num strong">${peso(l.net)}</td><td>${l.flag ? `<span class="pill warn">${l.flag}</span>` : `<span class="sub">—</span>`}</td></tr>`).join("")}</tbody></table></div></section>
      <section class="card"><div class="card-h"><h2>Previous runs</h2></div><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Run</th><th>Period</th><th class="r">People</th><th class="r">Net</th><th>State</th></tr></thead>
        <tbody>${D.runHistory.map((h) => `<tr><td class="mono">${h.code}</td><td>${h.period}</td><td class="r num">${h.people}</td><td class="r num">${peso(h.net)}</td><td>${statusDot("Posted")}</td></tr>`).join("")}</tbody></table></div></section>
      <div class="sheet" data-sheet="lock"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="lk-t"><div class="m-ic">${I("lock", 20)}</div><h2 id="lk-t">Lock ${r.code}?</h2>
        <p>A locked run is <b>immutable</b>: its amounts, lines and payslips can no longer change. Any correction goes into a later run as an adjustment.</p>
        <p class="note warn">${I("alert", 14)} Rules are unverified, so locking is only allowed in development.</p>
        <label class="ck"><input type="checkbox"> I have checked the totals and flagged lines</label>
        <div class="row-btns end"><button type="button" class="btn" data-close>Cancel</button><button type="button" class="btn primary" data-toast="Lock requested · waiting for a second approver" data-dismiss>Lock run</button></div></div></div>`;
  }

  function states() {
    return `${pageHead("States", "Empty, loading, error, success and validation, as they appear across the app", `<button type="button" class="btn" data-reload>${I("refresh", 14)} Simulate loading</button><button type="button" class="btn primary" data-toast="Saved · changes are in the audit log">Show a toast</button>`)}
      <div class="banners"><div class="banner info" role="note">${I("bell", 16)}<div><b>New:</b> payslips for 1–15 Nov are ready to release.</div></div>
        <div class="banner warn" role="note">${I("alert", 16)}<div><b>Rules unverified.</b> Payroll amounts are for testing only.</div></div>
        <div class="banner err" role="alert">${I("x", 16)}<div><b>Bank file rejected.</b> Line 7 has an invalid account number. <button type="button" class="link" data-toast="Opened line 7">Fix line 7</button></div></div></div>
      <div class="grid2 states">
        <section class="card skl"><div class="empty">${I("inbox", 28, 1.4)}<h2>You're all caught up</h2><p class="sub">No requests are waiting for you. New ones appear here and in your notifications.</p><button type="button" class="btn" data-go="approvals">View history</button></div></section>
        <section class="card"><div class="card-h"><h2>Loading</h2><span class="sub">skeletons keep the layout still</span></div><div class="sk-demo"><div class="sk w60"></div><div class="sk w90"></div><div class="sk w75"></div><div class="sk-row"><div class="sk av-s"></div><div class="sk w50"></div></div><div class="sk-row"><div class="sk av-s"></div><div class="sk w70"></div></div></div></section>
        <section class="card skl"><div class="empty err-st">${I("wifi", 28, 1.4)}<h2>Couldn't load attendance</h2><p class="sub">The server didn't answer in time. Nothing was changed.</p><div class="row-btns"><button type="button" class="btn primary" data-toast="Retrying… loaded">Try again</button><button type="button" class="btn ghost" data-toast="Copied: req 7f3a-91c2">Copy request ID</button></div></div></section>
        <section class="card skl"><div class="empty ok-st"><span class="okmark">${I("check", 26, 2.2)}</span><h2>Leave request sent</h2><p class="sub">Maria Santos will decide by Fri, 20 Nov. You'll get a notification.</p><button type="button" class="btn" data-toast="Request withdrawn">Withdraw</button></div></section>
      </div>
      <section class="card form-card skl"><div class="card-h"><div><h2>File leave</h2><p class="sub">Inline validation, announced to screen readers</p></div></div>
        <form class="form" novalidate>
          <label class="fld"><span>Leave type</span><select><option>Vacation (8.5 days left)</option><option>Sick (6 days left)</option></select></label>
          <label class="fld bad"><span>From</span><input type="text" value="15 Nov 2026" aria-invalid="true" aria-describedby="e-from"><small id="e-from" class="err">${I("alert", 12)} That date is in a locked pay period. Pick 16 Nov or later.</small></label>
          <label class="fld"><span>To</span><input type="text" value="17 Nov 2026"></label>
          <label class="fld bad wide"><span>Reason</span><textarea rows="2" aria-invalid="true" aria-describedby="e-rs"></textarea><small id="e-rs" class="err">${I("alert", 12)} Add a short reason (required for more than 2 days).</small></label>
          <div class="row-btns wide end"><button type="button" class="btn" data-toast="Draft saved">Save draft</button><button type="button" class="btn primary" data-toast="Fix 2 fields first">Submit request</button></div>
        </form></section>`;
  }

  // ---------- shell ----------
  function shell(inner, sid) {
    const groups = [...new Set(D.nav.map((n) => n.group))];
    const [ititle, ifn] = INSP[sid];
    const navItem = (n) => `<li><a href="#" data-go="${["overview", "people", "approvals", "payroll", "states"].includes(n.id) ? n.id : "states"}"${n.id === sid ? ' aria-current="page"' : ""} title="${n.label}">${I(n.icon, 16)}<span class="nl">${n.label}</span>${n.count ? `<span class="cnt">${n.count}</span>` : ""}</a></li>`;
    const pal = [["Go to", D.nav.slice(0, 5).map((n) => [n.label, n.icon, n.id === "time" ? "states" : n.id])], ["People", D.people.slice(0, 3).map((p) => [p.n, "user", "people"])], ["Actions", [["Clock out", "clock", null], ["File leave", "cal", "states"], ["Review pay run SM-2026-11B", "wallet", "payroll"]]]];
    return `<div class="qi">
      <div class="side-wrap" data-sheet="menu"><aside class="side" aria-label="Sidebar">
        <div class="ws"><button type="button" class="ws-btn" data-toast="Switch workspace: Acme Demo Corporation (only one)"><span class="ws-logo">A</span><span class="ws-t"><b>Acme Demo Corporation</b><small>acme-demo</small></span>${I("chev", 13)}</button><button type="button" class="ic-btn col-btn" data-collapse aria-label="Collapse sidebar">${I("sidebar", 16)}</button></div>
        <button type="button" class="side-search" data-open="palette">${I("search", 15)}<span class="nl">Search</span><span class="nl kb">${kbd("Ctrl")}${kbd("K")}</span></button>
        <nav aria-label="Main">${groups.map((g) => `<div class="ng"><div class="ng-t nl">${g}</div><ul class="plain">${D.nav.filter((n) => n.group === g).map(navItem).join("")}</ul></div>`).join("")}
          <div class="ng"><div class="ng-t nl">Favourites</div><ul class="plain fav"><li><a href="#" data-go="payroll">${I("star", 15)}<span class="nl">Run SM-2026-11B</span></a></li><li><a href="#" data-go="people">${I("star", 15)}<span class="nl">Juan dela Cruz</span></a></li></ul></div></nav>
        <div class="me"><span class="av">${D.me.initials}</span><span class="nl me-t"><b>${D.me.name}</b><small>${D.me.title}</small></span><button type="button" class="ic-btn nl-b" data-mode-toggle aria-label="Switch theme">${I("moon", 15)}</button></div>
      </aside></div>
      <div class="main">
        <header class="top">
          <button type="button" class="ic-btn only-p" data-open="menu" aria-label="Open menu">${I("menu", 18)}</button>
          <div class="crumbs"><span class="hide-p">Acme Demo</span><span class="hide-p sep">/</span><b>${D.nav.find((n) => n.id === sid)?.label || "States"}</b></div>
          <span class="badge-rules" title="The Country Pack has not been verified by a payroll specialist">${I("alert", 12)} Rules unverified</span>
          <div class="top-a"><button type="button" class="ic-btn only-p" data-open="palette" aria-label="Search">${I("search", 17)}</button><button type="button" class="ic-btn bell" data-open="notif" aria-label="Notifications, 3 new">${I("bell", 17)}<i class="bd"></i></button><button type="button" class="btn sm only-t" data-open="inspector">${I("sidebar", 14)} ${ititle}</button></div>
        </header>
        <main class="content">${inner}</main>
      </div>
      <div class="insp-wrap" data-sheet="inspector"><aside class="insp" aria-label="${ititle} details"><div class="insp-h"><span>${ititle}</span><button type="button" class="ic-btn only-t" data-close aria-label="Close details">${I("x", 15)}</button></div><div class="insp-body">${ifn()}</div></aside></div>
      <div class="sheet pal-sheet" data-sheet="palette"><div class="pal" role="dialog" aria-modal="true" aria-label="Command palette"><label class="pal-in">${I("search", 17)}<span class="sr-only">Search or run a command</span><input type="text" placeholder="Search people, runs, or type a command…">${kbd("Esc")}</label>
        ${pal.map(([g, items]) => `<div class="pal-g"><div class="pal-gt">${g}</div>${items.map(([l, ic, go]) => `<button type="button" class="pal-i"${go ? ` data-go="${go}"` : ' data-toast="Clocked out at 12:08 · server time"'}>${I(ic, 15)}<span>${l}</span>${I("chev", 13)}</button>`).join("")}</div>`).join("")}
        <div class="pal-f"><span>${kbd("↑")}${kbd("↓")} move</span><span>${kbd("↵")} open</span></div></div></div>
      <div class="sheet pop-sheet" data-sheet="notif"><div class="pop" role="dialog" aria-label="Notifications"><div class="pop-h"><b>Notifications</b><button type="button" class="link" data-toast="All marked read">Mark all read</button></div>
        <ul class="plain">${[["Juan dela Cruz filed vacation leave", "10:42", true], ["Pay run SM-2026-11B computed by Ramon Cruz", "10:15", true], ["Mark Villanueva's correction escalated", "09:00", true], ["Audit chain verified", "02:00", false]].map(([t, w, n]) => `<li class="${n ? "new" : ""}"><i></i><div>${t}<small>${w}</small></div></li>`).join("")}</ul></div></div>
    </div>`;
  }

  window.CONCEPT = {
    num: "05", name: "Quiet Inspector", tag: "Minimal SaaS, contextual inspector",
    desc: "Near-white, grayscale UI with one indigo accent. A compact collapsible sidebar with a workspace switcher, and a persistent right-hand inspector that shows whatever you select.",
    swatches: ["#FCFCFD", "#111113", "#5B5BD6", "#E6E6EA", "#0E0E11"],
    shell, screens: { overview, people, approvals, payroll, states },
    onPick(id, root) {
      const sid = root.dataset.screen, body = root.querySelector(".insp-body");
      body.innerHTML = sid === "people" ? inspPerson(id) : sid === "approvals" ? inspApproval(id) : sid === "payroll" ? inspLine(id) : body.innerHTML;
      if (root.clientWidth <= 1100) root.querySelector('[data-sheet="inspector"]').classList.add("open");
    },
    init(root) {
      // data-dismiss: close the sheet after the button's own action (the harness handles the action; this closes the dialog)
      root.addEventListener("click", (e) => {
        const b = e.target.closest("[data-dismiss]");
        if (!b) return;
        if (b.dataset.act === "decline") { const on = root.querySelector(".alist .on"); if (on) on.classList.add("done", "decline"); }
        setTimeout(() => b.closest("[data-sheet]")?.classList.remove("open"), 0);
      });
      // the inspector's approve button marks the picked list row too
      root.addEventListener("click", (e) => {
        const b = e.target.closest(".det [data-act]");
        if (b) { const on = root.querySelector(".alist .on"); if (on) on.classList.add("done", b.dataset.act); }
      });
      root.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.matches("[data-pick]")) e.target.click(); });
    },
  };
})();
