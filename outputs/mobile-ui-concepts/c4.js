// Concept 04 — Harbor Glass: deep gradient, frosted glass panels, card-stack approvals, carousels, vertical stepper.
window.CONCEPT = {
  num: "04", name: "Harbor Glass", tag: "Premium translucent layers — one focused task at a time",
  swatches: ["#0B1640", "#123E6B", "#1BA39C", "#F6C26B", "#FFFFFF"],
  desc: "A premium, calm dark theme: a deep indigo-to-teal gradient with frosted glass panels and a soft glow behind the one number that matters on each screen. Approvals become a focused card stack (one decision at a time, with the queue peeking underneath). Overviews use horizontal carousels so the phone shows depth without crowding, and the pay run is a vertical stepper.",
  notes: {
    "Navigation": "Translucent bottom tab bar with icon + label; approvals open as a focused stack (swipe = decide, buttons for accessibility). Context carousels on Home and Ops.",
    "Type & colour": "Inter 500–800. Gradient #0B1640 → #123E6B → #1BA39C, glass rgba(255,255,255,.10) with 1px light border, gold #F6C26B for attention. White text ≥ 7:1 on the darkest stop; glass panels keep ≥ 4.5:1.",
    "React Native mapping": "<code>expo-linear-gradient</code> + <code>expo-blur</code> (BlurView) for glass; on Android, blur falls back to a solid translucent fill. Card stack with <code>react-native-gesture-handler</code>. Two new deps.",
    "Web & tablet": "Glass needs care on web (backdrop-filter is fine in modern browsers); card stack becomes a list + focused card side by side. Blur is costlier on low-end Android.",
    "Best for": "Employees and managers on modern phones. Blur cost on low-end Android and lower density for staff tables are the trade-offs.",
  },
  tabs(cur) {
    const t = [["home", "home", "Home"], ["approvals", "inbox", "Approvals"], ["ops", "chart", "Overview"], ["payroll", "wallet", "Payroll"], ["states", "more", "More"]];
    return `<nav class="tb">${t.map(([k, ic, l]) => `<button data-go="${k}" class="${k === cur ? "on" : ""}">${I(ic, 22)}<span>${l}</span>${k === "approvals" ? "<i>6</i>" : ""}</button>`).join("")}</nav>`;
  },
  screens: {
    home: (D) => `
      ${sb()}
      <header class="hd"><div><small>${D.today}</small><h1>Good morning, ${D.me.first}</h1></div><span class="av">${D.me.initials}</span></header>
      <section class="glass hero">
        <div class="glow"></div>
        <small>On the clock since</small><b class="xl">${D.clock.since}</b>
        <div class="chips"><span>${D.clock.shift}</span><span>${D.clock.worked}</span><span>Server time</span></div>
        <button class="cta" data-toast="Clocked out · 12:08">Clock out</button>
      </section>
      <h2 class="sh">At a glance</h2>
      <div class="car">
        ${D.leave.map((l) => `<div class="glass mini"><small>${l.type}</small><b>${l.bal}</b><span>of ${l.of} days</span><div class="bar"><i style="width:${(l.bal / l.of) * 100}%"></i></div></div>`).join("")}
        <div class="glass mini gold"><small>Payslip</small><b>₱28.4k</b><span>${D.payslip.period}</span></div>
      </div>
      <h2 class="sh">This week</h2>
      <section class="glass wk">${D.week.map((w) => `<div><i style="height:${Math.max(3, w.h * 7)}px" class="${w.s}"></i><span>${w.d}</span></div>`).join("")}</section>
      <button class="ghost" data-toast="Leave request form">${I("cal", 18)} File a leave request</button>`,
    approvals: (D) => `
      ${sb()}
      <header class="hd"><div><small>Your queue</small><h1>Approvals</h1></div><span class="pill">1 of ${D.approvals.length}</span></header>
      <div class="seg">${["all", "leave", "overtime", "correction"].map((k, i) => `<button data-filter="${k}" class="${i ? "" : "on"}">${k === "all" ? "All" : KIND[k]}</button>`).join("")}</div>
      <div class="stack">
        ${D.approvals.map((a, i) => `
        <article class="glass sc ${i === 0 ? "top" : ""}" data-row data-kind="${a.kind}">
          <div class="sch"><span class="av sm">${a.ini}</span><div><b>${a.who}</b><small>${KIND[a.kind]}</small></div><span class="sla ${a.slaPct >= 75 ? "hot" : ""}">${a.sla}</span></div>
          ${i === 0 ? `<h3>${a.what}</h3><p class="when">${I("cal", 16)} ${a.when}</p><p class="nt">“${a.note}”</p>
            <div class="meta"><div><small>Balance after</small><b>5.5 days</b></div><div><small>Team out that week</small><b>1 of 4</b></div></div>
            <div class="dec"><button class="no" data-act="decline" aria-label="Decline">${I("x", 26, 2.2)}</button><span>swipe or tap</span><button class="yes" data-act="approve" aria-label="Approve">${I("check", 26, 2.4)}</button></div>`
          : `<p class="one">${a.what} · ${a.when}</p>${a.kind === "payroll" ? `<p class="sod">${I("shield", 14)} You prepared this run — routed to another approver</p>` : ""}`}
        </article>`).join("")}
      </div>`,
    ops: (D) => `
      ${sb()}
      <header class="hd"><div><small>${D.company}</small><h1>Overview</h1></div><button class="ic" data-toast="Search">${I("search")}</button></header>
      <section class="glass hero c">
        <div class="glow t"></div>
        <div class="dnw">${CH.donut([[D.kpi.present, "#5EE6C9"], [D.kpi.onLeave, "#F6C26B"], [D.kpi.absent, "#FF8A8A"]], 132, 14, "rgba(255,255,255,.1)")}<div><b>${D.kpi.present}</b><small>of ${D.kpi.headcount} in today</small></div></div>
        <div class="lg"><span><i style="background:#5EE6C9"></i>Present ${D.kpi.present}</span><span><i style="background:#F6C26B"></i>Leave ${D.kpi.onLeave}</span><span><i style="background:#FF8A8A"></i>Absent ${D.kpi.absent}</span></div>
      </section>
      <div class="car">
        <button class="glass mini" data-go="approvals"><small>Approvals</small><b>${D.kpi.pending}</b><span>1 escalated</span></button>
        <div class="glass mini"><small>Exceptions</small><b>${D.kpi.exceptions}</b><span>2 late · 1 missing</span></div>
        <div class="glass mini gold"><small>Next pay</small><b>${D.kpi.nextPay}</b><span>SM-11B ${D.kpi.runState}</span></div>
        <div class="glass mini"><small>Seats</small><b>14</b><span>of 25</span></div>
      </div>
      <section class="glass pad"><div class="row"><b>Net pay</b><small>₱ thousands · 6 periods</small></div>${CH.line(D.netTrend.map((x) => x.v), 300, 80, "#5EE6C9", "rgba(94,230,201,.12)", 2.5, true)}</section>
      <section class="glass pad"><div class="row"><b>Activity</b><small>${I("shield", 12)} chain verified</small></div>${D.events.slice(0, 4).map((e) => `<div class="ev"><i></i><div><span>${e.e}</span><small>${e.by} · ${e.t}</small></div></div>`).join("")}</section>`,
    payroll: (D) => `
      ${sb()}
      <header class="hd"><button class="ic" data-go="ops" aria-label="Back">${I("back")}</button><div><small>${D.run.code}</small><h1>${D.run.period}</h1></div></header>
      <div class="warn">${I("alert", 16)} Statutory rules unverified · development only</div>
      <section class="glass hero c"><div class="glow"></div><small>Net pay · ${D.run.people} people</small><b class="xl">₱${D.run.net}</b><span class="delta">${D.run.delta} vs previous</span>
        <div class="two"><div><small>Gross</small><b>₱${D.run.gross}</b></div><div><small>Deductions</small><b>₱${D.run.ded}</b></div></div></section>
      <section class="glass pad"><b>Progress</b>
        <ol class="vs">${D.run.stages.slice(0, 5).map((s, i) => `<li class="${i < 2 ? "d" : i === 2 ? "c" : ""}"><i></i><div><b>${s[0].toUpperCase() + s.slice(1)}</b><small>${i === 0 ? `by ${D.run.preparedBy} (you)` : i === 1 ? `by ${D.run.computedBy} · 10:15` : i === 2 ? "waiting for a reviewer — not you (SoD)" : "—"}</small></div></li>`).join("")}</ol></section>
      <section class="glass pad"><div class="row"><b>People</b><small>5 of 14</small></div>${D.run.lines.map((l) => `<div class="ln"><span>${l.n}${l.flag ? `<em>${l.flag}</em>` : ""}</span><b>₱${l.net}</b></div>`).join("")}</section>
      <button class="ghost" data-toast="Register CSV → share sheet">${I("file", 18)} Export register</button>`,
    states: () => `
      ${sb()}
      <header class="hd"><div><small>Reference</small><h1>States</h1></div></header>
      <section class="glass st"><div class="em">${I("check", 28, 2.2)}</div><b>You're all caught up</b><small>New requests from your team will appear here.</small></section>
      <section class="glass st"><div class="sk w1"></div><div class="sk w2"></div><div class="sk w3"></div></section>
      <section class="glass st err"><div class="em r">${I("wifi", 26)}</div><b>Can't reach Northgate</b><small>Check your connection or server address. Nothing was saved.</small><button class="cta" data-toast="Retrying…">Try again</button></section>
      <section class="glass st"><div class="em">${I("lock", 24)}</div><b>SM-11A is locked</b><small>Locked runs never change.</small></section>`,
  },
};
function sb() { return `<div class="sbar"><b>9:41</b><span>${I("wifi", 14)} 100%</span></div>`; }
