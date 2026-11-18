// Concept 02 — Bento Soft: modular tiles of different sizes, pastel tints, floating pill tab bar.
const av = (ini, c) => `<span class="av" style="background:${c}">${ini}</span>`;
const AVC = ["#E9E3FF", "#DDF5EA", "#FFE7D6", "#DCEBFF", "#FFE0EA", "#F3F0D8"];
window.CONCEPT = {
  num: "02", name: "Bento Soft", tag: "Friendly modular tiles — every widget is one glance",
  swatches: ["#F3F4F8", "#E9E3FF", "#DDF5EA", "#FFE7D6", "#5B4BDB", "#14151A"],
  desc: "A consumer-grade feel for an HR app employees open daily. The home and ops screens are bento grids where tile size follows importance (the clock is the biggest tile). Soft pastel tints code each domain — lavender for time, mint for leave, peach for pay, sky for people — and a floating pill tab bar keeps thumbs close to the main actions.",
  notes: {
    "Navigation": "Floating pill tab bar with icons + active label; a centre “+” action opens a quick sheet (clock in, file leave, request overtime).",
    "Type & colour": "Manrope 600–800, numbers large and rounded. Neutral #F3F4F8 base, four domain tints, one violet #5B4BDB action colour. Text on tints stays #14151A for AA.",
    "React Native mapping": "<code>Tile</code> component with <code>span</code> prop on a 2-column flex-wrap grid; pill bar as a custom <code>tabBar</code> in the shell with <code>BlurView</code> optional. Rings and bars via <code>react-native-svg</code> (already installed).",
    "Web & tablet": "Bento grid reflows from 2 to 4–6 columns; the floating pill becomes a left rail of icon pills. Tables need a denser tile variant on web.",
    "Best for": "Employees and managers; highest delight. Staff tables need a denser mode.",
  },
  tabs(cur) {
    const t = [["home", "home", "Home"], ["approvals", "inbox", "Inbox"], ["ops", "grid", "Ops"], ["payroll", "wallet", "Pay"]];
    const b = (k, ic, l) => `<button data-go="${k}" class="${k === cur ? "on" : ""}" aria-label="${l}">${I(ic, 20)}${k === cur ? `<span>${l}</span>` : ""}${k === "approvals" ? "<i>6</i>" : ""}</button>`;
    return `<nav class="pill">${t.slice(0, 2).map((x) => b(...x)).join("")}<button class="fab" data-open="quick" aria-label="Quick actions">${I("plus", 22, 2.4)}</button>${t.slice(2).map((x) => b(...x)).join("")}</nav>
    <div data-sheet="quick"><div class="scrim" data-close></div><div class="sheet"><div class="grab"></div><h3>Quick actions</h3>
      ${[["clock", "Clock out", "#E9E3FF"], ["cal", "File leave", "#DDF5EA"], ["zap", "Request overtime", "#FFE7D6"], ["file", "Upload document", "#DCEBFF"]].map(([i, l, c]) => `<button class="qa" data-toast="${l}" style="--t:${c}">${I(i)}<span>${l}</span>${I("chev", 16)}</button>`).join("")}
      <button class="qx" data-close>Close</button></div></div>`;
  },
  screens: {
    home: (D) => `
      ${sb()}
      <header class="hd">${av(D.me.initials, "#E9E3FF")}<div><small>${D.today}</small><h1>Hi, ${D.me.first}</h1></div><button class="ib" data-toast="3 new notifications">${I("bell")}<i></i></button></header>
      <div class="bento">
        <section class="t big lav">
          <div class="tl">${I("clock", 16)} Time clock</div>
          <div class="clk"><b>${D.clock.since}</b><span>clocked in</span></div>
          <div class="ring">${CH.ring(47, 92, 10, "#5B4BDB", "rgba(91,75,219,.15)")}<span>${D.clock.worked}<small>of 9h</small></span></div>
          <button class="act" data-toast="Clocked out · server time">Clock out</button>
        </section>
        <section class="t mint"><div class="tl">Vacation</div><b class="n">${D.leave[0].bal}</b><small>days left</small></section>
        <section class="t sky"><div class="tl">Sick</div><b class="n">${D.leave[1].bal}</b><small>days left</small></section>
        <section class="t wide peach"><div class="tl">${I("wallet", 16)} Payslip · ${D.payslip.period}</div><div class="pay"><b>₱${D.payslip.net}</b><button class="mini" data-toast="Payslip PDF → share sheet">PDF</button></div><small>Net pay · paid ${D.payslip.paid}</small></section>
        <section class="t wide"><div class="tl">This week</div>${CH.bars(D.week.map((w) => w.h || 0.2), 290, 54, "#D7D9E3", "#5B4BDB", 10, 6)}<div class="ax">${D.week.map((w) => `<span>${w.d}</span>`).join("")}</div></section>
      </div>`,
    approvals: (D) => `
      ${sb()}
      <header class="hd"><div><small>Manager</small><h1>Inbox</h1></div><span class="cnt">${D.approvals.length}</span></header>
      <div class="seg">${["all", "leave", "overtime", "correction", "payroll"].map((k, i) => `<button data-filter="${k}" class="${i ? "" : "on"}">${k === "all" ? "All" : KIND[k]}</button>`).join("")}</div>
      ${D.approvals.map((a, i) => `
        <article class="card" data-row data-kind="${a.kind}">
          <div class="ch">${av(a.ini, AVC[i])}<div><b>${a.who}</b><small>${KIND[a.kind]} · ${a.when}</small></div><span class="slap ${a.slaPct >= 75 ? "hot" : ""}">${a.sla}</span></div>
          <p class="what">${a.what}</p><p class="note">${a.note}</p>
          <div class="bar"><i style="width:${a.slaPct}%"></i></div>
          ${a.kind === "payroll" ? `<p class="sod">${I("shield", 14)} You prepared this run — another approver must act.</p>` : `<div class="btns"><button class="no" data-act="decline">${I("x", 18)} Decline</button><button class="yes" data-act="approve">${I("check", 18)} Approve</button></div>`}
        </article>`).join("")}`,
    ops: (D) => `
      ${sb()}
      <header class="hd"><div><small>${D.company}</small><h1>Operations</h1></div><button class="ib" data-toast="Search opened">${I("search")}</button></header>
      <div class="bento">
        <section class="t lav"><div class="tl">Present</div><div class="dn">${CH.donut([[D.kpi.present, "#5B4BDB"], [D.kpi.onLeave, "#9EE0C1"], [D.kpi.absent, "#FFB38A"]], 78, 12, "rgba(0,0,0,.05)")}<b>${D.kpi.present}<small>/${D.kpi.headcount}</small></b></div></section>
        <section class="t peach"><div class="tl">Waiting</div><b class="n">${D.kpi.pending}</b><small>approvals</small><button class="mini" data-go="approvals">Open</button></section>
        <section class="t wide"><div class="tl">Net pay trend <small>₱k</small></div>${CH.line(D.netTrend.map((x) => x.v), 290, 70, "#5B4BDB", "rgba(91,75,219,.10)", 2.5, true)}</section>
        <section class="t wide mint"><div class="tl">Pay run SM-11B · ${D.run.state}</div><div class="dots">${D.run.stages.map((s, i) => `<span class="${i < 2 ? "d" : i === 2 ? "c" : ""}" title="${s}"></span>`).join("")}</div><div class="dl"><span>draft</span><span>posted</span></div><button class="mini" data-go="payroll">View run</button></section>
        <section class="t sky"><div class="tl">Headcount</div>${CH.bars(D.headcount12, 120, 50, "rgba(20,21,26,.15)", "#14151A", 3, 2)}<small>+4 in 12 mo</small></section>
        <section class="t"><div class="tl">Exceptions</div><b class="n">${D.kpi.exceptions}</b>${D.exceptions.slice(0, 2).map((x) => `<small class="ex">${x.who.split(" ")[0]} · ${x.what}</small>`).join("")}</section>
        <section class="t wide"><div class="tl">${I("shield", 14)} Activity · chain verified 02:00</div>${D.events.slice(0, 4).map((e) => `<div class="ev"><time>${e.t}</time><span>${e.e}</span></div>`).join("")}</section>
      </div>`,
    payroll: (D) => `
      ${sb()}
      <header class="hd"><button class="ib" data-go="ops" aria-label="Back">${I("back")}</button><div><small>${D.run.code}</small><h1>Pay run</h1></div></header>
      <div class="banner">${I("alert", 16)} Rules unverified · development only</div>
      <section class="hero"><small>${D.run.period} · pays ${D.run.pay}</small><b>₱${D.run.net}</b><span>net to ${D.run.people} people · <em>${D.run.delta}</em> vs Nov A</span>
        <div class="dots lg">${D.run.stages.map((s, i) => `<span class="${i < 2 ? "d" : i === 2 ? "c" : ""}"></span>`).join("")}</div><div class="stg">Computed → next: <b>Reviewed</b></div></section>
      <div class="two"><div class="t sm"><small>Gross</small><b>₱${D.run.gross}</b></div><div class="t sm"><small>Deductions</small><b>₱${D.run.ded}</b></div></div>
      <h2 class="sh">People <span>5 of 14</span></h2>
      ${D.run.lines.map((l, i) => `<div class="li">${av(l.n.split(" ").map((x) => x[0]).join("").slice(0, 2), AVC[i])}<div><b>${l.n}</b><small>Gross ${l.g}${l.flag ? ` · <em>${l.flag}</em>` : ""}</small></div><span>₱${l.net}</span></div>`).join("")}
      <p class="sod">${I("shield", 14)} You prepared this run. Approve and lock appear only for another approver.</p>
      <button class="act full" data-toast="Register CSV → share sheet">Export register</button>`,
    states: (D) => `
      ${sb()}
      <header class="hd"><div><small>Reference</small><h1>States</h1></div></header>
      <div class="bento">
        <section class="t wide mint cen"><div class="emo">${I("check", 30, 2.2)}</div><b>All caught up</b><small>Nothing waits for your approval.</small></section>
        <section class="t wide"><div class="sk a"></div><div class="sk b"></div><div class="sk c"></div></section>
        <section class="t wide peach"><div class="tl">${I("wifi", 16)} Can’t reach the server</div><small>Check your connection or the server address. Nothing was saved.</small><button class="act" data-toast="Retrying…">Try again</button></section>
        <section class="t wide lav"><div class="tl">${I("check", 16)} Leave filed</div><small>Sent to Ramon Cruz · LV-0192</small></section>
        <section class="t wide sky"><div class="tl">${I("lock", 16)} Run SM-11A locked</div><small>Locked runs never change.</small></section>
      </div>`,
  },
};
function sb() { return `<div class="sbar"><b>9:41</b><span>${I("wifi", 14)} 100%</span></div>`; }
