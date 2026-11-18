// Concept 01 — Ledger: editorial, paper and ink. Serif headlines, hairline rules, dotted leaders, text-only tab bar.
window.CONCEPT = {
  num: "01", name: "Ledger", tag: "Editorial paper-and-ink — payroll reads like a well-set document",
  swatches: ["#F5F0E6", "#1D1B16", "#8A2B1F", "#2F5D3A", "#B98A2E"],
  desc: "Treats HR and payroll as records you can trust. Big serif headlines (Fraunces), Inter for figures, warm paper surface, one oxblood accent used only for actions and attention. Hairline rules and dotted leaders replace cards, so dense lists stay calm. Navigation is a quiet text tab bar with an ink underline.",
  notes: {
    "Navigation": "Bottom tab bar, text labels only (Home · Inbox · Today · Pay · More), role-aware like <code>tabsFor(me)</code>. Detail screens push with a serif back title.",
    "Type & colour": "Fraunces 600 for headlines, Inter 400–600 tabular figures for money. Paper #F5F0E6, ink #1D1B16, oxblood #8A2B1F. AA contrast on all text.",
    "React Native mapping": "Replace <code>Palette</code> in <code>ui/theme.tsx</code>; add <code>expo-font</code> Fraunces; <code>Rule</code> and <code>Leader</code> components replace <code>Card</code> in <code>ui/kit.tsx</code>. No new deps beyond the font.",
    "Web & tablet": "Wide screens become a two-column broadsheet: masthead + section nav across the top, list column and a reading column for the record. Tab bar turns into the masthead nav.",
    "Best for": "Payroll officers and auditors who read figures closely. Weaker for at-a-glance ops monitoring.",
  },
  tabs(cur) {
    const t = [["home", "Home"], ["approvals", "Inbox"], ["ops", "Today"], ["payroll", "Pay"], ["states", "More"]];
    return `<nav class="tb">${t.map(([k, l]) => `<button data-go="${k}" class="${k === cur ? "on" : ""}" ${k === cur ? 'aria-current="page"' : ""}>${l}${k === "approvals" ? "<sup>6</sup>" : ""}</button>`).join("")}</nav>`;
  },
  screens: {
    home: (D) => `
      ${sb()}
      <div class="mast"><span>${D.today}</span><span>${D.company}</span></div>
      <h1 class="hl">Good morning,<br><em>${D.me.first}.</em></h1>
      <section class="clock">
        <div class="k">Time clock · ${D.clock.shift}</div>
        <div class="big">In since <b>${D.clock.since}</b></div>
        <div class="sub">${D.clock.worked} worked · ${D.clock.location}</div>
        <div class="row2"><button class="ink" data-toast="Clocked out 12:08 · server time">Clock out</button><button class="ghost" data-toast="Correction form opened">Request correction</button></div>
      </section>
      <h2 class="sh">This week</h2>
      <div class="week">${D.week.map((w) => `<div class="${w.s}"><i style="height:${w.h * 6}px"></i><span>${w.d}</span><b>${w.h ? w.h.toFixed(1) : "—"}</b></div>`).join("")}</div>
      <h2 class="sh">Leave balance</h2>
      ${D.leave.map((l) => `<div class="lead"><span>${l.type}</span><i></i><b>${l.bal}</b><small>/ ${l.of} ${l.unit}</small></div>`).join("")}
      <button class="link" data-toast="Leave request form opened">File a leave request →</button>
      <h2 class="sh">Latest payslip</h2>
      <div class="receipt">
        <div class="lead"><span>Period</span><i></i><b>${D.payslip.period}</b></div>
        <div class="lead"><span>Gross</span><i></i><b>₱${D.payslip.gross}</b></div>
        <div class="lead"><span>Deductions</span><i></i><b>−₱${D.payslip.ded}</b></div>
        <div class="lead tot"><span>Net pay</span><i></i><b>₱${D.payslip.net}</b></div>
        <button class="link" data-toast="Payslip PDF → share sheet">Open PDF →</button>
      </div>`,
    approvals: (D) => `
      ${sb()}
      <div class="mast"><span>Inbox</span><span>${D.approvals.length} waiting</span></div>
      <h1 class="hl sm">Approvals</h1>
      <div class="chips">${["all", "leave", "overtime", "correction", "payroll"].map((k, i) => `<button data-filter="${k}" class="${i ? "" : "on"}">${k === "all" ? "All" : KIND[k]}</button>`).join("")}</div>
      ${D.approvals.map((a) => `
        <article class="ap" data-row data-kind="${a.kind}">
          <div class="aph"><span class="kind">${KIND[a.kind]}</span><span class="sla ${a.slaPct >= 75 ? "hot" : ""}">${a.sla}</span></div>
          <h3>${a.what}</h3>
          <p>${a.who} · ${a.when}</p>
          <p class="q">“${a.note}”</p>
          ${a.kind === "payroll" ? `<p class="sod">You prepared this run, so it routes to another approver.</p>` : `<div class="row2"><button class="ink" data-act="approve">Approve</button><button class="ghost" data-act="decline">Decline</button></div>`}
        </article>`).join("")}`,
    ops: (D) => `
      ${sb()}
      <div class="mast"><span>Operations</span><span>${D.today}</span></div>
      <h1 class="hl sm">Today at ${D.company.split(" ")[0]}</h1>
      <div class="cols">
        <div><b>${D.kpi.present}</b><span>of ${D.kpi.headcount} present</span></div>
        <div><b>${D.kpi.pending}</b><span>approvals waiting</span></div>
        <div><b>${D.kpi.exceptions}</b><span>attendance exceptions</span></div>
      </div>
      <h2 class="sh">Net pay by period <small>₱ thousands</small></h2>
      <div class="chart">${CH.line(D.netTrend.map((x) => x.v), 300, 90, "#8A2B1F", "rgba(138,43,31,.07)", 2, true)}<div class="ax">${D.netTrend.map((x) => `<span>${x.p}</span>`).join("")}</div></div>
      <h2 class="sh">Pay run SM-11B</h2>
      <ol class="pipe">${D.run.stages.map((s, i) => `<li class="${i < 2 ? "done" : i === 2 ? "next" : ""}">${s}</li>`).join("")}</ol>
      <h2 class="sh">Exceptions</h2>
      ${D.exceptions.map((x) => `<div class="lead"><span>${x.who}</span><i></i><b>${x.what}</b><small>${x.day}</small></div>`).join("")}
      <h2 class="sh">The wire <small>audit chain verified 02:00</small></h2>
      ${D.events.map((e) => `<div class="wire"><time>${e.t}</time><code>${e.e}</code><span>${e.by}</span></div>`).join("")}`,
    payroll: (D) => `
      ${sb()}
      <button class="bk" data-go="ops">‹ Pay runs</button>
      <div class="warn">Statutory rules unverified — development only</div>
      <div class="mast"><span>${D.run.group}</span><span>${D.run.code}</span></div>
      <h1 class="hl sm">${D.run.period}</h1>
      <p class="dek">Pay date ${D.run.pay} · ${D.run.people} people · state <b>${D.run.state}</b></p>
      <ol class="pipe">${D.run.stages.map((s, i) => `<li class="${i < 2 ? "done" : i === 2 ? "next" : ""}">${s}</li>`).join("")}</ol>
      <div class="receipt">
        <div class="lead"><span>Gross</span><i></i><b>₱${D.run.gross}</b></div>
        <div class="lead"><span>Deductions</span><i></i><b>−₱${D.run.ded}</b></div>
        <div class="lead tot"><span>Net</span><i></i><b>₱${D.run.net}</b></div>
        <div class="lead"><span>vs Nov A</span><i></i><b>${D.run.delta}</b></div>
      </div>
      <h2 class="sh">Lines <small>5 of 14</small></h2>
      <table class="tbl"><thead><tr><th>Person</th><th>Gross</th><th>Net</th></tr></thead><tbody>
      ${D.run.lines.map((l) => `<tr><td>${l.n}${l.flag ? `<em>${l.flag}</em>` : ""}</td><td>${l.g}</td><td>${l.net}</td></tr>`).join("")}</tbody></table>
      <p class="sod">Prepared by ${D.run.preparedBy} (you) · computed by ${D.run.computedBy}. Review, approve and lock are offered only to someone else.</p>
      <div class="row2"><button class="ink" data-toast="Register CSV → share sheet">Export register</button><button class="ghost" data-toast="Variance vs Nov A opened">Compare</button></div>`,
    states: (D) => `
      ${sb()}
      <div class="mast"><span>States</span><span>reference</span></div>
      <h1 class="hl sm">Every state, set in type</h1>
      <div class="st"><div class="k">Empty</div><h3>Nothing waits for you.</h3><p>New requests from your team appear here.</p></div>
      <div class="st"><div class="k">Loading</div><div class="sk w80"></div><div class="sk w60"></div><div class="sk w70"></div></div>
      <div class="st err"><div class="k">Error</div><h3>The server didn’t answer.</h3><p>Check the server address or your connection. Nothing was saved.</p><button class="ink" data-toast="Retrying…">Try again</button></div>
      <div class="st ok"><div class="k">Success</div><h3>Leave filed.</h3><p>Sent to Ramon Cruz · reference LV-0192.</p></div>
      <div class="st"><div class="k">Locked</div><h3>Run SM-11A is locked.</h3><p>Locked runs never change. Corrections go in the next run.</p></div>`,
  },
};
function sb() { return `<div class="sbar"><b>9:41</b><span>${I("wifi", 14)} 100%</span></div>`; }
