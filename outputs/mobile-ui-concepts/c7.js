// Concept 07 — Adaptive Split: enterprise slate/blue. Phone = compact lists + bottom sheets; tablet/web = sidebar + list + detail.
const SECTIONS = [["Me", [["home", "Home"], ["", "Time clock"], ["", "Leave"], ["", "Payslips"]]], ["Work", [["approvals", "Approvals"], ["ops", "Overview"], ["", "People"], ["", "Attendance"]]], ["Payroll", [["payroll", "Pay runs"], ["", "Outputs"], ["", "Rules"]]], ["Admin", [["", "Users"], ["", "Audit log"], ["", "Privacy"]]]];
const appRow = (a, sel) => `<button class="lr ${sel ? "sel" : ""}" data-row data-kind="${a.kind}" ${sel ? "" : `data-open="d${a.id}"`}><span class="av">${a.ini}</span><div><b>${a.who}</b><small>${a.what}</small></div><div class="rm"><span class="sla ${a.slaPct >= 75 ? "hot" : ""}">${a.sla}</span><small>${KIND[a.kind]}</small></div></button>`;
const detail = (a, D) => `
  <div class="dh"><span class="av lg">${a.ini}</span><div><small>${KIND[a.kind]} request</small><h3>${a.what}</h3><p>${a.who} · ${a.when}</p></div></div>
  <dl class="dl"><dt>Reason</dt><dd>${a.note}</dd><dt>SLA</dt><dd><span class="sla ${a.slaPct >= 75 ? "hot" : ""}">${a.sla}</span> · calendar hours, reminder at 50%</dd><dt>Balance after</dt><dd>Vacation 5.5 of 15 days</dd><dt>Team that week</dt><dd>1 of 4 already out (Liza Tan, 19 Nov)</dd></dl>
  <div class="tlx"><b>History</b>${[["10:42", "Submitted by " + a.who], ["10:42", "Routed to Maria Santos (manager)"], ["—", "Escalates to HR admin if not decided in 24 h"]].map(([t, e]) => `<div><time>${t}</time><span>${e}</span></div>`).join("")}</div>
  <label class="fld"><span>Comment (optional)</span><textarea rows="2" placeholder="Visible to ${a.who.split(" ")[0]}"></textarea></label>
  <div class="ba"><button class="sec" data-act="decline">Decline</button><button class="pri" data-act="approve">Approve</button></div>`;
window.CONCEPT = {
  num: "07", name: "Adaptive Split", tag: "Enterprise list-detail that grows from phone to tablet to web",
  swatches: ["#F6F8FB", "#0F172A", "#2563EB", "#E2E8F0", "#16A34A", "#D97706"],
  desc: "The most conventional and the most scalable. One component set, three layouts: on phones, compact lists with bottom-sheet detail; at ≥ 768 px (tablet, small browser) a two-pane list + detail; at ≥ 1200 px (desktop web) a full sidebar with the same sections as today's web app, list, and a detail panel. Slate neutrals, one blue action colour, status colours used only for status. Built for density and for staff who switch between phone and desk.",
  notes: {
    "Navigation": "Phone: bottom tabs (Home · Approvals · Overview · Pay · More) + search field in the header. Tablet/web: grouped sidebar mirroring <code>registry.tsx</code> sections, ⌘K search, list + detail panes.",
    "Type & colour": "Inter 400–700 with tabular figures. Slate #0F172A / #F6F8FB, blue #2563EB actions, green/amber/red for status only. All pairs ≥ 4.5:1; focus rings visible on web.",
    "React Native mapping": "<code>useWindowDimensions()</code> breakpoints → <code>Layout</code> chooses Tabs (phone) or <code>Drawer permanent</code> + split (tablet/web) in Expo Router. Sheets via <code>Modal</code> on phone, panes on wide screens. Same screens, no forks per platform.",
    "Best for": "All three roles and all three platforms with the least custom code. Less personality than 02/04/06.",
  },
  tabs(cur) {
    if (cur === "web") return "";
    const t = [["home", "home", "Home"], ["approvals", "inbox", "Approvals"], ["ops", "chart", "Overview"], ["payroll", "wallet", "Pay"], ["states", "menu", "More"]];
    return `<nav class="tb">${t.map(([k, ic, l]) => `<button data-go="${k}" class="${k === cur ? "on" : ""}">${I(ic, 22)}<span>${l}</span>${k === "approvals" ? "<i>6</i>" : ""}</button>`).join("")}</nav>`;
  },
  screens: {
    home: (D) => `
      ${hdr("Home", D.company)}
      <div class="sr">${I("search", 16)}<span>Search people, screens, runs</span></div>
      <section class="pn"><div class="ph"><b>Time clock</b><span class="bd ok">Clocked in</span></div>
        <div class="kv2"><div><small>Since</small><b>${D.clock.since}</b></div><div><small>Worked</small><b>${D.clock.worked}</b></div><div><small>Shift</small><b>08–17</b></div></div>
        <div class="ba"><button class="sec" data-toast="Correction form">Correction</button><button class="pri" data-toast="Clocked out 12:08">Clock out</button></div></section>
      <section class="pn"><div class="ph"><b>Leave balance</b><button class="tl" data-toast="Leave form">Request</button></div>${D.leave.map((l) => `<div class="pr"><span>${l.type}</span><div class="pb"><i style="width:${(l.bal / l.of) * 100}%"></i></div><b>${l.bal}</b></div>`).join("")}</section>
      <section class="pn"><div class="ph"><b>Latest payslip</b><button class="tl" data-toast="PDF → share sheet">PDF</button></div><div class="kv2"><div><small>Period</small><b>${D.payslip.period}</b></div><div><small>Net</small><b>₱${D.payslip.net}</b></div></div></section>
      <section class="pn"><div class="ph"><b>Waiting for you</b><button class="tl" data-go="approvals">All 6</button></div>${D.approvals.slice(0, 2).map((a) => `<div class="mini"><span class="av">${a.ini}</span><span>${a.what}</span><span class="sla ${a.slaPct >= 75 ? "hot" : ""}">${a.sla}</span></div>`).join("")}</section>`,
    approvals: (D) => `
      ${hdr("Approvals", "6 waiting · 1 escalated")}
      <div class="tabs">${["all", "leave", "overtime", "correction", "payroll"].map((k, i) => `<button data-filter="${k}" class="${i ? "" : "on"}">${k === "all" ? "All 6" : KIND[k]}</button>`).join("")}</div>
      <div class="lst">${D.approvals.map((a) => appRow(a)).join("")}</div>
      <p class="ft">Tap a request to review. Pay runs you prepared are shown but can't be approved by you.</p>
      ${D.approvals.map((a) => `<div data-sheet="d${a.id}"><div class="scrim" data-close></div><div class="sheet"><div class="grab"></div><button class="x" data-close aria-label="Close">${I("x", 18)}</button>${a.kind === "payroll" ? `<div class="dh"><span class="av lg">${a.ini}</span><div><small>Payroll</small><h3>${a.what}</h3><p>${a.note}</p></div></div><div class="sod">${I("shield", 16)} You prepared this run. Separation of duties: approval routes to another approver.</div>` : detail(a, D)}</div></div>`).join("")}`,
    ops: (D) => `
      ${hdr("Overview", D.today)}
      <div class="kp">${[["Present", `${D.kpi.present}/${D.kpi.headcount}`, ""], ["Approvals", D.kpi.pending, "am"], ["Exceptions", D.kpi.exceptions, "rd"], ["Next pay", D.kpi.nextPay, ""]].map(([l, v, c]) => `<div><small>${l}</small><b class="${c}">${v}</b></div>`).join("")}</div>
      <section class="pn"><div class="ph"><b>Net pay by period</b><small>₱ thousands</small></div>${CH.line(D.netTrend.map((x) => x.v), 300, 80, "#2563EB", "rgba(37,99,235,.08)", 2, true)}<div class="ax">${D.netTrend.map((x) => `<span>${x.p}</span>`).join("")}</div></section>
      <section class="pn"><div class="ph"><b>Pay run SM-11B</b><span class="bd">${D.run.state}</span></div><div class="pp">${D.run.stages.map((s, i) => `<span class="${i < 2 ? "d" : i === 2 ? "c" : ""}" title="${s}"></span>`).join("")}</div><small class="mut">Next: review (not by preparer or computer)</small></section>
      <section class="pn"><div class="ph"><b>Attendance exceptions</b><button class="tl" data-toast="Attendance admin">Open</button></div>${D.exceptions.map((x) => `<div class="tr"><span>${x.who}</span><span class="mut">${x.day}</span><span class="bd am">${x.what}</span></div>`).join("")}</section>
      <section class="pn"><div class="ph"><b>Event stream</b><span class="bd ok">${I("shield", 11)} chain OK</span></div>${D.events.slice(0, 4).map((e) => `<div class="tr"><time>${e.t}</time><code>${e.e}</code></div>`).join("")}</section>`,
    payroll: (D) => `
      ${hdr(D.run.code, D.run.group, true)}
      <div class="al">${I("alert", 16)}<div><b>Statutory rules unverified</b><small>Development only. Production stays off until a payroll specialist verifies the Country Pack.</small></div></div>
      <div class="seg"><button data-seg class="on">Summary</button><button data-seg>Lines</button><button data-seg>Audit</button></div>
      <section class="pn"><div class="kv2"><div><small>Period</small><b>${D.run.period}</b></div><div><small>Pay date</small><b>${D.run.pay}</b></div></div>
        <div class="pp">${D.run.stages.map((s, i) => `<span class="${i < 2 ? "d" : i === 2 ? "c" : ""}"></span>`).join("")}</div><div class="ax"><span>Draft</span><span>Computed</span><span>Reviewed</span><span>…</span><span>Posted</span></div></section>
      <section class="pn"><div class="tot"><div><small>Gross</small><b>${D.run.gross}</b></div><div><small>Deductions</small><b>${D.run.ded}</b></div><div><small>Net</small><b class="bl">${D.run.net}</b></div></div></section>
      <section class="pn tbw"><table><thead><tr><th>Employee</th><th>Gross</th><th>Net</th></tr></thead><tbody>${D.run.lines.map((l) => `<tr><td>${l.n}${l.flag ? `<span class="bd">${l.flag}</span>` : ""}</td><td>${l.g}</td><td>${l.net}</td></tr>`).join("")}</tbody></table></section>
      <div class="sod">${I("shield", 16)} Prepared by you · computed by ${D.run.computedBy}. Review, approve and lock are hidden for both.</div>
      <div class="ba"><button class="sec" data-toast="Variance report">Variance</button><button class="sec" data-toast="Register CSV → share sheet">Export</button></div>`,
    states: () => `
      ${hdr("States", "reference")}
      <section class="pn es"><div class="ei ok">${I("inbox", 24)}</div><b>No requests waiting</b><small>When your team files leave, overtime or a correction it appears here.</small></section>
      <section class="pn">${[1, 2, 3].map(() => `<div class="skr"><i class="c"></i><div><i class="l1"></i><i class="l2"></i></div></div>`).join("")}</section>
      <div class="al er">${I("alert", 16)}<div><b>Couldn't load approvals</b><small>The server didn't respond. <button class="tl" data-toast="Retrying…">Retry</button></small></div></div>
      <div class="al ok">${I("check", 16)}<div><b>Leave request sent</b><small>LV-0192 · routed to Ramon Cruz</small></div></div>
      <div class="al nt">${I("lock", 16)}<div><b>Run SM-11A is locked</b><small>Locked runs can't change; corrections go to the next run.</small></div></div>`,
    web: (D) => `
      <div class="wb">
        <aside class="sd"><div class="lg"><span>N</span><div><b>Northgate</b><small>${D.company}</small></div></div>
          ${SECTIONS.map(([g, items]) => `<div class="sg"><small>${g}</small>${items.map(([k, l]) => `<button class="${l === "Approvals" ? "on" : ""}" ${k ? "" : `data-toast="${l}"`}>${l}${l === "Approvals" ? "<i>6</i>" : ""}</button>`).join("")}</div>`).join("")}
          <div class="me"><span class="av">MS</span><div><b>${D.me.name}</b><small>Manager · Payroll Admin</small></div></div></aside>
        <div class="mn">
          <header class="wh"><div><small>Work</small><h2>Approvals</h2></div><div class="ws">${I("search", 16)}<span>Search…</span><kbd>Ctrl K</kbd></div><span class="bd am">${I("alert", 12)} Rules unverified</span><span class="bd ok">API ●</span><button class="ib" data-toast="3 notifications">${I("bell", 18)}</button></header>
          <div class="cols">
            <section class="lp"><div class="tabs">${["all", "leave", "overtime", "correction", "payroll"].map((k, i) => `<button data-filter="${k}" class="${i ? "" : "on"}">${k === "all" ? "All 6" : KIND[k]}</button>`).join("")}</div>
              <div class="lst">${D.approvals.map((a, i) => appRow(a, i === 0)).join("")}</div></section>
            <section class="dp">${detail(D.approvals[0], D)}</section>
            <section class="rp"><div class="ph"><b>Today</b><small>${D.today}</small></div>
              <div class="kp v">${[["Present", `${D.kpi.present}/${D.kpi.headcount}`, ""], ["Approvals", D.kpi.pending, "am"], ["Exceptions", D.kpi.exceptions, "rd"]].map(([l, v, c]) => `<div><small>${l}</small><b class="${c}">${v}</b></div>`).join("")}</div>
              <div class="ph"><b>Net pay</b><small>₱k</small></div>${CH.line(D.netTrend.map((x) => x.v), 240, 70, "#2563EB", "rgba(37,99,235,.08)", 2, true)}
              <div class="ph"><b>Events</b><span class="bd ok">chain OK</span></div>${D.events.map((e) => `<div class="tr"><time>${e.t}</time><code>${e.e}</code></div>`).join("")}</section>
          </div>
        </div>
      </div>`,
  },
};
function hdr(t, s, back) { return `<div class="sbar"><b>9:41</b><span>${I("wifi", 14)} 100%</span></div><header class="hd">${back ? `<button class="ib" data-go="ops" aria-label="Back">${I("back", 20)}</button>` : ""}<div><h1>${t}</h1><small>${s}</small></div><button class="ib" data-toast="3 notifications">${I("bell", 20)}</button></header>`; }
