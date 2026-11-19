// Concept 06 · Bold Block — friendly neo-brutalism for SME owners: cream paper, thick ink borders, hard shadows, flat yellow/teal/coral tiles,
// folder-tab navigation over a big coloured title band.
(function () {
  const D = window.D, I = window.I;
  const slug = (s) => s.toLowerCase().replace(/[^a-z]+/g, "-");
  const peso = (s) => `₱${s}`;
  const KIND = { leave: "Leave", overtime: "Overtime", correction: "Correction", payroll: "Payroll" };
  const KCOL = { leave: "teal", overtime: "yellow", correction: "coral", payroll: "lilac" };
  const SCOL = { Active: "teal", "On leave": "yellow", Absent: "coral", Onboarding: "lilac", Posted: "teal" };
  const av = (ini, c = "") => `<span class="av ${c}" aria-hidden="true">${ini}</span>`;
  const sticker = (t, c, tilt = "") => `<span class="stk ${c} ${tilt}">${t}</span>`;
  const sla = (a) => (a.slaPct >= 100 ? "coral" : a.slaPct >= 60 ? "yellow" : "teal");
  const BAND = { overview: "yellow", people: "teal", approvals: "coral", payroll: "lilac", states: "paper" };
  const GO = ["overview", "people", "approvals", "payroll", "states"];

  // ---------- chunky charts (flat fills, ink outlines; classes so both themes restyle) ----------
  function barChart() {
    const v = D.netTrend.map((x) => x.v), W = 520, H = 170, gap = 18, bw = (W - gap * (v.length - 1)) / v.length, mn = 330, mx = Math.max(...v);
    return `<svg viewBox="0 0 ${W} ${H + 4}" class="bc" role="img" aria-label="Net pay by period, thousands of pesos: ${D.netTrend.map((x) => `${x.p} ${x.v}`).join(", ")}">
      <line class="base" x1="0" x2="${W}" y1="${H + 1}" y2="${H + 1}"/>
      ${v.map((x, i) => { const h = ((x - mn) / (mx - mn)) * (H - 40) + 30; const X = i * (bw + gap); return `<rect class="bar${i === v.length - 1 ? " hi" : ""}" x="${X.toFixed(1)}" y="${(H - h).toFixed(1)}" width="${bw.toFixed(1)}" height="${h.toFixed(1)}"/><text class="bl" x="${(X + bw / 2).toFixed(1)}" y="${(H - h - 8).toFixed(1)}">${x}</text>`; }).join("")}</svg>
      <div class="axis">${D.netTrend.map((x) => `<span>${x.p}</span>`).join("")}</div>`;
  }
  function donut() {
    const k = D.kpi, parts = [[k.present, "teal"], [k.onLeave, "yellow"], [k.absent, "coral"]], tot = k.headcount, R = 52, C = 2 * Math.PI * R;
    let off = 0;
    return `<svg viewBox="0 0 140 140" class="dn" role="img" aria-label="${k.present} present, ${k.onLeave} on leave, ${k.absent} absent of ${tot}">
      <circle class="dn-o" cx="70" cy="70" r="66"/><circle class="dn-i" cx="70" cy="70" r="38"/>
      ${parts.map(([v, c]) => { const len = (v / tot) * C; const s = `<circle class="seg-${c}" cx="70" cy="70" r="${R}" stroke-dasharray="${len.toFixed(2)} ${C.toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}" transform="rotate(-90 70 70)"/>`; off += len; return s; }).join("")}
      <circle class="dn-o2" cx="70" cy="70" r="66"/><circle class="dn-i2" cx="70" cy="70" r="38"/>
      <text class="dn-t" x="70" y="76">${k.present}/${tot}</text></svg>`;
  }
  function spark(vals) {
    const W = 200, H = 54, mn = Math.min(...vals), mx = Math.max(...vals);
    const pts = vals.map((v, i) => [(i * W) / (vals.length - 1), H - 6 - ((v - mn) / (mx - mn || 1)) * (H - 14)]);
    const d = pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join("");
    return `<svg viewBox="-4 -4 ${W + 8} ${H + 8}" class="sp" aria-hidden="true"><path class="sp-a" d="${d}L${W},${H}L0,${H}Z"/><path class="sp-l" d="${d}"/><circle class="sp-d" cx="${W}" cy="${pts[pts.length - 1][1]}" r="6"/></svg>`;
  }
  const slaBar = (a) => `<span class="slab"><svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true"><rect class="t" x="0" y="0" width="100" height="10"/><rect class="v ${sla(a)}" x="0" y="0" width="${Math.min(100, a.slaPct)}" height="10"/></svg></span>`;

  const band = (sid, title, sub, actions = "", extra = "") => `<section class="band ${BAND[sid]}"><div class="band-in"><div><h1>${title}</h1><p>${sub}</p>${extra}</div><div class="band-a">${actions}</div></div></section>`;

  // ---------- screens ----------
  function overview() {
    const k = D.kpi, c = D.clock, r = D.run;
    return band("overview", `Hello, ${D.me.first}!`, `${D.today} · here's how ${D.company} is doing today`, `<button type="button" class="btn" data-reload>${I("refresh", 16, 2.2)} Refresh</button><button type="button" class="btn ink" data-go="approvals">${I("inbox", 16, 2.2)} ${k.pending} to approve</button>`, sticker("Payday in 12 days", "paper", "tilt-r"))
      + `<div class="pg"><div class="bento">
        <section class="tile clock-t yellow skl"><div class="t-h"><h2>${I("clock", 18, 2.4)} Time clock</h2>${sticker("● Clocked in", "ink")}</div>
          <div class="clock-big num">${c.worked}</div><p class="t-s">since <b>${c.since}</b> · shift ${c.shift}<br>${c.location}</p>
          <ul class="plain wk" aria-label="Hours this week">${D.week.map((w) => `<li class="${w.s}"><svg viewBox="0 0 30 64" aria-hidden="true"><rect class="wk-t" x="1.5" y="1.5" width="27" height="61" rx="7"/><rect class="wk-v" x="1.5" y="${(62.5 - Math.max(0, (w.h / 10) * 61)).toFixed(1)}" width="27" height="${Math.max(0, (w.h / 10) * 61).toFixed(1)}" rx="7"/></svg><b>${w.d}</b><span class="num">${w.h ? `${w.h}h` : "—"}</span></li>`).join("")}</ul>
          <div class="row-btns"><button type="button" class="btn ink" data-toast="Clocked out at 12:08 · server time">Clock out</button><button type="button" class="btn" data-toast="Correction request opened">Fix a punch</button></div></section>
        <section class="tile kpi skl"><span class="k-l">Headcount</span><span class="k-v num">${k.headcount}</span>${spark(D.headcount12)}<span class="k-s">seats ${k.seats}</span></section>
        <section class="tile kpi teal skl"><span class="k-l">Present today</span><span class="k-v num">${k.present}<small>/${k.headcount}</small></span><span class="k-s">${k.onLeave} on leave · ${k.absent} absent</span></section>
        <section class="tile kpi coral skl"><span class="k-l">Waiting on you</span><span class="k-v num">${k.pending}</span><span class="k-s">1 escalated!</span><button type="button" class="k-go" data-go="approvals" aria-label="Open approvals">${I("chev", 18, 2.6)}</button></section>
        <section class="tile kpi skl"><span class="k-l">Exceptions</span><span class="k-v num">${k.exceptions}</span><span class="k-s">late or missing punches</span></section>
        <section class="tile chart-t skl"><div class="t-h"><div><h2>Net pay per cutoff</h2><p class="t-s">thousands of pesos</p></div><div class="seg" role="group" aria-label="Range"><button type="button" class="on" data-seg>6 cutoffs</button><button type="button" data-seg>Year</button></div></div>${barChart()}</section>
        <section class="tile att-t skl"><div class="t-h"><h2>Who's in</h2></div><div class="att">${donut()}<ul class="plain lgd"><li><i class="sq teal"></i><b>${k.present}</b> present</li><li><i class="sq yellow"></i><b>${k.onLeave}</b> on leave</li><li><i class="sq coral"></i><b>${k.absent}</b> absent</li></ul></div></section>
        <section class="tile appr-t skl"><div class="t-h"><h2>Needs your OK</h2><button type="button" class="lnk" data-go="approvals">See all ${k.pending} ${I("chev", 14, 2.4)}</button></div>
          <ul class="plain rows">${D.approvals.slice(0, 4).map((a) => `<li class="row" data-row>${av(a.ini, KCOL[a.kind])}<div class="row-m"><b>${a.who}</b><span>${a.what}</span></div>${sticker(a.sla, sla(a))}
            <div class="row-a"><button type="button" class="btn sm teal" data-act="approve" aria-label="Approve ${a.who}">${I("check", 16, 2.6)}</button><button type="button" class="btn sm" data-act="decline" aria-label="Decline ${a.who}">${I("x", 16, 2.6)}</button></div><span class="row-done"></span></li>`).join("")}</ul></section>
        <section class="tile run-t teal skl"><div class="t-h"><h2>${I("wallet", 18, 2.4)} Next pay run</h2>${sticker(r.state, "ink")}</div>
          <div class="run-big num">${peso(r.net)}</div><p class="t-s">${r.code} · ${r.period} · pays ${r.pay}</p>
          <ol class="chips-step" aria-label="Stage: computed">${r.stages.slice(0, 5).map((s, i) => `<li class="${i < 1 ? "done" : i === 1 ? "cur" : ""}">${s}</li>`).join("")}</ol>
          <button type="button" class="btn ink w" data-go="payroll">Open the run ${I("chev", 16, 2.4)}</button></section>
        <section class="tile exc-t skl"><div class="t-h"><h2>Exceptions</h2></div><ul class="plain exc">${D.exceptions.map((e) => `<li><span class="exc-b ${/Missing/.test(e.what) ? "coral" : "yellow"}">${/Missing/.test(e.what) ? "!" : "L"}</span><div><b>${e.who}</b><span>${e.what} · ${e.day}</span></div><button type="button" class="btn sm" data-toast="Nudge sent to ${e.who}">Nudge</button></li>`).join("")}</ul></section>
        <section class="tile feed-t skl"><div class="t-h"><h2>What happened</h2>${sticker(`${I("shield", 12, 2.6)} audit chain OK`, "teal")}</div>
          <ol class="plain feed">${D.audit.map((e) => `<li><time class="num">${e.t}</time><span class="fk ${e.kind}"></span><div><b>${e.who}</b> ${e.act.charAt(0).toLowerCase() + e.act.slice(1)} <code>${e.obj}</code></div></li>`).join("")}</ol></section>
      </div></div>`;
  }

  function people() {
    const n = (s) => D.people.filter((p) => p.status === s).length;
    return band("people", "People", `${D.people.length} people across ${D.depts.length} teams`, `<button type="button" class="btn" data-toast="Import template downloaded">${I("upload", 16, 2.2)} Import</button><button type="button" class="btn ink" data-toast="New person form opened">${I("plus", 16, 2.4)} Add person</button>`,
      `<div class="dept-row">${D.depts.map((d) => sticker(`${d.n} · ${d.c}`, "paper")).join("")}</div>`)
      + `<div class="pg" data-scope>
        <div class="tools"><label class="search">${I("search", 18, 2.4)}<span class="sr-only">Search people</span><input type="search" placeholder="Search by name, ID or job…" data-search></label>
          <div class="chips" data-filters role="group" aria-label="Status">${[["all", "Everyone", D.people.length, "paper"], ["active", "Active", n("Active"), "teal"], ["on-leave", "On leave", n("On leave"), "yellow"], ["absent", "Absent", n("Absent"), "coral"], ["onboarding", "New", n("Onboarding"), "lilac"]]
            .map(([v, l, c, col], i) => `<button type="button" class="chip c-${col}${i ? "" : " on"}" data-filter="${v}" aria-pressed="${!i}">${l} <b>${c}</b></button>`).join("")}</div></div>
        <div class="bulk" data-bulk><b><span data-selcount>0</span> picked</b><button type="button" class="btn sm" data-toast="Export queued · the download is logged">${I("download", 14, 2.4)} Export</button><button type="button" class="btn sm" data-toast="Memo drafted (not sent)">Send memo</button><button type="button" class="btn sm" data-toast="Pick a new manager">Move team</button></div>
        <div class="sheet-t"><table class="tbl ppl"><thead><tr><th class="cb"><input type="checkbox" data-check-all aria-label="Select everyone"></th><th><button type="button" data-sort>Name</button></th><th><button type="button" data-sort>Job</button></th><th><button type="button" data-sort>Team</button></th><th class="h-t"><button type="button" data-sort>Type</button></th><th><button type="button" data-sort>Status</button></th><th class="h-t"><button type="button" data-sort>Since</button></th><th><span class="sr-only">Actions</span></th></tr></thead>
          <tbody>${D.people.map((p) => `<tr data-row data-kind="${slug(p.status)}"><td class="cb"><input type="checkbox" data-check aria-label="Select ${p.n}"></td>
            <td data-v="${p.n}"><div class="who">${av(p.ini, SCOL[p.status])}<div><b>${p.n}</b><small>${p.id} · ${p.loc}</small></div></div></td><td>${p.pos}</td><td>${p.dept}</td><td class="h-t">${p.type}</td>
            <td data-v="${p.status}">${sticker(p.status, SCOL[p.status])}</td><td class="h-t num">${p.hired.slice(0, 4)}</td>
            <td class="act"><details class="menu"><summary aria-label="More for ${p.n}">${I("more", 18, 2.6)}</summary><div class="menu-p"><button type="button" data-toast="Profile opened">Open profile</button><button type="button" data-toast="Edit form opened">Edit details</button><button type="button" data-toast="COE drafted">Draft COE</button><button type="button" class="dg" data-toast="Separation checklist started">Start separation</button></div></details></td></tr>`).join("")}</tbody></table>
          <div class="tfoot"><span>1–${D.people.length} of ${D.people.length}</span><div class="pager"><button type="button" class="btn sm" disabled>${I("back", 14, 2.4)} Prev</button><span class="pg-n">1</span><button type="button" class="btn sm" disabled>Next ${I("chev", 14, 2.4)}</button></div></div></div>
        <div class="sticky-cta"><button type="button" class="btn ink w" data-toast="New person form opened">${I("plus", 18, 2.6)} Add person</button></div></div>`;
  }

  function approvals() {
    const n = (k) => D.approvals.filter((a) => a.kind === k).length;
    return band("approvals", "Approvals", "Say yes or no. Oldest-due first.", `<button type="button" class="btn" data-toast="Away mode: Rosa Lim approves for you 24–26 Nov">Going away?</button>`, sticker("1 escalated", "ink", "tilt-l"))
      + `<div class="pg" data-scope>
        <div class="tools"><div class="chips" data-filters role="group" aria-label="Kind">${[["all", "All", D.approvals.length, "paper"], ["leave", "Leave", n("leave"), "teal"], ["overtime", "Overtime", n("overtime"), "yellow"], ["correction", "Corrections", n("correction"), "coral"], ["payroll", "Payroll", n("payroll"), "lilac"]]
          .map(([v, l, c, col], i) => `<button type="button" class="chip c-${col}${i ? "" : " on"}" data-filter="${v}" aria-pressed="${!i}">${l} <b>${c}</b></button>`).join("")}</div></div>
        <div class="cards">${D.approvals.slice().sort((a, b) => b.slaPct - a.slaPct).map((a) => `<article class="card" data-row data-kind="${a.kind}">
          <header class="card-h ${KCOL[a.kind]}">${sticker(KIND[a.kind], "paper")}<span class="due">${a.slaPct >= 100 ? `${I("alert", 14, 2.6)} Escalated` : a.sla}</span></header>
          <div class="card-b"><div class="who">${av(a.ini, KCOL[a.kind])}<div><b>${a.who}</b><small>${a.what}</small></div></div>
            <dl class="kv"><dt>When</dt><dd>${a.when}</dd><dt>Note</dt><dd>“${a.note}”</dd></dl>${slaBar(a)}
            ${a.kind === "payroll" ? `<p class="mini-note">${I("shield", 14, 2.4)} You didn't prepare this run, so you can approve it.</p>` : ""}</div>
          <footer class="card-f"><button type="button" class="btn teal" data-act="approve">${I("check", 16, 2.6)} Approve</button><button type="button" class="btn" data-open="decline">Decline…</button><span class="row-done"></span></footer></article>`).join("")}</div></div>
      <div class="sheet" data-sheet="decline"><div class="dlg" role="dialog" aria-modal="true" aria-labelledby="dc-t"><div class="dlg-h coral"><h2 id="dc-t">Decline this request</h2><button type="button" class="x" data-close aria-label="Close">${I("x", 18, 2.6)}</button></div>
        <div class="dlg-b"><label class="fld"><span>Tell them why (they'll see this)</span><textarea rows="3" placeholder="e.g. We need you for the month-end close. Can you move it to 1 Dec?"></textarea></label>
        <div class="row-btns end"><button type="button" class="btn" data-close>Keep it</button><button type="button" class="btn coral" data-act="decline" data-dismiss>Decline request</button></div></div></div></div>`;
  }

  function payroll() {
    const r = D.run, cur = r.stages.indexOf(r.state);
    return band("payroll", r.code, `${r.group} · ${r.period} · pays ${r.pay}`, `<button type="button" class="btn" data-toast="Recomputed · no change">${I("refresh", 16, 2.2)} Recompute</button><button type="button" class="btn" data-toast="Marked reviewed">Mark reviewed</button><button type="button" class="btn ink" data-open="lock">${I("lock", 16, 2.4)} Lock run</button>`)
      + `<div class="pg">
        <div class="caution" role="note"><span class="caution-i">${I("alert", 22, 2.4)}</span><div><b>Rules unverified — not for production pay.</b> The PH Country Pack hasn't been checked by a payroll specialist. Use these numbers for testing only.</div></div>
        <ol class="steps" aria-label="Run stages">${r.stages.map((s, i) => `<li class="${i < cur ? "done" : i === cur ? "cur" : ""}"${i === cur ? ' aria-current="step"' : ""}><span>${i < cur ? I("check", 14, 3) : i + 1}</span>${s}</li>`).join("")}</ol>
        <div class="totals"><section class="tile"><span class="k-l">Gross</span><span class="k-v num">${peso(r.gross)}</span><span class="k-s">${r.people} people</span></section>
          <section class="tile"><span class="k-l">Deductions</span><span class="k-v num">${peso(r.ded)}</span><span class="k-s">statutory + loans</span></section>
          <section class="tile teal"><span class="k-l">Net pay</span><span class="k-v num">${peso(r.net)}</span><span class="k-s">${sticker(r.delta, "paper")} vs ${peso(r.prev)}</span></section></div>
        <div class="sod">${I("shield", 22, 2.4)}<div><b>Two-person rule.</b> You prepared this run, so another approver must approve it. Computed by ${r.computedBy}.</div></div>
        <section class="tile flat"><div class="t-h"><div><h2>Pay lines</h2><p class="t-s">${r.lines.length} of ${r.people} shown · flagged first</p></div></div>
          <div class="sheet-t scroll"><table class="tbl lines"><thead><tr><th><button type="button" data-sort>Employee</button></th><th class="r"><button type="button" data-sort>Gross</button></th><th class="r"><button type="button" data-sort>Deductions</button></th><th class="r"><button type="button" data-sort>Net</button></th><th>Heads-up</th></tr></thead>
          <tbody>${r.lines.map((l) => `<tr><td><b>${l.n}</b></td><td class="r num">${peso(l.g)}</td><td class="r num">${peso(l.d)}</td><td class="r num"><b>${peso(l.net)}</b></td><td>${l.flag ? sticker(l.flag, "yellow") : "—"}</td></tr>`).join("")}</tbody>
          <tfoot><tr><td><b>Total (14)</b></td><td class="r num"><b>${peso(r.gross)}</b></td><td class="r num"><b>${peso(r.ded)}</b></td><td class="r num"><b>${peso(r.net)}</b></td><td></td></tr></tfoot></table></div></section>
        <section class="tile flat"><div class="t-h"><h2>Earlier runs</h2></div><ul class="plain hist">${D.runHistory.map((h) => `<li><code>${h.code}</code><span>${h.period}</span><span class="num">${h.people} people</span><b class="num">${peso(h.net)}</b>${sticker("Posted", "teal")}</li>`).join("")}</ul></section>
        <div class="sticky-cta"><button type="button" class="btn ink w" data-open="lock">${I("lock", 18, 2.4)} Lock run</button></div></div>
      <div class="sheet" data-sheet="lock"><div class="dlg" role="dialog" aria-modal="true" aria-labelledby="lk-t"><div class="dlg-h yellow"><h2 id="lk-t">${I("lock", 20, 2.4)} Lock ${r.code}?</h2><button type="button" class="x" data-close aria-label="Close">${I("x", 18, 2.6)}</button></div>
        <div class="dlg-b"><p>Once locked, this run is <b>set in stone</b>: amounts, lines and payslips can't change. Any fix goes into a later run as an adjustment.</p>
        <p class="mini-note warn">${I("alert", 14, 2.4)} Rules are unverified, so locking only works in development.</p>
        <label class="ck"><input type="checkbox"> I checked the totals and every flagged line</label>
        <div class="row-btns end"><button type="button" class="btn" data-close>Not yet</button><button type="button" class="btn ink" data-toast="Lock requested · waiting for a second approver" data-dismiss>Lock it</button></div></div></div></div>`;
  }

  function states() {
    return band("states", "States", "Empty, loading, oops, done and form mistakes — the same everywhere.", `<button type="button" class="btn" data-reload>${I("refresh", 16, 2.2)} Simulate loading</button><button type="button" class="btn ink" data-toast="Saved! It's in the audit log.">Pop a toast</button>`)
      + `<div class="pg"><div class="bnrs"><div class="bnr teal" role="note">${I("bell", 18, 2.4)}<div><b>Heads up:</b> payslips for 1–15 Nov are ready to send.</div></div>
          <div class="bnr yellow" role="note">${I("alert", 18, 2.4)}<div><b>Rules unverified.</b> Payroll numbers are for testing only.</div></div>
          <div class="bnr coral" role="alert">${I("x", 18, 2.4)}<div><b>Bank file bounced.</b> Line 7 has a bad account number. <button type="button" class="lnk" data-toast="Opened line 7">Fix line 7</button></div></div></div>
        <div class="st-grid">
          <section class="tile st skl"><div class="st-art yellow">${I("inbox", 34, 2.2)}</div><h2>Inbox zero!</h2><p class="t-s">Nothing's waiting for you. New requests show up here and in your bell.</p><button type="button" class="btn" data-go="approvals">See history</button></section>
          <section class="tile st"><div class="t-h"><h2>Loading…</h2>${sticker("skeleton", "paper")}</div><div class="skel"><i class="w60"></i><i class="w90"></i><i class="w75"></i><div class="sr"><i class="c"></i><i class="w50"></i></div><div class="sr"><i class="c"></i><i class="w70"></i></div></div></section>
          <section class="tile st coral skl"><div class="st-art paper">${I("wifi", 34, 2.2)}</div><h2>Couldn't load attendance</h2><p class="t-s">The server took too long. Nothing was changed.</p><div class="row-btns"><button type="button" class="btn ink" data-toast="Trying again… loaded!">Try again</button><button type="button" class="btn" data-toast="Copied: req 7f3a-91c2">Copy request ID</button></div></section>
          <section class="tile st teal skl"><div class="st-art paper pop">${I("check", 34, 3)}</div><h2>Leave request sent!</h2><p class="t-s">Maria Santos will decide by Fri, 20 Nov. We'll ping you.</p><button type="button" class="btn" data-toast="Request withdrawn">Withdraw</button></section>
        </div>
        <section class="tile flat skl"><div class="t-h"><div><h2>File leave</h2><p class="t-s">Mistakes are shown right under the field and read out to screen readers.</p></div></div>
          <form class="form" novalidate><label class="fld"><span>Leave type</span><select><option>Vacation (8.5 days left)</option><option>Sick (6 days left)</option></select></label>
            <label class="fld bad"><span>From</span><input type="text" value="15 Nov 2026" aria-invalid="true" aria-describedby="b-from"><small id="b-from" class="err">${I("alert", 14, 2.6)} That day is in a locked pay period. Pick 16 Nov or later.</small></label>
            <label class="fld"><span>To</span><input type="text" value="17 Nov 2026"></label>
            <label class="fld bad wide"><span>Reason</span><textarea rows="2" aria-invalid="true" aria-describedby="b-rs"></textarea><small id="b-rs" class="err">${I("alert", 14, 2.6)} Add a short reason (needed for more than 2 days).</small></label>
            <div class="row-btns wide end"><button type="button" class="btn" data-toast="Draft saved">Save draft</button><button type="button" class="btn ink" data-toast="Fix the 2 red fields first">Send request</button></div></form></section></div>`;
  }

  // ---------- shell ----------
  function shell(inner, sid) {
    const tab = (n) => { const go = GO.includes(n.id) ? n.id : "states"; return `<li><a href="#" class="tab c-${BAND[go] || "paper"}" data-go="${go}"${n.id === sid ? ' aria-current="page"' : ""}>${I(n.icon, 17, 2.2)}<span>${n.label}</span>${n.count ? `<b class="cnt">${n.count}</b>` : ""}</a></li>`; };
    const pal = [["Jump to", D.nav.slice(0, 5).map((n) => [n.label, n.icon, GO.includes(n.id) ? n.id : "states"])], ["People", D.people.slice(0, 3).map((p) => [p.n, "user", "people"])], ["Do something", [["Clock out", "clock", null], ["File leave", "cal", "states"], ["Open pay run SM-2026-11B", "wallet", "payroll"]]]];
    return `<div class="bb">
      <header class="top"><a href="#" class="logo" data-go="overview" aria-label="Home"><span class="logo-b">A</span><span class="logo-t"><b>Acme Demo Corporation</b><small>acme-demo</small></span></a>
        ${sticker(`${I("alert", 13, 2.6)} Rules unverified`, "yellow", "tilt-l rules")}
        <div class="top-a"><button type="button" class="srch" data-open="palette">${I("search", 18, 2.4)}<span>Search or do…</span><kbd>Ctrl K</kbd></button>
          <button type="button" class="ib" data-open="notif" aria-label="Notifications, 3 new">${I("bell", 19, 2.2)}<b class="dot">3</b></button>
          <button type="button" class="ib" data-mode-toggle aria-label="Switch light or dark">${I("moon", 19, 2.2)}</button>
          <button type="button" class="me" data-toast="Signed in as Maria Santos · Payroll Admin">${av(D.me.initials, "yellow")}<span>${D.me.name}</span></button>
          <button type="button" class="ib menu-b" data-open="menu" aria-label="Open menu">${I("menu", 20, 2.4)}</button></div></header>
      <nav class="tabs" aria-label="Main"><ul class="plain">${D.nav.map(tab).join("")}</ul></nav>
      <main class="main">${inner}</main>
      <div class="sheet" data-sheet="menu"><div class="dlg menu-s" role="dialog" aria-modal="true" aria-label="Menu"><div class="dlg-h yellow"><h2>Go to</h2><button type="button" class="x" data-close aria-label="Close menu">${I("x", 18, 2.6)}</button></div>
        <ul class="plain grid-menu">${D.nav.map((n) => { const go = GO.includes(n.id) ? n.id : "states"; return `<li><a href="#" class="gm ${BAND[go]}" data-go="${go}"${n.id === sid ? ' aria-current="page"' : ""}>${I(n.icon, 24, 2.2)}<span>${n.label}</span>${n.count ? `<b class="cnt">${n.count}</b>` : ""}</a></li>`; }).join("")}</ul>
        <div class="menu-me">${av(D.me.initials, "yellow")}<div><b>${D.me.name}</b><small>${D.me.title}</small></div><button type="button" class="btn sm" data-mode-toggle>${I("moon", 15, 2.4)} Theme</button></div></div></div>
      <div class="sheet" data-sheet="palette"><div class="dlg pal" role="dialog" aria-modal="true" aria-label="Search and commands"><label class="pal-in">${I("search", 22, 2.4)}<span class="sr-only">Search or run a command</span><input type="text" placeholder="Find a person, a run, or type a command"><kbd>Esc</kbd></label>
        ${pal.map(([g, items]) => `<div class="pal-g"><h3>${g}</h3>${items.map(([l, ic, go]) => `<button type="button" class="pal-i"${go ? ` data-go="${go}"` : ' data-toast="Clocked out at 12:08 · server time"'}>${I(ic, 18, 2.2)}<span>${l}</span>${I("chev", 16, 2.4)}</button>`).join("")}</div>`).join("")}</div></div>
      <div class="sheet" data-sheet="notif"><div class="dlg notif" role="dialog" aria-label="Notifications"><div class="dlg-h teal"><h2>${I("bell", 18, 2.4)} 3 new</h2><button type="button" class="x" data-close aria-label="Close">${I("x", 18, 2.6)}</button></div>
        <ul class="plain nl">${[["Juan dela Cruz filed vacation leave", "10:42", "teal"], ["Pay run SM-2026-11B computed", "10:15", "lilac"], ["Mark Villanueva's correction escalated", "09:00", "coral"]].map(([t, w, c]) => `<li><i class="sq ${c}"></i><div>${t}<small>${w}</small></div></li>`).join("")}</ul>
        <div class="dlg-b"><button type="button" class="btn w" data-toast="All marked read">Mark all read</button></div></div></div>
    </div>`;
  }

  window.CONCEPT = {
    num: "06", name: "Bold Block", tag: "Friendly neo-brutalism",
    desc: "Cream paper, thick ink borders and hard shadows; flat yellow, teal and coral tiles; folder-tab navigation over a big coloured title band. Loud but friendly, built for SME owners.",
    swatches: ["#FFF6E5", "#111111", "#FFD23F", "#1FB5A3", "#FF6B5B"],
    shell, screens: { overview, people, approvals, payroll, states },
    init(root) {
      root.addEventListener("click", (e) => {
        const b = e.target.closest("[data-dismiss]");
        if (b) setTimeout(() => b.closest("[data-sheet]")?.classList.remove("open"), 0);
        // the card that opened the decline dialog is the one to mark
        const o = e.target.closest('[data-open="decline"]');
        if (o) { root.querySelectorAll(".declining").forEach((x) => x.classList.remove("declining")); o.closest("[data-row]")?.classList.add("declining"); }
        if (b && b.dataset.act === "decline") { const c = root.querySelector(".declining"); if (c) c.classList.add("done", "decline"); }
      });
    },
  };
})();
