// Concept 05 — Blocktype: neo-brutalism. Thick borders, offset shadows, flat primaries, big grotesk type, square Y/N buttons.
window.CONCEPT = {
  num: "05", name: "Blocktype", tag: "Neo-brutalist blocks — loud, honest, impossible to mis-tap",
  swatches: ["#FFFDF5", "#111111", "#FFD23F", "#3A86FF", "#FF5D8F", "#06D6A0"],
  desc: "Bold and unmistakable. Every element is a flat block with a 2.5px black border and a hard offset shadow; pressing a button visibly pushes it into its shadow. Space Grotesk at heavy weights, flat primaries per meaning (yellow = attention, blue = action, pink = decline, green = done). Approvals sit on one line each with large square Y/N buttons — the fastest one-thumb triage of all the concepts.",
  notes: {
    "Navigation": "Bottom block tab bar (icon + label, active block lifts). Inline row actions instead of detail screens for quick approvals; long-press opens detail.",
    "Type & colour": "Space Grotesk 500–700. Cream #FFFDF5, ink #111, yellow #FFD23F, blue #3A86FF, pink #FF5D8F, green #06D6A0. Black text on every fill ≥ 7:1.",
    "React Native mapping": "Pure <code>View</code> borders + an offset shadow <code>View</code> behind (no platform shadow differences between iOS/Android/web). <code>Pressable</code> translate on press. No new deps besides the font.",
    "Web & tablet": "Blocks tile into a wide grid easily, but long payroll tables at desktop size feel heavy. Tab bar becomes a block sidebar.",
    "Best for": "Field and shop-floor employees, quick manager triage. Risky for an enterprise buyer's first impression; payroll tables feel heavy.",
  },
  tabs(cur) {
    const t = [["home", "home", "Me"], ["approvals", "inbox", "Inbox"], ["ops", "chart", "Ops"], ["payroll", "wallet", "Pay"], ["states", "more", "More"]];
    return `<nav class="tb">${t.map(([k, ic, l]) => `<button data-go="${k}" class="${k === cur ? "on" : ""}">${I(ic, 20, 2.2)}<span>${l}</span>${k === "approvals" ? "<i>6</i>" : ""}</button>`).join("")}</nav>`;
  },
  screens: {
    home: (D) => `
      ${sb()}
      <header class="hd"><h1>HEY ${D.me.first.toUpperCase()}</h1><span class="stk">${D.today.slice(5)}</span></header>
      <section class="blk y clock"><span class="lb">TIME CLOCK</span><b>IN · ${D.clock.since}</b><small>${D.clock.shift} · ${D.clock.worked} worked</small></section>
      <button class="big blue" data-toast="CLOCKED OUT 12:08">CLOCK OUT →</button>
      <div class="g2">
        ${D.leave.slice(0, 2).map((l, i) => `<section class="blk ${i ? "p" : "g"}"><span class="lb">${l.type.toUpperCase()}</span><b class="n">${l.bal}</b><small>/ ${l.of} DAYS</small></section>`).join("")}
      </div>
      <section class="blk"><span class="lb">THIS WEEK</span><div class="wk">${D.week.map((w) => `<div><i style="height:${Math.max(4, w.h * 6)}px" class="${w.s}"></i><span>${w.d}</span></div>`).join("")}</div></section>
      <section class="blk w"><span class="lb">PAYSLIP ${D.payslip.period}</span><b class="n">₱${D.payslip.net}</b><button class="sm" data-toast="PDF → SHARE">PDF ↓</button></section>`,
    approvals: (D) => `
      ${sb()}
      <header class="hd"><h1>INBOX</h1><span class="stk p">${D.approvals.length} WAITING</span></header>
      <div class="fl">${["all", "leave", "overtime", "correction", "payroll"].map((k, i) => `<button data-filter="${k}" class="${i ? "" : "on"}">${k === "all" ? "ALL" : KIND[k].toUpperCase()}</button>`).join("")}</div>
      ${D.approvals.map((a) => `
        <div class="rw blk" data-row data-kind="${a.kind}">
          <div class="rt"><span class="tg ${a.kind}">${KIND[a.kind].toUpperCase()}</span><b>${a.who}</b><small>${a.what.split(" · ")[1] || a.what} · ${a.when}</small>${a.slaPct >= 75 ? `<em>⚠ ${a.sla.toUpperCase()}</em>` : `<em class="ok">${a.sla}</em>`}</div>
          ${a.kind === "payroll" ? `<div class="sodb">NOT<br>YOU</div>` : `<div class="yn"><button class="y" data-act="approve" aria-label="Approve">${I("check", 22, 3)}</button><button class="n" data-act="decline" aria-label="Decline">${I("x", 22, 3)}</button></div>`}
        </div>`).join("")}
      <p class="hint">“NOT YOU” = you prepared this pay run; another approver decides (separation of duties).</p>`,
    ops: (D) => `
      ${sb()}
      <header class="hd"><h1>OPS</h1><span class="stk">ACME · DEV</span></header>
      <div class="g2">
        <section class="blk g"><span class="lb">PRESENT</span><b class="n">${D.kpi.present}<small>/${D.kpi.headcount}</small></b></section>
        <button class="blk y" data-go="approvals"><span class="lb">WAITING</span><b class="n">${D.kpi.pending}</b></button>
        <section class="blk p"><span class="lb">EXCEPTIONS</span><b class="n">${D.kpi.exceptions}</b></section>
        <section class="blk b"><span class="lb">NEXT PAY</span><b class="n s">${D.kpi.nextPay.toUpperCase()}</b></section>
      </div>
      <section class="blk"><span class="lb">NET PAY ₱K · 6 PERIODS</span>${CH.bars(D.netTrend.map((x) => x.v - 340), 290, 80, "#111", "#3A86FF", 8, 0)}<div class="ax">${D.netTrend.map((x) => `<span>${x.p.toUpperCase()}</span>`).join("")}</div></section>
      <section class="blk"><span class="lb">EXCEPTIONS TODAY</span>${D.exceptions.map((x) => `<div class="ex"><b>${x.who}</b><span>${x.what}</span></div>`).join("")}</section>
      <section class="blk dk"><span class="lb">AUDIT FEED · CHAIN ✓</span>${D.events.slice(0, 4).map((e) => `<div class="ev"><time>${e.t}</time>${e.e}</div>`).join("")}</section>`,
    payroll: (D) => `
      ${sb()}
      <header class="hd"><button class="bk" data-go="ops" aria-label="Back">${I("back", 20, 2.6)}</button><h1>${D.run.code.slice(3)}</h1></header>
      <div class="warn">⚠ RULES UNVERIFIED — DEV ONLY</div>
      <section class="blk w"><span class="lb">${D.run.period.toUpperCase()} · PAYS ${D.run.pay.toUpperCase()}</span><b class="n">₱${D.run.net}</b><small>NET · ${D.run.people} PEOPLE · ${D.run.delta}</small></section>
      <div class="stp">${D.run.stages.map((s, i) => `<span class="${i < 2 ? "d" : i === 2 ? "c" : ""}">${s.slice(0, 4).toUpperCase()}</span>`).join("")}</div>
      <div class="g2"><section class="blk"><span class="lb">GROSS</span><b>₱${D.run.gross}</b></section><section class="blk"><span class="lb">DEDUCTIONS</span><b>₱${D.run.ded}</b></section></div>
      <table class="tbl"><thead><tr><th>PERSON</th><th>NET</th></tr></thead><tbody>${D.run.lines.map((l) => `<tr><td>${l.n}${l.flag ? ` <i>${l.flag}</i>` : ""}</td><td>${l.net}</td></tr>`).join("")}</tbody></table>
      <div class="sod">YOU PREPARED THIS RUN → APPROVE / LOCK ARE SOMEONE ELSE’S BUTTONS.</div>
      <button class="big" data-toast="REGISTER CSV → SHARE">EXPORT REGISTER ↓</button>`,
    states: () => `
      ${sb()}
      <header class="hd"><h1>STATES</h1></header>
      <section class="blk g"><span class="lb">EMPTY</span><b>INBOX ZERO.</b><small>NEW REQUESTS SHOW UP HERE.</small></section>
      <section class="blk"><span class="lb">LOADING</span><div class="ld"><i></i><i></i><i></i></div></section>
      <section class="blk p"><span class="lb">ERROR</span><b>NO CONNECTION.</b><small>NOTHING WAS SAVED.</small><button class="big blue" data-toast="RETRYING…">TRY AGAIN</button></section>
      <section class="blk y"><span class="lb">SUCCESS</span><b>LEAVE FILED ✓</b><small>LV-0192 → RAMON CRUZ</small></section>`,
  },
};
function sb() { return `<div class="sbar"><b>9:41</b><span>${I("wifi", 14)} 100%</span></div>`; }
