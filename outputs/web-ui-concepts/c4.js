// Concept 04 · Command Center — a dense operations console for payroll and HR power users.
(function () {
  const D = window.D, I = window.I;
  const ST = { "Active": "ok", "On leave": "info", "Absent": "bad", "Onboarding": "amb" };
  const slug = (s) => s.toLowerCase().replace(/\s+/g, "-");
  const KIND = { leave: ["LEAVE", "info"], overtime: ["OT", "amb"], correction: ["CORR", "muted"], payroll: ["PAY", "ok"] };
  const tag = (t, c) => `<span class="tag ${c}">${t}</span>`;
  const k = (s) => `<kbd>${s}</kbd>`;
  const sla = (a) => `<span class="sla ${a.slaPct >= 100 ? "bad" : a.slaPct >= 60 ? "amb" : "ok"}"><span class="meter"><i class="w${Math.min(100, Math.round(a.slaPct / 10) * 10)}"></i></span>${a.sla}</span>`;
  const real = ["overview", "people", "approvals", "payroll", "states"];
  const target = (id) => (real.includes(id) ? id : "states");
  const pane = (title, right, body, cls = "") => `<section class="pane ${cls}"><header class="pane-h"><h2>${title}</h2><div class="pane-r">${right || ""}</div></header><div class="pane-b">${body}</div></section>`;
  const grip = `<div class="gutter" aria-hidden="true"><i></i></div>`;
  const fmtDate = (s) => s.replace(/-/g, "·");

  function lineChart(vals, labels) {
    const w = 560, h = 150, mn = Math.min(...vals) - 6, mx = Math.max(...vals) + 3;
    const pts = vals.map((v, i) => [20 + (i * (w - 40)) / (vals.length - 1), h - 14 - ((v - mn) / (mx - mn)) * (h - 30)]);
    const d = pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join("");
    return `<svg class="lc" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="Net pay per period: ${vals.map((v, i) => `${labels[i]} ₱${v}k`).join(", ")}">
      ${[0.2, 0.45, 0.7].map((f) => `<line class="lc-g" x1="0" x2="${w}" y1="${h * f}" y2="${h * f}"/>`).join("")}
      ${pts.map((p) => `<line class="lc-v" x1="${p[0]}" x2="${p[0]}" y1="${p[1]}" y2="${h}"/>`).join("")}
      <path class="lc-a" d="${d}L${pts[pts.length - 1][0]},${h}L${pts[0][0]},${h}Z"/><path class="lc-l" d="${d}" vector-effect="non-scaling-stroke"/>
      ${pts.map((p, i) => `<rect class="lc-p${i === pts.length - 1 ? " last" : ""}" x="${p[0] - 3}" y="${p[1] - 3}" width="6" height="6"/>`).join("")}</svg>
      <div class="lc-x">${labels.map((l, i) => `<span><b>${vals[i]}</b>${l}</span>`).join("")}</div>`;
  }
  // a 14-person × 10-day attendance matrix (fake), rendered as cells with classes
  function heat() {
    const pat = "pppppppppplppppvppppppppppppplpppppppappppvvvvvpppppppppppppplppppppppppppppppppppppplpppppppppppppppppppppvpppppppppppppppppapppppppppppplppppvvvvp";
    const days = ["03", "04", "05", "06", "07", "10", "11", "12", "13", "14"];
    return `<div class="heat" role="img" aria-label="Attendance matrix, 14 people by 10 working days; mostly present, a few late, leave and absent days">
      <div class="heat-row heat-hd"><span></span>${days.map((d) => `<span>${d}</span>`).join("")}</div>
      ${D.people.slice(0, 8).map((p, r) => `<div class="heat-row"><span class="mono">${p.ini}</span>${days.map((_, c) => `<i class="hc ${pat[(r * 10 + c) % pat.length]}"></i>`).join("")}</div>`).join("")}</div>
      <ul class="lg"><li><i class="hc p"></i>present</li><li><i class="hc l"></i>late</li><li><i class="hc v"></i>leave</li><li><i class="hc a"></i>absent</li></ul>`;
  }

  // ---------------------------------------------------------------- shell
  function shell(inner, screen) {
    const open = [["overview", "grid", "Overview"], ["approvals", "inbox", "Approvals", 6], ["payroll", "wallet", "SM-2026-11B"], ["people", "users", "People"], ["states", "activity", "States"]];
    return `
    <a class="skip" href="#c4main">Skip to content</a>
    <header class="hd">
      <div class="hd-brand"><span class="logo" aria-hidden="true"><svg viewBox="0 0 32 32" width="18" height="18"><path d="M8 25V7M24 25V7" stroke="#fff" stroke-width="3.4" stroke-linecap="round"/><path d="M10 18l6-5 6 5" stroke="#2BC4A9" stroke-width="3.4" fill="none" stroke-linecap="round" stroke-linejoin="round"/><circle cx="16" cy="6.5" r="2.3" fill="#8B8DF8"/></svg></span>
        <span class="mono hd-t">acme-demo</span></div>
      <nav class="strip" aria-label="Open workspaces">${open.map(([id, ic, l, c]) => `<a href="#" class="tab${id === screen ? " on" : ""}" data-go="${id}" ${id === screen ? 'aria-current="page"' : ""}>${I(ic, 14)}<span>${l}</span>${c ? `<span class="tab-c">${c}</span>` : ""}<span class="tab-x" aria-hidden="true">${I("x", 12, 2.4)}</span></a>`).join("")}
        <button type="button" class="tab-add" data-open="palette" aria-label="Open a workspace">${I("plus", 14)}</button></nav>
      <label class="sr-only" for="c4ws">Workspace</label>
      <select id="c4ws" class="strip-sel">${open.map(([id, , l]) => `<option ${id === screen ? "selected" : ""}>${l}</option>`).join("")}</select>
      <button type="button" class="cmd" data-open="palette">${I("cmd", 15)}<span class="cmd-t">Run a command or jump to…</span>${k("Ctrl")}${k("K")}</button>
      <span class="rules" title="Statutory rules not verified by a payroll specialist">${I("alert", 13, 2.4)}<span>RULES UNVERIFIED</span></span>
      <button type="button" class="ib" data-open="notif" aria-label="Notifications, 3 new">${I("bell", 17)}<i class="ib-dot"></i></button>
      <button type="button" class="ib" data-mode-toggle aria-label="Switch dark or paper theme">${I("sun", 17)}</button>
      <button type="button" class="me" data-toast="Signed in as Maria Santos · Payroll Admin"><span class="me-av">MS</span></button>
    </header>
    <nav class="rail" aria-label="Main">${D.nav.map((n) => `<a href="#" data-go="${target(n.id)}" class="${n.id === screen ? "on" : ""}" ${n.id === screen ? 'aria-current="page"' : ""} title="${n.label}">${I(n.icon, 19)}<span class="rail-l">${n.label}</span>${n.count ? `<span class="rail-c">${n.count}</span>` : ""}</a>`).join("")}
      <span class="rail-sp"></span><a href="#" data-open="palette" title="Shortcuts">${I("cmd", 19)}<span class="rail-l">Keys</span></a></nav>
    <main id="c4main" class="body" tabindex="-1">${inner}</main>
    <footer class="status" aria-label="System status">
      <span class="s ok"><i></i>api ok · 42ms</span><span class="s">queue 0</span><span class="s ok"><i></i>audit chain unbroken · 41,288</span>
      <span class="s amb"><i></i>rules PH 2026.2 · unverified</span><span class="s hide-s">tenant acme-demo</span><span class="s sp"></span>
      <span class="s hide-s">Maria Santos · Payroll Admin</span><span class="s mono">srv 10:47:12 PHT</span></footer>
    ${palette()}${notif()}${dialogs()}`;
  }
  function palette() {
    const row = (ic, l, sub, keys, attr) => `<li><button type="button" ${attr}>${I(ic, 16)}<span class="p-l">${l}</span><span class="p-s">${sub}</span>${keys.map(k).join("")}</button></li>`;
    return `<div class="scrim" data-sheet="palette"><div class="pal" role="dialog" aria-modal="true" aria-label="Command palette">
      <div class="pal-in"><span class="pal-pr mono">&gt;</span><label class="sr-only" for="c4pal">Command</label><input id="c4pal" value="" placeholder="approve, go people, run SM-2026-11B, reveal…" autocomplete="off">${k("Esc")}</div>
      <div class="pal-b">
        <p class="pal-h">Actions</p><ul>
        ${row("check", "Approve all due today", "3 requests · leave, overtime", ["⇧", "A"], 'data-toast="3 approved · requesters notified"')}
        ${row("wallet", "Mark SM-2026-11B reviewed", "needs a second person to approve", ["R"], 'data-go="payroll"')}
        ${row("clock", "Clock out", "server time 10:47", ["T"], 'data-toast="Clocked out at 10:47 (server time)"')}
        ${row("download", "Export bank file (draft)", "watermarked · not for upload", ["E"], 'data-toast="Draft bank file queued"')}
        ${row("shield", "Verify audit chain now", "last verified 02:00", ["V"], 'data-toast="Audit chain verified · unbroken"')}</ul>
        <p class="pal-h">Go to</p><ul>${D.nav.map((n) => row(n.icon, `Go to ${n.label}`, "", ["G", n.label[0]], `data-go="${target(n.id)}"`)).join("")}</ul>
        <p class="pal-h">People</p><ul>${D.people.slice(0, 3).map((p) => row("user", p.n, `${p.id} · ${p.pos}`, ["↵"], 'data-go="people"')).join("")}</ul>
      </div><div class="pal-f mono">${k("↑")}${k("↓")} move · ${k("↵")} run · ${k("Tab")} filter by type</div></div></div>`;
  }
  function notif() {
    return `<div class="pop-scrim" data-sheet="notif"><div class="pop" role="dialog" aria-label="Notifications">
      <header class="pane-h"><h2>Notifications</h2><button type="button" class="lnk" data-close>mark read</button></header>
      <ul class="log">${[["10:39", "bad", "ESCALATED", "Mark Villanueva · punch correction · 48h"], ["10:15", "ok", "COMPUTED", "SM-2026-11B by Ramon Cruz · 0 errors"], ["02:00", "ok", "VERIFIED", "audit chain · 41,288 entries"]].map(([t, c, e, m]) => `<li><span class="lt">${t}</span><span class="lv ${c}">${e}</span><span>${m}</span></li>`).join("")}</ul></div></div>`;
  }
  function dialogs() {
    return `
    <div class="scrim" data-sheet="decline"><div class="dlg" role="dialog" aria-modal="true" aria-labelledby="c4dh">
      <header class="pane-h"><h2 id="c4dh">Decline request</h2>${k("Esc")}</header><div class="dlg-b">
      <p class="muted">The requester sees this reason. It is written to the audit log.</p>
      <label class="fl" for="c4r">Reason <span class="muted">(required)</span></label><textarea id="c4r" rows="3">Month-end coverage; please move to the following week.</textarea>
      <div class="dlg-a"><button type="button" class="btn" data-close>Cancel ${k("Esc")}</button><button type="button" class="btn red" data-confirm="decline" data-toast="Declined · reason recorded">Decline ${k("Ctrl ↵")}</button></div></div></div></div>
    <div class="scrim" data-sheet="lock"><div class="dlg" role="dialog" aria-modal="true" aria-labelledby="c4lh">
      <header class="pane-h"><h2 id="c4lh">${I("lock", 15)} Lock SM-2026-11B</h2>${k("Esc")}</header><div class="dlg-b">
      <p><strong>Locking is permanent.</strong> A locked run is immutable: figures, payslips and the register can no longer change. Corrections go into a later run as adjustments.</p>
      <ul class="pre"><li class="ok">[ok] computed · 0 errors · 14 lines</li><li class="ok">[ok] net change +1.9% (within 5%)</li><li class="bad">[block] approval by a second person is missing</li><li class="bad">[block] rules PH 2026.2 unverified — not for production pay</li></ul>
      <label class="fl" for="c4cf">Type the run code to confirm</label><input id="c4cf" class="mono" placeholder="SM-2026-11B">
      <div class="dlg-a"><button type="button" class="btn" data-close>Cancel</button><button type="button" class="btn amb" data-confirm="lock" data-toast="Blocked · 2 checks must pass before locking">Lock run</button></div></div></div></div>`;
  }

  // ---------------------------------------------------------------- overview
  function overview() {
    const kp = D.kpi, r = D.run;
    const tile = (l, v, s, extra = "", c = "") => `<div class="kt ${c}"><p class="kt-l">${l}</p><p class="kt-v">${v}</p><p class="kt-s">${s}</p>${extra}</div>`;
    return `
    <div class="title"><h1>Operations <span class="muted">· ${D.today}</span></h1><div class="title-a"><button type="button" class="btn" data-reload>${I("refresh", 14)}Refresh ${k("Ctrl R")}</button><button type="button" class="btn amb" data-go="approvals">${I("inbox", 14)}Work the queue ${k("A")}</button></div></div>
    <div class="kstrip">
      ${tile("HEADCOUNT", kp.headcount, `seats ${kp.seats}`, `<span class="ks">${CH.bars(D.headcount12, 70, 22, "currentColor", null, 2, 1)}</span>`)}
      ${tile("PRESENT", `${kp.present}<small>/14</small>`, `${kp.onLeave} leave · ${kp.absent} absent`, "", "g")}
      ${tile("QUEUE", kp.pending, `<span class="amb-t">1 escalated</span> · 2 due`, "", "a")}
      ${tile("EXCEPTIONS", kp.exceptions, "1 missing punch · 2 late", "", "a")}
      ${tile("NET · 11B", "₱384.1k", `<span class="g-t">+1.9%</span> vs 11A`, `<span class="ks">${CH.line(D.netTrend.map((x) => x.v), 70, 22, "currentColor", null, 1.5)}</span>`)}
      ${tile("NEXT PAY", "30 Nov", "run state: computed", "", "")}
    </div>
    <div class="grid-ov">
      ${pane("Approval queue", `${k("J")}${k("K")} move ${k("A")} approve ${k("D")} decline`, `<table class="dt"><thead><tr><th>Type</th><th>Who</th><th>What</th><th>SLA</th><th class="r">Act</th></tr></thead><tbody>
        ${D.approvals.map((a) => `<tr data-row data-kind="${a.kind}"><td>${tag(KIND[a.kind][0], KIND[a.kind][1])}</td><td class="nm">${a.who}</td><td class="muted ell">${a.what} · ${a.when}</td><td>${sla(a)}</td>
          <td class="r act"><button type="button" class="mini g" data-act="approve" aria-label="Approve ${a.who}">${I("check", 14, 2.4)}</button><button type="button" class="mini" data-act="decline" aria-label="Decline ${a.who}">${I("x", 14, 2.4)}</button><span class="res"></span></td></tr>`).join("")}</tbody></table>
        <div class="qf"><div class="qf-s"><p><span class="kt-l">decided today</span><b class="mono">9</b></p><p><span class="kt-l">median decision</span><b class="mono">6.2h</b></p><p><span class="kt-l">oldest open</span><b class="mono red-t">52h</b></p></div>
          <div class="qf-c"><p class="kt-l">decisions · last 14 days</p><span class="qf-b">${CH.bars([6, 8, 5, 9, 7, 3, 2, 8, 10, 7, 9, 6, 11, 9], 300, 46, "currentColor", null, 3, 1)}</span></div></div>`, "q")}
      ${grip}
      <div class="stack-col">
        ${pane("Net pay · semi-monthly", `<div class="seg" role="group" aria-label="Range"><button type="button" data-seg class="on">6P</button><button type="button" data-seg>12P</button><button type="button" data-seg>YTD</button></div>`, lineChart(D.netTrend.map((x) => x.v), D.netTrend.map((x) => x.p)))}
        ${pane("Attendance · 8 of 14 · Nov", `<a href="#" class="lnk" data-go="people">open</a>`, heat())}
      </div>
      ${grip}
      <div class="stack-col">
        ${pane("Time clock", `<span class="live">● IN</span>`, `<div class="clock"><p class="clk mono">04:12<span>:36</span></p><p class="muted sm">in since ${D.clock.since} · shift ${D.clock.shift}</p>
          <div class="clk-bar" aria-hidden="true"><i></i><b></b></div><div class="row2"><button type="button" class="btn" data-toast="Break started">Break ${k("B")}</button><button type="button" class="btn red" data-toast="Clocked out at 10:47 (server time)">Clock out ${k("T")}</button></div></div>`)}
        ${pane(`Run ${r.code}`, tag("COMPUTED", "info"), `<ol class="pipe" aria-label="Run stage: computed">${r.stages.map((s, i) => `<li class="${i < 1 ? "done" : i === 1 ? "cur" : ""}"><span>${s}</span></li>`).join("")}</ol>
          <dl class="kv"><div><dt>net</dt><dd class="mono">₱${r.net}</dd></div><div><dt>people</dt><dd class="mono">${r.people}</dd></div><div><dt>pays</dt><dd class="mono">${r.pay}</dd></div></dl>
          <button type="button" class="btn full" data-go="payroll">Open run ${k("R")}</button>`)}
        ${pane("Exceptions", `<span class="mono muted">${D.exceptions.length}</span>`, `<ul class="exc">${D.exceptions.map((e) => `<li><span class="mono muted">${e.day}</span><span class="nm">${e.who}</span><span class="amb-t">${e.what}</span></li>`).join("")}</ul>`)}
      </div>
    </div>
    ${pane("Event stream · audit log", `<span class="live">● live</span><button type="button" class="lnk" data-toast="Exported events.csv">export</button>`, `<ol class="log">${D.audit.map((a) => `<li><span class="lt">${a.t}</span><span class="lv ${a.kind === "privacy" ? "amb" : a.kind === "payroll" ? "info" : a.kind === "audit" ? "ok" : "muted"}">${a.kind.toUpperCase()}</span><span><b>${a.who}</b> ${a.act.toLowerCase()} <span class="muted">→ ${a.obj}</span></span></li>`).join("")}</ol>`, "evt")}`;
  }

  // ---------------------------------------------------------------- people
  function people() {
    const sts = ["Active", "On leave", "Absent", "Onboarding"];
    return `
    <div class="title"><h1>People <span class="muted">· ${D.people.length} records</span></h1><div class="title-a"><button type="button" class="btn" data-toast="CSV import template downloaded">${I("upload", 14)}Import</button><button type="button" class="btn amb" data-toast="New employee form">${I("plus", 14)}New ${k("N")}</button></div></div>
    <div class="split-p" data-scope>
      <section class="pane flat">
        <div class="qbar"><span class="mono muted">filter</span><label class="sr-only" for="c4q">Filter people</label><input id="c4q" class="mono" data-search placeholder="name, id, position…  (/ to focus)">
          <div class="chips" data-filters role="group" aria-label="Status"><button type="button" class="chip on" data-filter="all" aria-pressed="true">status:any</button>${sts.map((s) => `<button type="button" class="chip" data-filter="${slug(s)}" aria-pressed="false">status:${slug(s)}</button>`).join("")}</div></div>
        <div class="bulk" data-bulk><span class="mono"><b data-selcount>0</b> selected</span><button type="button" class="btn sm" data-toast="Export queued">export</button><button type="button" class="btn sm" data-toast="Schedule assigned">assign schedule</button><button type="button" class="btn sm" data-toast="Announcement drafted">announce</button></div>
        <div class="tw"><table class="dt dense"><thead><tr><th class="ck"><input type="checkbox" data-check-all aria-label="Select all"></th>
          ${["ID", "Name", "Position", "Dept", "Type", "Status", "Hired", "Location"].map((h) => `<th scope="col"><button type="button" class="th" data-sort>${h}<span aria-hidden="true">↕</span></button></th>`).join("")}<th><span class="sr-only">Actions</span></th></tr></thead>
          <tbody>${D.people.map((p, i) => `<tr data-row data-kind="${slug(p.status)}"><td class="ck"><input type="checkbox" data-check aria-label="Select ${p.n}"></td>
            <td class="mono muted">${p.id}</td><td><button type="button" class="nmb${i === 0 ? " on" : ""}" data-pick="${p.id}">${p.n}</button></td><td>${p.pos}</td><td>${p.dept}</td><td class="muted">${p.type}</td><td>${tag(p.status.toUpperCase(), ST[p.status])}</td><td class="mono" data-v="${p.hired}">${p.hired}</td><td class="muted">${p.loc}</td>
            <td class="r"><details class="rm"><summary aria-label="Actions for ${p.n}">${I("more", 16)}</summary><div class="rm-l"><button type="button" data-pick="${p.id}">inspect</button><button type="button" data-toast="Edit form">edit</button><button type="button" data-toast="Reveal logged with reason">reveal TIN…</button><button type="button" class="red-t" data-toast="Separation flow">start separation</button></div></details></td></tr>`).join("")}</tbody></table></div>
        <div class="pager mono"><span class="muted">rows 1–14 of 14 · 36px density</span><span><button type="button" class="btn sm" disabled>‹ prev</button> <b>1</b> <button type="button" class="btn sm" disabled>next ›</button></span></div>
      </section>
      ${grip}
      <section class="pane flat insp" id="c4insp" aria-live="polite">${inspector(D.people[0])}</section>
    </div>`;
  }
  function inspector(p) {
    return `<header class="pane-h"><h2>Inspector · <span class="mono">${p.id}</span></h2>${k("I")}</header><div class="pane-b">
      <div class="who"><span class="av">${p.ini}</span><div><p class="who-n">${p.n}</p><p class="muted sm">${p.pos}</p></div>${tag(p.status.toUpperCase(), ST[p.status])}</div>
      <dl class="kv col">${[["dept", p.dept], ["type", p.type], ["hired", p.hired], ["location", p.loc], ["manager", p.mgr], ["email", `${p.n.split(" ")[0].toLowerCase()}@acme-demo.test`]].map(([a, b]) => `<div><dt>${a}</dt><dd>${b}</dd></div>`).join("")}
        <div><dt>tin</dt><dd class="mono">•••-•••-•••-000 <button type="button" class="lnk" data-toast="Reveal needs a reason · logged">reveal</button></dd></div></dl>
      <p class="pre-note mono">// sensitive fields are encrypted; every reveal is logged with a reason</p>
      <div class="row2"><button type="button" class="btn" data-toast="Edit form">Edit ${k("E")}</button><button type="button" class="btn amb" data-toast="COE drafted">Issue COE</button></div></div>`;
  }

  // ---------------------------------------------------------------- approvals
  function approvals() {
    const a0 = D.approvals[2];
    return `
    <div class="title"><h1>Approvals <span class="muted">· 6 open · 1 escalated</span></h1><div class="title-a"><button type="button" class="btn" data-toast="Delegated to Rosa Lim until Fri">Delegate…</button><button type="button" class="btn amb" data-toast="3 approved · requesters notified">Approve due today ${k("⇧ A")}</button></div></div>
    <div class="tri" data-scope>
      <section class="pane flat facets"><header class="pane-h"><h2>Facets</h2></header><div class="pane-b">
        <p class="fh">kind</p><div class="fl-list" data-filters role="group" aria-label="Kind"><button type="button" class="facet on" data-filter="all" aria-pressed="true">all<span>6</span></button>
        ${Object.keys(KIND).map((kk) => `<button type="button" class="facet" data-filter="${kk}" aria-pressed="false">${kk}<span>${D.approvals.filter((a) => a.kind === kk).length}</span></button>`).join("")}</div>
        <p class="fh">sla</p><ul class="sla-sum"><li><span class="lv bad">ESC</span>1</li><li><span class="lv amb">&lt;12h</span>1</li><li><span class="lv ok">ok</span>4</li></ul>
        <p class="fh">keys</p><ul class="keys"><li>${k("J")}${k("K")} next / prev</li><li>${k("A")} approve</li><li>${k("D")} decline</li><li>${k("O")} open source</li></ul></div></section>
      <section class="pane flat"><header class="pane-h"><h2>Queue</h2><span class="mono muted">sorted by SLA</span></header>
        <ul class="ql" role="listbox" aria-label="Requests">${[...D.approvals].sort((a, b) => b.slaPct - a.slaPct).map((a) => `<li data-kind="${a.kind}"><button type="button" class="qi${a.id === a0.id ? " on" : ""}" data-pick="${a.id}" role="option" aria-selected="${a.id === a0.id}">
          <span class="qi-t">${tag(KIND[a.kind][0], KIND[a.kind][1])}<b>${a.who}</b><span class="mono muted">#${1040 + a.id}</span></span><span class="muted ell">${a.what} · ${a.when}</span>${sla(a)}</button></li>`).join("")}</ul></section>
      ${grip}
      <section class="pane flat det" id="c4det" data-row aria-live="polite">${detail(a0)}</section>
    </div>`;
  }
  function detail(a) {
    const sod = a.kind === "payroll";
    const kv = a.kind === "leave" ? [["type", a.what.split(" ·")[0]], ["dates", a.when], ["balance after", a.what.includes("Sick") ? "5.0 / 15 d" : "5.5 / 15 d"], ["overlap", "Grace Villanueva 17–21 Nov"]]
      : a.kind === "overtime" ? [["hours", a.what.split("· ")[1]], ["window", a.when], ["pre-approved", "no"], ["pay effect", "next run"]]
      : a.kind === "correction" ? [["field", "time_in"], ["proposed", a.when], ["recorded", "null (no punch)"], ["source", "self-service"]]
      : [["run", "SM-2026-11B"], ["period", a.when], ["net", "₱384,131.60"], ["lines", "14"]];
    return `<header class="pane-h"><h2>Request <span class="mono">#${1040 + a.id}</span></h2>${tag(KIND[a.kind][0], KIND[a.kind][1])}</header><div class="pane-b">
      <div class="who"><span class="av">${a.ini}</span><div><p class="who-n">${a.who}</p><p class="muted sm">${a.what}</p></div>${sla(a)}</div>
      ${a.slaPct >= 100 ? `<p class="alert bad">${I("alert", 14, 2.2)} Escalated to HR · no decision within 48h</p>` : ""}
      <dl class="kv col">${kv.map(([x, y]) => `<div><dt>${x}</dt><dd>${y}</dd></div>`).join("")}<div><dt>note</dt><dd>“${a.note}”</dd></div></dl>
      ${sod ? `<p class="alert info">${I("shield", 14)} You prepared this run, so another approver must approve it.</p>` : ""}
      <ol class="log tight"><li><span class="lt">submit</span><span>${a.who}</span></li><li><span class="lt">route</span><span>→ ${D.me.name} (manager)</span></li>${a.slaPct >= 100 ? `<li><span class="lt">escalate</span><span class="red-t">→ HR queue</span></li>` : ""}</ol>
      <div class="row2 dact"><button type="button" class="btn" data-open="decline">Decline ${k("D")}</button><button type="button" class="btn g" data-act="approve" ${sod ? "disabled" : ""}>Approve ${k("A")}</button></div>
      <p class="done-msg mono"></p></div>`;
  }

  // ---------------------------------------------------------------- payroll
  function payroll() {
    const r = D.run, cur = r.stages.indexOf(r.state);
    return `
    <div class="title"><h1><span class="mono">${r.code}</span> <span class="muted">· ${r.group} · ${r.period}</span></h1><div class="title-a"><button type="button" class="btn" data-toast="Register exported (draft)">${I("download", 14)}Register</button><button type="button" class="btn" data-toast="Recompute queued">${I("refresh", 14)}Recompute</button><button type="button" class="btn amb" data-open="lock">${I("lock", 14)}Lock ${k("L")}</button></div></div>
    <p class="alert amb wide">${I("alert", 15, 2.2)} <b>Rules unverified — not for production pay.</b> PH 2026.2 is a draft until a payroll specialist verifies it. Figures here are for testing only.</p>
    <ol class="pipe big" aria-label="Run stages">${r.stages.map((s, i) => `<li class="${i < cur ? "done" : i === cur ? "cur" : ""}"><span class="mono">${String(i + 1).padStart(2, "0")}</span><span>${s}</span></li>`).join("")}</ol>
    <div class="kstrip three">
      <div class="kt"><p class="kt-l">GROSS</p><p class="kt-v">₱${r.gross}</p><p class="kt-s">${r.people} lines</p></div>
      <div class="kt"><p class="kt-l">DEDUCTIONS</p><p class="kt-v">₱${r.ded}</p><p class="kt-s">contributions · tax · loans</p></div>
      <div class="kt g"><p class="kt-l">NET</p><p class="kt-v">₱${r.net}</p><p class="kt-s"><span class="g-t">+${r.delta.slice(1)}</span> vs ₱${r.prev}</p></div>
    </div>
    <p class="alert info wide">${I("shield", 15)} <b>Separation of duties:</b> you prepared this run, so another approver must approve it. preparer=${r.preparedBy} · computer=${r.computedBy} · approver=<span class="amb-t">unassigned</span></p>
    <div class="grid-pr">
      ${pane("Lines · 5 of 14", `<button type="button" class="lnk" data-toast="Diff vs SM-2026-11A opened">diff vs 11A</button>`, `<div class="tw"><table class="dt"><thead><tr>${["Employee", "Gross", "Deductions", "Net", "Δ prev", "Flags"].map((h, i) => `<th scope="col" class="${i && i < 5 ? "r" : ""}"><button type="button" class="th" data-sort>${h}<span aria-hidden="true">↕</span></button></th>`).join("")}</tr></thead>
        <tbody>${r.lines.map((l, i) => `<tr><td class="nm">${l.n}</td><td class="r mono">${l.g}</td><td class="r mono">${l.d}</td><td class="r mono strong">${l.net}</td><td class="r mono ${["g-t", "muted", "g-t", "muted", "red-t"][i]}">${["+2.1%", "0.0%", "+0.4%", "0.0%", "−1.2%"][i]}</td><td>${l.flag ? tag(l.flag.toUpperCase(), "muted") : '<span class="muted">—</span>'}</td></tr>`).join("")}</tbody></table></div>`)}
      ${grip}
      <div class="stack-col">
        ${pane("Checks", `<span class="mono amb-t">2/4</span>`, `<ul class="pre"><li class="ok">[ok] all 14 active employees included</li><li class="ok">[ok] net Δ +1.9% within 5% threshold</li><li class="bad">[block] second-person approval missing</li><li class="bad">[block] rules version unverified</li></ul>`)}
        ${pane("History", "", `<table class="dt"><tbody>${D.runHistory.map((h) => `<tr><td class="mono">${h.code}</td><td class="muted">${h.period}</td><td class="r mono">₱${h.net}</td><td>${tag("POSTED", "ok")}</td></tr>`).join("")}</tbody></table>`)}
        ${pane("Run log", "", `<ol class="log tight"><li><span class="lt">10:15</span><span>compute ok · 14 lines · 0 err · 1.8s</span></li><li><span class="lt">10:14</span><span>inputs frozen · att 16–30 Nov</span></li><li><span class="lt">09:02</span><span>draft created by ${r.preparedBy}</span></li></ol>`)}
      </div>
    </div>`;
  }

  // ---------------------------------------------------------------- states
  function states() {
    return `
    <div class="title"><h1>States <span class="muted">· empty · loading · error · success · validation</span></h1><div class="title-a"><button type="button" class="btn" data-reload>${I("refresh", 14)}Simulate load</button><button type="button" class="btn amb" data-toast="Saved · written to the audit log">Toast</button></div></div>
    <p class="alert info wide">${I("bell", 15)} [info] payslips 1–15 Nov published · 14 employees notified</p>
    <p class="alert amb wide">${I("alert", 15, 2.2)} [warn] 2 employees have no bank account · will be paid by cheque</p>
    <p class="alert bad wide">${I("x", 15, 2.4)} [error] bank file not produced · account number missing for E-0011</p>
    <div class="grid-st">
      ${pane("Empty · queue", "", `<div class="es"><p class="es-ic">${I("inbox", 26)}</p><p class="es-t">Queue is clear</p><p class="muted sm">Nothing is waiting for you. New requests land here and in notifications.</p><button type="button" class="btn" data-go="overview">Back to overview ${k("G O")}</button></div>`)}
      ${pane("Loading", `<span class="mono muted">aria-busy</span>`, `<div aria-busy="true">${[1, 2, 3, 4, 5].map(() => `<div class="skr"><i class="sk s1"></i><i class="sk s2"></i><i class="sk s3"></i></div>`).join("")}</div>`)}
      ${pane("Error", tag("HTTP 504", "bad"), `<div class="es"><p class="es-ic bad">${I("wifi", 26)}</p><p class="es-t">Directory did not load</p><p class="muted sm">The server timed out. Nothing was changed. <span class="mono">ref req-7f3a</span></p><button type="button" class="btn amb" data-reload>${I("refresh", 14)}Retry ${k("R")}</button></div>`)}
      ${pane("Success", "", `<div class="es"><p class="es-ic ok">${I("check", 26, 2.6)}</p><p class="es-t">Leave request sent</p><p class="muted sm">Routed to Rosa Lim. You'll be notified when it is decided.</p><button type="button" class="btn" data-toast="Request withdrawn">Withdraw</button></div>`)}
      ${pane("Validation", `<span class="mono red-t">2 errors</span>`, `<form class="frm" novalidate>
        <div class="fg"><label class="fl" for="c4t">Leave type</label><select id="c4t"><option>Vacation</option><option>Sick</option></select></div>
        <div class="fg"><label class="fl" for="c4d">Days</label><input id="c4d" class="mono" value="1.0"><p class="hint">balance after: 7.5</p></div>
        <div class="fg err"><label class="fl" for="c4f">From</label><input id="c4f" class="mono" value="2026-11-31" aria-invalid="true" aria-describedby="c4fe"><p class="fe" id="c4fe">✕ not a real date · try 2026-11-30</p></div>
        <div class="fg err"><label class="fl" for="c4to">To</label><input id="c4to" class="mono" value="" aria-invalid="true" aria-describedby="c4te"><p class="fe" id="c4te">✕ required · last day of leave</p></div>
        <div class="dlg-a"><button type="button" class="btn">Cancel</button><button type="button" class="btn amb" data-toast="Fix 2 fields first">Submit ${k("Ctrl ↵")}</button></div></form>`, "span2")}
      ${pane("Reload → skeleton", `<span class="mono muted">press Simulate load</span>`, `<ul class="ldl">${D.people.slice(0, 5).map((p) => `<li><span class="mono muted">${p.id}</span><span class="ld-r">${p.n}</span><span class="ld-r muted">${p.pos}</span><i class="sk s2 ld-s"></i><i class="sk s3 ld-s"></i></li>`).join("")}</ul>`)}
    </div>`;
  }

  window.CONCEPT = {
    num: "04", name: "Command Center", tag: "Dense console for power users",
    desc: "An operations console: open workspaces as tabs, split panes, a live status bar, log-style events and a keyboard-first command palette. Dark by default, with a light 'paper terminal' theme.",
    swatches: ["#0A0C10", "#151922", "#F5B83D", "#3DDC97", "#FF6B6B"],
    shell, screens: { overview, people, approvals, payroll, states },
    onPick(id, root) {
      if (id.startsWith("E-")) {
        root.querySelector("#c4insp").innerHTML = inspector(D.people.find((p) => p.id === id));
        root.querySelectorAll(".nmb").forEach((b) => b.classList.toggle("on", b.dataset.pick === id));
        root.querySelectorAll("details.rm[open]").forEach((d) => d.removeAttribute("open"));
        return;
      }
      const d = root.querySelector("#c4det");
      d.className = "pane flat det"; delete d.dataset.done;
      d.innerHTML = detail(D.approvals.find((a) => String(a.id) === id));
      root.querySelectorAll(".qi").forEach((b) => { b.classList.toggle("on", b.dataset.pick === id); b.setAttribute("aria-selected", String(b.dataset.pick === id)); });
    },
    init(root) {
      const sel = root.querySelector(".strip-sel");
      if (sel) { sel.addEventListener("change", () => { const go = ["overview", "approvals", "payroll", "people", "states"][sel.selectedIndex]; const a = root.querySelector(`.strip a[data-go="${go}"]`); if (a) a.click(); }); }
      root.addEventListener("click", (e) => {
        const c = e.target.closest("[data-confirm]");
        if (c) {
          root.querySelectorAll("[data-sheet].open").forEach((s) => s.classList.remove("open"));
          if (c.dataset.confirm === "decline") { const d = root.querySelector("#c4det"); if (d) d.classList.add("done", "decline"); const q = root.querySelector(".qi.on"); if (q) q.classList.add("gone"); }
        }
        if (e.target.closest("#c4det [data-act]")) { const q = root.querySelector(".qi.on"); if (q) q.classList.add("gone"); }
      });
    },
  };
})();
