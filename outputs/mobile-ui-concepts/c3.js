// Concept 03 — Night Shift: OLED console. Top tab strip, bottom command bar, monospace density, status LEDs.
window.CONCEPT = {
  num: "03", name: "Night Shift", tag: "OLED operations console — maximum density for staff on the go",
  swatches: ["#000000", "#0E0F0C", "#C6F432", "#5CE1E6", "#FF5C5C", "#EDEFE6"],
  desc: "A technical monitoring console for HR and payroll staff. True-black OLED surfaces save battery, a single lime signal colour marks what's live, and JetBrains Mono carries every number so columns align. Navigation moves to a top tab strip; the bottom is a permanent command bar (search any screen, person or run) — the thumb's job is commands, not tabs.",
  notes: {
    "Navigation": "Top scrollable tab strip under a compact header (company · env · queue LED). Bottom command bar opens full-screen command search (existing <code>shell.tsx</code> search, promoted).",
    "Type & colour": "JetBrains Mono for data, Inter for prose. #000 background, #0E0F0C panels, lime #C6F432 for live/ok, cyan for info, red for faults. Lime-on-black 15:1.",
    "React Native mapping": "Closest to today's <code>c2-control</code> theme; mostly new <code>Palette</code> + mono font + <code>DataRow</code> component. Top tabs via <code>expo-router</code> Tabs with <code>tabBarPosition</code> custom header.",
    "Web & tablet": "Scales best of the dark set: top tabs become a left rail, the command bar becomes Ctrl/⌘ K, panels tile into a 3-column console.",
    "Best for": "Payroll and HR admins doing many actions per session. Too stark for casual employees (offer light theme toggle).",
  },
  wrap(body, tabs, cur) {
    const t = [["home", "me"], ["approvals", "queue·6"], ["ops", "ops"], ["payroll", "runs"], ["states", "sys"]];
    return `<div class="sbar"><b>9:41</b><span>${I("wifi", 14)} 100%</span></div>
      <header class="hd"><span class="led"></span><b>northgate</b><span class="env">acme-demo · dev</span><button class="th" data-theme aria-label="Toggle theme">${I("sun", 16)}</button></header>
      <nav class="tt">${t.map(([k, l]) => `<button data-go="${k}" class="${k === cur ? "on" : ""}">${l}</button>`).join("")}</nav>
      <main class="scroll">${body}</main>
      <div class="cmd" data-open="cmd">${I("search", 16)}<span>Run a command or find a person…</span><kbd>/</kbd></div>
      <div data-sheet="cmd"><div class="cmdp"><div class="cin">${I("search", 16)}<span>pay run sm-11b</span><button data-close>esc</button></div>
        ${[["Open pay run SM-2026-11B", "payroll"], ["Approve queue (6)", "approvals"], ["Clock out", ""], ["Person · Juan dela Cruz", ""], ["Report · Headcount by department", ""]].map(([l, g], i) => `<button class="cr ${i ? "" : "sel"}" ${g ? `data-go="${g}"` : `data-toast="${l}"`}><span>${l}</span><kbd>${i ? "" : "↵"}</kbd></button>`).join("")}</div></div>`;
  },
  screens: {
    home: (D) => `
      <div class="blk"><div class="lb">// time.clock</div>
        <div class="kv"><span>status</span><b class="lime">● IN ${D.clock.since}</b></div>
        <div class="kv"><span>shift</span><b>${D.clock.shift}</b></div>
        <div class="kv"><span>worked</span><b>${D.clock.worked}</b></div>
        <div class="prog"><i style="width:47%"></i></div>
        <div class="b2"><button class="pri" data-toast="punch.out 12:08 · server">clock out</button><button class="sec" data-toast="correction draft opened">correct</button></div></div>
      <div class="blk"><div class="lb">// week.hours</div>${D.week.map((w) => `<div class="hb"><span>${w.d}</span><i><b style="width:${(w.h / 10) * 100}%" class="${w.s}"></b></i><em>${w.h ? w.h.toFixed(1) : "--.-"}</em></div>`).join("")}</div>
      <div class="blk"><div class="lb">// leave.balance</div>${D.leave.map((l) => `<div class="kv"><span>${l.type.toLowerCase()}</span><b>${l.bal.toFixed(1)} / ${l.of}</b></div>`).join("")}<button class="lnk" data-toast="leave.request form">+ file leave</button></div>
      <div class="blk"><div class="lb">// payslip.latest</div><div class="kv"><span>period</span><b>${D.payslip.period}</b></div><div class="kv"><span>net</span><b class="lime big">₱${D.payslip.net}</b></div><button class="lnk" data-toast="payslip.pdf → share">↓ pdf</button></div>`,
    approvals: (D) => `
      <div class="fl">${["all", "leave", "overtime", "correction", "payroll"].map((k, i) => `<button data-filter="${k}" class="${i ? "" : "on"}">${k}</button>`).join("")}</div>
      <div class="thd"><span>req</span><span>sla</span></div>
      ${D.approvals.map((a) => `
        <div class="rq" data-row data-kind="${a.kind}">
          <div class="r1"><span class="tag ${a.kind}">${a.kind.slice(0, 4)}</span><b>${a.who}</b><em class="${a.slaPct >= 75 ? "red" : ""}">${a.sla}</em></div>
          <div class="r2">${a.what} · ${a.when}</div>
          <div class="r3"><i style="width:${a.slaPct}%" class="${a.slaPct >= 75 ? "red" : ""}"></i></div>
          ${a.kind === "payroll" ? `<div class="sod">sod: you prepared this run → routed to another approver</div>` : `<div class="b2"><button class="pri" data-act="approve">[y] approve</button><button class="sec" data-act="decline">[n] decline</button></div>`}
        </div>`).join("")}`,
    ops: (D) => `
      <div class="grid">
        ${[["present", `${D.kpi.present}/${D.kpi.headcount}`, "lime"], ["queue", D.kpi.pending, ""], ["exceptions", D.kpi.exceptions, "red"], ["seats", D.kpi.seats, ""]].map(([k, v, c]) => `<div class="cell"><span>${k}</span><b class="${c}">${v}</b></div>`).join("")}
      </div>
      <div class="blk"><div class="lb">// payroll.net ₱k <em class="lime">+1.9%</em></div>${CH.line(D.netTrend.map((x) => x.v), 300, 70, "#C6F432", "rgba(198,244,50,.08)", 1.5, true)}<div class="ax">${D.netTrend.map((x) => `<span>${x.p.toLowerCase()}</span>`).join("")}</div></div>
      <div class="blk"><div class="lb">// run SM-11B state machine</div><div class="sm">${D.run.stages.map((s, i) => `<span class="${i < 2 ? "ok" : i === 2 ? "nx" : ""}">${s}</span>`).join('<i>→</i>')}</div></div>
      <div class="blk"><div class="lb">// headcount.12m</div>${CH.bars(D.headcount12, 300, 40, "#2A2D24", "#5CE1E6", 3, 1)}</div>
      <div class="blk"><div class="lb">// audit.tail <em class="lime">chain ✓ 02:00</em></div>${D.events.map((e) => `<div class="lg"><time>${e.t}</time><span>${e.e}</span></div>`).join("")}</div>`,
    payroll: (D) => `
      <div class="warn">! rules.unverified — development only · production gate closed</div>
      <div class="blk"><div class="lb">// ${D.run.code}</div>
        <div class="kv"><span>group</span><b>${D.run.group}</b></div><div class="kv"><span>period</span><b>${D.run.period}</b></div><div class="kv"><span>pay date</span><b>${D.run.pay}</b></div>
        <div class="sm">${D.run.stages.map((s, i) => `<span class="${i < 2 ? "ok" : i === 2 ? "nx" : ""}">${s}</span>`).join('<i>→</i>')}</div></div>
      <div class="grid"><div class="cell"><span>gross</span><b>${D.run.gross}</b></div><div class="cell"><span>deductions</span><b class="red">${D.run.ded}</b></div><div class="cell w"><span>net · ${D.run.people} people</span><b class="lime big">₱${D.run.net}</b></div></div>
      <div class="blk"><div class="lb">// lines [5/14]</div><div class="tr hdr"><span>name</span><span>gross</span><span>net</span></div>${D.run.lines.map((l) => `<div class="tr"><span>${l.n}${l.flag ? ` <em>${l.flag}</em>` : ""}</span><span>${l.g}</span><span>${l.net}</span></div>`).join("")}</div>
      <div class="sod">sod: prepared_by=${D.run.preparedBy.split(" ")[0].toLowerCase()} (you) · computed_by=${D.run.computedBy.split(" ")[0].toLowerCase()} → approve/lock hidden</div>
      <div class="b2"><button class="sec" data-toast="register.csv → share">export register</button><button class="sec" data-toast="variance vs nov-a">variance</button></div>`,
    states: () => `
      <div class="blk"><div class="lb">// empty</div><p class="dim">queue is empty. new requests appear here.</p></div>
      <div class="blk"><div class="lb">// loading</div><p class="dim cur">fetching /v1/approvals</p><div class="prog ind"><i></i></div></div>
      <div class="blk er"><div class="lb">// error</div><p>ECONNREFUSED 192.168.1.10:3000</p><p class="dim">server unreachable. nothing was saved.</p><button class="pri" data-toast="retry…">retry</button></div>
      <div class="blk ok"><div class="lb">// success</div><p>leave.request LV-0192 submitted → ramon cruz</p></div>
      <div class="blk"><div class="lb">// locked</div><p class="dim">run SM-11A locked · immutable · corrections → next run</p></div>`,
  },
};
