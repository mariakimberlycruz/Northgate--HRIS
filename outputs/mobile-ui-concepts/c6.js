// Concept 06 — Day Line: time is the organising axis. Header nav pill, date strip, vertical "now" timeline, due-time grouping, FAB.
window.CONCEPT = {
  num: "06", name: "Day Line", tag: "Everything on a timeline — HR is about time, so the UI is too",
  swatches: ["#FAF7F2", "#22201C", "#E8604C", "#5E8C6A", "#E9E2D6", "#3D6FB6"],
  desc: "Shifts, punches, approvals, pay dates and SLAs are all moments in time, so this concept puts them on one axis. Home is today's vertical timeline with a live “now” line; the inbox is grouped by when things fall due; the ops screen shows the day hour-by-hour; a pay run is a dated horizontal track. No bottom tab bar: a header pill switches areas and a floating button holds every quick action.",
  notes: {
    "Navigation": "Header segmented pill (Today · Inbox · Team · Pay) + week date strip; floating action button opens an action sheet. Bottom of the screen stays free for content and the FAB.",
    "Type & colour": "IBM Plex Sans + Plex Mono for times. Warm paper #FAF7F2, charcoal #22201C, coral #E8604C for “now” and overdue, sage #5E8C6A for done, blue #3D6FB6 for pay. AA on all text.",
    "React Native mapping": "<code>Timeline</code> = <code>FlatList</code> with absolute rail + time column; now-line updates every minute. Date strip is a horizontal <code>FlatList</code>. Header pill replaces the tab bar in <code>ui/shell.tsx</code>.",
    "Web & tablet": "Timeline gains width: the day view adds a second column for the team's hour-by-hour grid; header pill stays at the top on all three platforms.",
    "Best for": "Employees and supervisors managing shifts, leave and overtime. Novel nav needs a little learning; deep admin screens still go through More.",
  },
  wrap(body, tabs, cur) {
    const t = [["home", "Today"], ["approvals", "Inbox"], ["ops", "Team"], ["payroll", "Pay"]];
    return `<div class="sbar"><b>9:41</b><span>${I("wifi", 14)} 100%</span></div>
      <header class="hd"><div class="nav">${t.map(([k, l]) => `<button data-go="${k}" class="${k === cur ? "on" : ""}">${l}${k === "approvals" ? "<i>6</i>" : ""}</button>`).join("")}</div><button class="av" data-go="states" aria-label="More">MS</button></header>
      <main class="scroll">${body}</main>
      <button class="fab" data-open="act" aria-label="Actions">${I("plus", 26, 2.4)}</button>
      <div data-sheet="act"><div class="scrim" data-close></div><div class="sheet"><h3>What happened?</h3>
        ${[["clock", "Clock out now", "Server time 12:08"], ["cal", "Leave", "Pick dates"], ["zap", "Overtime", "Before or after shift"], ["refresh", "Fix a punch", "Correction request"]].map(([i, l, s]) => `<button class="sa" data-toast="${l}">${I(i)}<div><b>${l}</b><small>${s}</small></div></button>`).join("")}<button class="sx" data-close>Cancel</button></div></div>`;
  },
  screens: {
    home: (D) => `
      <div class="ds">${["Mon 16", "Tue 17", "Wed 18", "Thu 19", "Fri 20", "Sat 21"].map((d, i) => `<button data-seg class="${i === 2 ? "on" : ""}"><small>${d.split(" ")[0]}</small><b>${d.split(" ")[1]}</b>${i < 2 ? "<i></i>" : ""}</button>`).join("")}</div>
      <h1 class="h">Wednesday <span>${D.clock.worked} on the clock</span></h1>
      <ol class="tl">
        <li class="done"><time>07:56</time><div><b>Clocked in</b><small>Web punch · server time · 4 min early</small></div></li>
        <li><time>08:00</time><div><b>Shift starts</b><small>Head office · fixed ${D.clock.shift}</small></div></li>
        <li class="ev"><time>10:42</time><div><b>Juan filed leave</b><small>24–26 Nov · waiting for you</small><button class="chip" data-go="approvals">Review</button></div></li>
        <li class="now"><time>12:08</time><div><b>Now</b><button class="pri" data-toast="Clocked out 12:08">Clock out</button></div></li>
        <li class="fut"><time>17:00</time><div><b>Shift ends</b><small>Overtime needs a request</small></div></li>
        <li class="fut pay"><time>30 Nov</time><div><b>Payday</b><small>SM-11B · last net ₱${D.payslip.net}</small></div></li>
      </ol>
      <div class="bal">${D.leave.map((l) => `<div><b>${l.bal}</b><small>${l.type}</small></div>`).join("")}</div>`,
    approvals: (D) => `
      <h1 class="h">Inbox <span>sorted by when it’s due</span></h1>
      <div class="fl">${["all", "leave", "overtime", "correction"].map((k, i) => `<button data-filter="${k}" class="${i ? "" : "on"}">${k === "all" ? "All" : KIND[k]}</button>`).join("")}</div>
      ${[["Overdue", (a) => a.slaPct >= 100], ["Due today", (a) => a.slaPct >= 30 && a.slaPct < 100], ["Later", (a) => a.slaPct < 30]].map(([g, f]) => `
        <h2 class="gh ${g === "Overdue" ? "od" : ""}">${g}</h2>
        ${D.approvals.filter(f).map((a) => `
          <div class="ai" data-row data-kind="${a.kind}">
            <div class="clk">${CH.ring(Math.min(a.slaPct, 100), 40, 4, a.slaPct >= 75 ? "#E8604C" : "#5E8C6A", "#E9E2D6")}<span>${a.ini}</span></div>
            <div class="ab"><b>${a.who}</b><p>${a.what}</p><small>${a.when} · ${a.sla}</small>
              ${a.kind === "payroll" ? `<p class="sod">You prepared this run — another approver decides.</p>` : `<div class="b2"><button class="pri" data-act="approve">Approve</button><button class="sec" data-act="decline">Decline</button></div>`}</div>
          </div>`).join("")}`).join("")}`,
    ops: (D) => `
      <h1 class="h">Team today <span>${D.kpi.present} of ${D.kpi.headcount} in</span></h1>
      <section class="card"><div class="hh">${Array.from({ length: 12 }, (_, i) => `<span>${String(6 + i).padStart(2, "0")}</span>`).join("")}</div>
        ${[["Ana Reyes", 2, 10, 0], ["Ella Ramos", 2.15, 9, 0], ["Juan dela Cruz", 2, 11, 0], ["Liza Tan", 1.9, 10, 0], ["Mark Villanueva", 0, 0, 1], ["Paolo Garcia", 2.37, 10, 0]].map(([n, s, e, miss]) => `<div class="gr"><b>${n.split(" ")[0]}</b><div class="tr">${miss ? `<i class="miss">missing time-in</i>` : `<i style="left:${(s / 12) * 100}%;width:${((Math.min(e, 6.13) - s) / 12) * 100}%" class="${s > 2.1 ? "late" : ""}"></i>`}<em style="left:${(6.13 / 12) * 100}%"></em></div></div>`).join("")}
        <div class="lgd"><span><i class="ok"></i>on time</span><span><i class="lt"></i>late</span><span><i class="ms"></i>missing</span><span><i class="nw"></i>now</span></div></section>
      <div class="k3"><button data-go="approvals"><b>${D.kpi.pending}</b><small>waiting</small></button><div><b>${D.kpi.exceptions}</b><small>exceptions</small></div><div><b>${D.kpi.onLeave}</b><small>on leave</small></div></div>
      <section class="card"><div class="ct"><b>Net pay over time</b><small>₱k</small></div>${CH.line(D.netTrend.map((x) => x.v), 300, 70, "#3D6FB6", "rgba(61,111,182,.08)", 2, true)}</section>
      <h2 class="gh">Earlier today <small>audit chain verified 02:00</small></h2>
      <ol class="tl sm">${D.events.map((e) => `<li class="done"><time>${e.t}</time><div><b>${e.e}</b><small>${e.by}</small></div></li>`).join("")}</ol>`,
    payroll: (D) => `
      <div class="warn">${I("alert", 16)} Statutory rules unverified — development only</div>
      <h1 class="h">${D.run.period} <span>${D.run.code} · ${D.run.group}</span></h1>
      <div class="track">${[["draft", "12 Nov"], ["computed", "18 Nov"], ["reviewed", "due 20"], ["approved", "due 24"], ["locked", "26"], ["paid", "30"], ["posted", "1 Dec"]].map(([s, d], i) => `<div class="${i < 2 ? "d" : i === 2 ? "c" : ""}"><i></i><b>${s}</b><small>${d}</small></div>`).join("")}</div>
      <section class="card big"><small>Net pay · ${D.run.people} people</small><b>₱${D.run.net}</b><div class="gd"><span>Gross ₱${D.run.gross}</span><span>Deductions ₱${D.run.ded}</span><span class="up">${D.run.delta} vs Nov A</span></div></section>
      <section class="card">${D.run.lines.map((l) => `<div class="pl"><span>${l.n}${l.flag ? `<em>${l.flag}</em>` : ""}</span><b>${l.net}</b></div>`).join("")}<button class="lnk" data-toast="All 14 lines">See all 14 →</button></section>
      <p class="sod">You prepared this run (12 Nov) and Ramon computed it (18 Nov). Review and approval go to a third person.</p>
      <button class="sec wide" data-toast="Register CSV → share sheet">Export register</button>`,
    states: () => `
      <h1 class="h">States <span>reference</span></h1>
      <section class="card st"><div class="ic ok">${I("check", 24, 2.2)}</div><b>Nothing due</b><small>Your inbox is clear until something new is filed.</small></section>
      <section class="card st"><ol class="tl sk">${[1, 2, 3].map(() => `<li><time>&nbsp;</time><div><span class="sb a"></span><span class="sb b"></span></div></li>`).join("")}</ol></section>
      <section class="card st"><div class="ic er">${I("wifi", 24)}</div><b>Offline</b><small>We couldn’t reach the server. Nothing was saved.</small><button class="pri" data-toast="Retrying…">Try again</button></section>
      <section class="card st"><div class="ic ok">${I("cal", 22)}</div><b>Leave filed for 24–26 Nov</b><small>Ramon Cruz will review · LV-0192</small></section>`,
  },
};
