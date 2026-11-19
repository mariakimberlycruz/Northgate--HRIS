// Concept 07 · Aurora Analytics — premium analytics, light. Gradient hero band (Ascend H colours), two-tier top navigation,
// a contextual filter panel per screen, data-viz forward. All markup uses classes only (no style attributes: CSP-portable).
(function () {
  const D = window.D, I = window.I;
  const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const SCREENS = { overview: 1, people: 1, approvals: 1, payroll: 1, states: 1 };
  const count = (arr, f) => arr.reduce((m, x) => ((m[f(x)] = (m[f(x)] || 0) + 1), m), {});

  // ---------- small building blocks ----------
  const logo = `<svg class="logo" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="9" fill="#0F1B33"/><rect x="8" y="8" width="4" height="16" rx="1.2" fill="#fff"/><rect x="20" y="8" width="4" height="16" rx="1.2" fill="#fff"/><path d="M10 20l6-5 6 5" fill="none" stroke="#2BC4A9" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><circle cx="25" cy="7" r="2.6" fill="#8B8DF8"/></svg>`;
  const av = (ini, cls = "") => `<span class="av ${cls} av-${ini.charCodeAt(0) % 5}" aria-hidden="true">${ini}</span>`;
  const seg = () => `<div class="seg" role="group" aria-label="Period"><button type="button" data-seg class="on">This pay period</button><button type="button" data-seg>Month</button><button type="button" data-seg>Quarter</button></div>`;
  const hero = (o) => `
    <section class="hero">
      <div class="hero-top">
        <div class="hero-t"><p class="eyebrow">${o.eyebrow}</p><h1>${o.title}</h1><p class="sub">${o.sub}</p></div>
        ${o.noSeg ? "" : seg()}
      </div>
      ${o.figs ? `<dl class="figs">${o.figs.map((f) => `<div class="fig"><dt>${f.l}</dt><dd>${f.v}${f.d ? ` <span class="hd ${f.t || ""}">${f.d}</span>` : ""}</dd></div>`).join("")}</dl>` : ""}
    </section>`;
  const fbtn = `<button type="button" class="btn fbtn" data-open="filters">${I("filter", 16)}<span>Filters</span></button>`;
  const layout = (side, main) => `
    <div class="lay ${side ? "has-side" : ""}" data-scope>
      ${side ? `<aside class="side" data-sheet="filters" aria-label="Filters"><div class="side-in">
        <div class="side-h"><h2>Filters</h2><button type="button" class="ib x-close" data-close aria-label="Close filters">${I("x", 18)}</button></div>${side}</div></aside>` : ""}
      <div class="main">${main}</div>
    </div>`;
  const chk = (title, items) => `<fieldset class="fg"><legend>${title}</legend>${items.map((i) => `<label class="ck"><input type="checkbox" ${i.on === false ? "" : "checked"}><span>${i.l}</span><em>${i.c ?? ""}</em></label>`).join("")}</fieldset>`;
  const slaLvl = (a) => (a.slaPct >= 100 ? "esc" : a.slaPct >= 60 ? "warn" : "ok");
  const sla = (a) => `<span class="sla ${slaLvl(a)}"><svg viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true"><rect class="tr" width="100" height="6" rx="3"/><rect class="fl" width="${Math.max(6, a.slaPct)}" height="6" rx="3"/></svg><span>${a.sla}</span></span>`;
  const kindTag = (k) => `<span class="tag k-${k}">${window.KIND[k]}</span>`;
  const card = (cls, title, body, extra = "") => `<section class="card ${cls}"><div class="card-h"><h2>${title}</h2>${extra}</div>${body}</section>`;

  // ---------- charts (classes carry the colours, so both themes work) ----------
  function spark(vals, cls) {
    const W = 120, H = 36, mn = Math.min(...vals), mx = Math.max(...vals);
    const pts = vals.map((v, i) => [(i * W) / (vals.length - 1), H - 3 - ((v - mn) / (mx - mn || 1)) * (H - 8)]);
    const d = pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join("");
    return `<svg class="spark ${cls}" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><path class="sa" d="${d}L${W},${H}L0,${H}Z"/><path class="sl" d="${d}"/></svg>`;
  }
  function trend() {
    const pts = D.netTrend, vals = pts.map((p) => p.v), W = 780, H = 250, L = 56, R = 18, T = 18, B = 36, lo = 350, hi = 390;
    const x = (i) => L + (i * (W - L - R)) / (vals.length - 1), y = (v) => T + ((hi - v) / (hi - lo)) * (H - T - B);
    const line = vals.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
    const avg = vals.reduce((a, b) => a + b, 0) / vals.length, lx = x(vals.length - 1), ly = y(vals[vals.length - 1]);
    return `<svg class="trend" viewBox="0 0 ${W} ${H}" role="img" aria-label="Net pay per pay period, Sep A to Nov B: ${pts.map((p) => `${p.p} ₱${p.v}k`).join(", ")}">
      <defs><linearGradient id="g7trend" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="st1"/><stop offset="1" class="st2"/></linearGradient></defs>
      ${[350, 360, 370, 380, 390].map((t) => `<line class="gl" x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}"/><text class="ax" x="${L - 12}" y="${y(t) + 4}" text-anchor="end">₱${t}k</text>`).join("")}
      ${pts.map((p, i) => `<text class="ax" x="${x(i)}" y="${H - 12}" text-anchor="middle">${p.p}</text>`).join("")}
      <line class="avg" x1="${L}" x2="${W - R}" y1="${y(avg)}" y2="${y(avg)}"/><text class="avg-t" x="${L + 8}" y="${y(avg) - 7}">Average ₱${avg.toFixed(1)}k</text>
      <path d="${line}L${lx},${H - B}L${L},${H - B}Z" fill="url(#g7trend)"/>
      <path class="tl" d="${line}"/>
      ${vals.map((v, i) => `<circle class="dt ${i === vals.length - 1 ? "last" : ""}" cx="${x(i)}" cy="${y(v)}" r="${i === vals.length - 1 ? 6 : 3.5}"/>`).join("")}
      <g class="callout"><rect x="${lx - 142}" y="${ly - 16}" width="126" height="30" rx="8"/><text x="${lx - 79}" y="${ly + 4}" text-anchor="middle">₱384.1k · +1.9%</text></g>
    </svg>`;
  }
  function stack() {
    const days = [...D.attendanceWeek, { d: "Thu" }, { d: "Fri" }], W = 320, H = 200, T = 22, B = 26, bw = 36, gap = (W - days.length * bw) / (days.length + 1), tot = 14;
    const sc = (n) => (n / tot) * (H - T - B);
    return `<svg class="stack" viewBox="0 0 ${W} ${H}" role="img" aria-label="Attendance this week: ${D.attendanceWeek.map((d) => `${d.d} ${d.p} present, ${d.l} late, ${d.v} on leave, ${d.a} absent`).join("; ")}">
      ${[0, 0.5, 1].map((f) => `<line class="gl" x1="0" x2="${W}" y1="${T + f * (H - T - B)}" y2="${T + f * (H - T - B)}"/>`).join("")}
      ${days.map((d, i) => {
        const x = gap + i * (bw + gap);
        if (d.p == null) return `<rect class="fut" x="${x}" y="${T}" width="${bw}" height="${H - T - B}" rx="8"/><text class="ax" x="${x + bw / 2}" y="${H - 8}" text-anchor="middle">${d.d}</text>`;
        let yy = H - B, out = "";
        [["p", "s-p"], ["l", "s-l"], ["v", "s-v"], ["a", "s-a"]].forEach(([k, c]) => { const h = sc(d[k]); if (!h) return; yy -= h; out += `<rect class="${c}" x="${x}" y="${yy.toFixed(1)}" width="${bw}" height="${(h - 2).toFixed(1)}" rx="5"/>`; });
        return `${out}<text class="ax b" x="${x + bw / 2}" y="${yy - 7}" text-anchor="middle">${d.p}</text><text class="ax ${d.d === "Wed" ? "now" : ""}" x="${x + bw / 2}" y="${H - 8}" text-anchor="middle">${d.d}</text>`;
      }).join("")}
    </svg>`;
  }
  function donut() {
    const by = count(D.people, (p) => p.dept), ent = Object.entries(by).sort((a, b) => b[1] - a[1]), tot = D.people.length, r = 56, C = 2 * Math.PI * r;
    let acc = 0;
    const arcs = ent.map(([, n], i) => { const len = (n / tot) * C; const s = `<circle class="dn d${i + 1}" cx="80" cy="80" r="${r}" stroke-dasharray="${(len - 3).toFixed(2)} ${C.toFixed(2)}" stroke-dashoffset="${(-acc).toFixed(2)}" transform="rotate(-90 80 80)"/>`; acc += len; return s; }).join("");
    return `<div class="donut-w"><svg class="donut" viewBox="0 0 160 160" role="img" aria-label="Headcount by department: ${ent.map(([d, n]) => `${d} ${n}`).join(", ")}"><circle class="dn-tr" cx="80" cy="80" r="${r}"/>${arcs}<text class="dn-v" x="80" y="80" text-anchor="middle">${tot}</text><text class="dn-l" x="80" y="100" text-anchor="middle">people</text></svg>
      <ul class="legend col">${ent.map(([d, n], i) => `<li><i class="lg d${i + 1}"></i><span>${d}</span><b>${n}</b><em>${Math.round((n / tot) * 100)}%</em></li>`).join("")}</ul></div>
      <h3 class="mini-h">Employment type</h3><ul class="bars">${Object.entries(count(D.people, (p) => p.type)).map(([t, n]) => `<li><span>${t}</span><svg viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true"><rect class="bt" width="100" height="8" rx="4"/><rect class="bf" width="${((n / tot) * 100).toFixed(1)}" height="8" rx="4"/></svg><b>${n}</b></li>`).join("")}</ul>
      <p class="seats">${I("briefcase", 14)} Seats used <b>${D.kpi.seats}</b> · 11 left on your plan</p>`;
  }
  function heat() {
    const days = Array.from({ length: 14 }, (_, i) => 17 + i), wk = ["T", "W", "T", "F", "S", "S", "M"];
    const isWe = (d) => [21, 22, 28, 29].includes(d);
    const away = (d) => (isWe(d) ? -1 : D.leaveCal.filter((l) => d >= l.from && d <= l.to).length);
    const head = `<div class="hc-n hc-h">Nov 2026</div>${days.map((d, i) => `<div class="hc-h ${d === 18 ? "td" : ""} ${isWe(d) ? "we" : ""}"><span>${wk[i % 7]}</span><b>${d}</b></div>`).join("")}`;
    const sum = `<div class="hc-n">Away</div>${days.map((d) => { const n = away(d); return `<div class="hc s ${n < 0 ? "we" : "h" + Math.min(3, n)}" title="${n < 0 ? "Weekend" : n + " away"}">${n > 0 ? n : ""}</div>`; }).join("")}`;
    const rows = D.leaveCal.map((l) => `<div class="hc-n">${av(l.ini, "xs")}<span>${l.who}</span></div>${days.map((d) => { const on = d >= l.from && d <= l.to && !isWe(d); return `<div class="hc ${isWe(d) ? "we" : ""} ${on ? "on " + slug(l.type) : ""} ${d === 18 ? "tdc" : ""}" ${on ? `title="${l.type}"` : ""}></div>`; }).join("")}`).join("");
    return `<div class="hc-scroll"><div class="hcal" role="img" aria-label="Leave calendar 17 to 30 November: ${D.leaveCal.map((l) => `${l.who} ${l.type} ${l.from}–${l.to} Nov`).join("; ")}">${head}${sum}${rows}</div></div>
      <ul class="legend"><li><i class="lg vac"></i>Vacation</li><li><i class="lg sick"></i>Sick</li><li><i class="lg wes"></i>Weekend</li><li><i class="lg h3"></i>More people away</li></ul>
      <div class="cov"><div class="cov-i warn">${I("alert", 16)}<span><b>24 – 26 Nov · Sales</b>2 of 3 people in office while Juan dela Cruz is on vacation</span></div><div class="cov-i">${I("cal", 16)}<span><b>30 Nov · Pay day</b>Grace Villanueva back on 24 Nov, before cut-off</span></div><div class="cov-i ok">${I("check", 16)}<span><b>Holidays</b>No regular holiday in this window · rules unverified</span></div></div>`;
  }
  function ring(pct) {
    const r = 34, C = 2 * Math.PI * r;
    return `<svg class="ring" viewBox="0 0 84 84" aria-hidden="true"><circle class="rg-tr" cx="42" cy="42" r="${r}"/><circle class="rg-fl" cx="42" cy="42" r="${r}" stroke-dasharray="${((pct / 100) * C).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 42 42)"/></svg>`;
  }

  // ---------- shell ----------
  function shell(inner, sid) {
    const nav = (cls) => D.nav.map((n) => {
      const cur = n.id === sid;
      const act = SCREENS[n.id] ? `data-go="${n.id}"` : `data-toast="${n.label} is not part of this concept sample"`;
      return `<a href="#${n.id}" class="${cls}" ${act} ${cur ? 'aria-current="page"' : ""}>${I(n.icon, 17)}<span>${n.label}</span>${n.count ? `<b class="ct">${n.count}</b>` : ""}</a>`;
    }).join("");
    const pal = [
      ["Go to", [["grid", "Overview", 'data-go="overview"', "G O"], ["users", "People directory", 'data-go="people"', "G P"], ["inbox", "Approvals inbox", 'data-go="approvals"', "G A"], ["wallet", "Pay run SM-2026-11B", 'data-go="payroll"', "G R"], ["zap", "States and feedback", 'data-go="states"', ""]]],
      ["People", D.people.slice(0, 4).map((p) => ["user", `${p.n} · ${p.pos}`, 'data-go="people"', p.id])],
      ["Actions", [["clock", "Clock out", 'data-toast="Clocked out · server time recorded"', ""], ["cal", "New leave request", 'data-toast="Leave request form opened"', ""], ["download", "Export payroll register (draft)", 'data-toast="Register export queued · watermarked UNVERIFIED"', ""]]],
    ];
    return `<div class="a7">
      <a class="skip" href="#main7">Skip to content</a>
      <header class="top">
        <div class="row1">
          <button type="button" class="ib burger" data-open="nav" aria-label="Open menu">${I("menu", 20)}</button>
          <a class="brand" href="#overview" data-go="overview">${logo}<span>Northgate</span></a>
          <button type="button" class="tenant" data-toast="Only one company on this account">${I("building", 15)}<span>Acme Demo Corporation</span><code>acme-demo</code></button>
          <span class="rules" title="Country Pack rules await payroll-specialist verification">${I("alert", 13, 2.2)}Rules unverified</span>
          <span class="grow"></span>
          <button type="button" class="search" data-open="palette">${I("search", 16)}<span>Search people, runs, pages</span><kbd>Ctrl K</kbd></button>
          <button type="button" class="ib s-only" data-open="palette" aria-label="Search">${I("search", 18)}</button>
          <button type="button" class="ib bell" data-toast="3 new notifications" aria-label="Notifications, 3 new">${I("bell", 18)}<i class="nd"></i></button>
          <button type="button" class="ib" data-mode-toggle aria-label="Switch theme">${I("moon", 18)}</button>
          <button type="button" class="me" data-toast="Signed in as Maria Santos · Payroll Admin">${av("MS", "me-av")}<span><b>Maria Santos</b><small>Payroll Admin</small></span></button>
        </div>
        <nav class="tabs" aria-label="Main">${nav("tb")}</nav>
      </header>
      <main class="page" id="main7" tabindex="-1">${inner}</main>
      <div class="ov" data-sheet="nav"><nav class="drawer" aria-label="Main menu"><div class="dr-h">${logo}<b>Northgate</b><button type="button" class="ib" data-close aria-label="Close menu">${I("x", 18)}</button></div>${nav("dr")}<p class="dr-f">${I("shield", 14)} Audit chain verified 02:00</p></nav></div>
      <div class="ov" data-sheet="palette"><div class="dlg pal" role="dialog" aria-modal="true" aria-label="Search and commands" data-scope>
        <div class="pal-in">${I("search", 18)}<input data-search type="text" placeholder="Type a command or search…" aria-label="Search people, pages and commands"><kbd>Esc</kbd></div>
        <div class="pal-b">${pal.map(([g, items]) => `<p class="pal-g">${g}</p>${items.map(([ic, l, a, k]) => `<button type="button" class="pal-i" data-row ${a}>${I(ic, 16)}<span>${l}</span>${k ? `<kbd>${k}</kbd>` : ""}</button>`).join("")}`).join("")}</div>
        <div class="pal-f"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>Enter</kbd> open</span><span><kbd>Esc</kbd> close</span></div>
      </div></div>
    </div>`;
  }

  // ---------- screens ----------
  function overview() {
    const k = [
      { l: "Headcount", v: "14", u: "", d: "+1 since Oct", t: "up", s: D.headcount12, c: "c1", ic: "users", f: `Seats used ${D.kpi.seats}` },
      { l: "Present today", v: "11", u: "/ 14", d: "79%", t: "flat", s: [12, 13, 12, 11, 12, 11], c: "c2", ic: "clock", f: "2 on leave · 1 absent" },
      { l: "Pending approvals", v: "6", u: "", d: "1 escalated", t: "warn", s: [3, 5, 4, 7, 5, 6], c: "c3", ic: "inbox", f: "3 due within 24 h" },
      { l: "Attendance exceptions", v: "3", u: "", d: "−2 vs last wk", t: "up", s: [6, 5, 5, 4, 5, 3], c: "c4", ic: "alert", f: "1 missing punch · 2 late" },
    ];
    const kpis = k.map((x) => `<section class="card kpi s3 ${x.c}"><div class="kpi-h"><span class="ki">${I(x.ic, 16)}</span><h2>${x.l}</h2></div>
      <p class="kv">${x.v}${x.u ? `<small>${x.u}</small>` : ""}<span class="dl ${x.t}">${x.d}</span></p>${spark(x.s, x.c)}<p class="kf">${x.f}</p></section>`).join("");
    const appr = D.approvals.slice(0, 4).map((a) => `<li class="arow" data-row data-kind="${a.kind}">${av(a.ini)}<div class="ar-m"><p><b>${a.who}</b> ${kindTag(a.kind)}</p><p class="mut">${a.what} · ${a.when}</p>${sla(a)}</div>
      <div class="ar-a">${a.kind === "payroll" ? `<button type="button" class="btn sm" data-go="payroll">Review</button>` : `<button type="button" class="btn sm pri" data-act="approve">Approve</button><button type="button" class="btn sm" data-act="decline">Decline</button>`}</div></li>`).join("");
    const exc = D.exceptions.map((e) => `<li><span class="ex-d ${/Missing/.test(e.what) ? "bad" : "warn"}"></span><b>${e.who}</b><span class="mut">${e.what}</span><time>${e.day}</time></li>`).join("");
    const tl = D.audit.map((a) => `<li class="tl-i k-${a.kind}"><span class="node" aria-hidden="true"></span><div><p><b>${a.who}</b> ${a.act.charAt(0).toLowerCase() + a.act.slice(1)}</p><p class="mut"><code>${a.obj}</code> · ${a.t}</p></div></li>`).join("");
    const st = D.run.stages;
    return hero({ eyebrow: `${D.today} · Acme Demo Corporation`, title: "Good morning, Maria", sub: "Operations overview for the current pay period, 16 – 30 Nov 2026",
      figs: [{ l: "Net pay · current run", v: "₱384,131.60", d: "+1.9%", t: "up" }, { l: "Next pay day", v: "30 Nov", d: "12 days" }, { l: "Present now", v: "11 / 14", d: "79%" }, { l: "Waiting on you", v: "6", d: "1 escalated", t: "warn" }] })
      + layout("", `<div class="grid">
        ${kpis}
        ${card("s8 tr-card", "Net pay trend", `<p class="cap">Six pay periods, in thousands of pesos · demo data</p>${trend()}`, `<div class="seg sm" role="group" aria-label="Measure"><button type="button" data-seg class="on">Net</button><button type="button" data-seg>Gross</button><button type="button" data-seg>Deductions</button></div>`)}
        ${card("s4", "Headcount by department", donut(), `<button type="button" class="lnk" data-go="people">People ${I("chev", 14)}</button>`)}
        ${card("s4", "Attendance this week", `${stack()}<ul class="legend"><li><i class="lg s-p"></i>Present</li><li><i class="lg s-l"></i>Late</li><li><i class="lg s-v"></i>On leave</li><li><i class="lg s-a"></i>Absent</li></ul><h3 class="mini-h">Exceptions today</h3><ul class="exc">${exc}</ul>`)}
        ${card("s8", "Who's away · next two weeks", heat(), `<span class="chip-s">${I("cal", 14)} 17 – 30 Nov</span>`)}
        ${card("s5", "Waiting for your approval", `<ul class="alist">${appr}</ul>`, `<button type="button" class="lnk" data-go="approvals">All 6 ${I("chev", 14)}</button>`)}
        <div class="s3 stackcol">
          <section class="card clock"><div class="card-h"><h2>Time clock</h2><span class="live"><i></i>Clocked in</span></div>
            <div class="clk"><span class="rw">${ring(47)}<b>47%</b></span><div><p class="clk-v">4h 12m</p><p class="mut">since ${D.clock.since} · shift ${D.clock.shift}</p></div></div>
            <p class="cap">${D.clock.location}</p>
            <div class="row"><button type="button" class="btn pri" data-toast="Clocked out at 12:08 · server time">Clock out</button><button type="button" class="btn" data-toast="My time opened">My time</button></div></section>
          <section class="card run"><div class="card-h"><h2>Next pay run</h2><span class="pill computed">Computed</span></div>
            <p class="run-c"><b>${D.run.code}</b><span class="mut">${D.run.period}</span></p>
            <ol class="dots" aria-label="Run stage: computed, 2 of 7">${st.map((s, i) => `<li class="${i < 1 ? "done" : i === 1 ? "cur" : ""}" title="${s}"></li>`).join("")}</ol>
            <p class="cap">Pays ${D.run.pay} · needs review and a second approver</p>
            <button type="button" class="btn wide" data-go="payroll">Open pay run ${I("chev", 14)}</button></section>
        </div>
        ${card("s4", "Activity", `<ol class="tl">${tl}</ol><p class="chain">${I("shield", 14)} Audit chain verified 02:00 · 41,288 entries · unbroken</p>`, `<button type="button" class="lnk" data-toast="Audit log opened">Audit log ${I("chev", 14)}</button>`)}
      </div>`);
  }

  function people() {
    const P = D.people, st = count(P, (p) => p.status), dp = count(P, (p) => p.dept), lc = count(P, (p) => p.loc), ty = count(P, (p) => p.type);
    const side = chk("Department", Object.entries(dp).map(([l, c]) => ({ l, c }))) + chk("Location", Object.entries(lc).map(([l, c]) => ({ l, c }))) + chk("Employment type", Object.entries(ty).map(([l, c]) => ({ l, c })))
      + `<div class="fg"><label class="lbl" for="mgr7">Reports to</label><select id="mgr7" class="inp"><option>Anyone</option><option>Maria Santos</option><option>Rosa Lim</option><option>Carlo Mendoza</option></select></div>
      <div class="side-act"><button type="button" class="btn pri" data-toast="Filters applied · 14 people match">Apply</button><button type="button" class="btn" data-toast="Filters reset">Reset</button></div>`;
    const chips = [["all", "All", P.length], ...Object.entries(st).map(([s, n]) => [slug(s), s, n])];
    const rows = P.map((p) => `<tr data-row data-kind="${slug(p.status)}">
      <td class="c-ck"><input type="checkbox" data-check aria-label="Select ${p.n}"></td>
      <td data-v="${p.n}" class="c-emp"><div class="emp">${av(p.ini)}<span><b>${p.n}</b><small>${p.id}</small></span></div></td>
      <td data-label="Position" class="c-pos"><div class="pos"><span>${p.pos}</span><small>${p.dept}</small></div></td>
      <td data-label="Type" class="c-ty">${p.type}</td>
      <td data-label="Status" class="c-st"><span class="pill ${slug(p.status)}">${p.status}</span></td>
      <td data-label="Location" class="c-loc">${p.loc}</td>
      <td data-label="Hired" class="c-hd tnum" data-v="${p.hired}">${new Date(p.hired + "T00:00:00").toLocaleDateString("en-PH", { day: "numeric", month: "short", year: "numeric" })}</td>
      <td data-label="Manager" class="c-mg">${p.mgr}</td>
      <td class="c-act"><details class="rm"><summary aria-label="Actions for ${p.n}">${I("more", 18)}</summary><div class="rm-pop">
        <button type="button" data-toast="Profile of ${p.n} opened">${I("user", 15)}View profile</button><button type="button" data-toast="Edit form opened">${I("file", 15)}Edit details</button>
        <button type="button" data-toast="Payslips of ${p.n} opened">${I("wallet", 15)}Payslips</button><button type="button" data-toast="Reveal requires a reason · logged">${I("eye", 15)}Reveal TIN…</button></div></details></td></tr>`).join("");
    const th = (l, cls = "") => `<th scope="col" class="${cls}"><button type="button" class="th" data-sort>${l}${I("sort", 12)}</button></th>`;
    return hero({ eyebrow: "Workspace · People", title: "People", sub: "Everyone at Acme Demo Corporation, with their role, status and reporting line",
      figs: [{ l: "Employees", v: String(P.length), d: "+1 this month", t: "up" }, { l: "Active", v: String(st.Active) }, { l: "On leave", v: String(st["On leave"]) }, { l: "Probationary", v: String(ty.Probationary), d: "1 review due" }] })
      + layout(side, `<section class="card tcard">
        <div class="tbar">${fbtn}
          <label class="sbox"><span class="sr">Search people</span>${I("search", 16)}<input type="search" data-search placeholder="Search name, ID, position…"></label>
          <div class="chips" data-filters role="group" aria-label="Status">${chips.map(([k, l, n], i) => `<button type="button" class="chip ${i ? "" : "on"}" data-filter="${k}" aria-pressed="${!i}">${l}<em>${n}</em></button>`).join("")}</div>
          <span class="grow"></span>
          <button type="button" class="ib sq ex" data-toast="Directory export queued · masked fields stay masked" aria-label="Export directory" title="Export">${I("download", 17)}</button>
          <button type="button" class="btn pri" data-toast="New employee form opened">${I("plus", 16)}<span>Add employee</span></button>
        </div>
        <div class="bulk" data-bulk role="region" aria-label="Bulk actions"><span><b data-selcount>0</b> selected</span><button type="button" class="btn sm" data-toast="Announcement draft created">${I("send", 14)}Send announcement</button><button type="button" class="btn sm" data-toast="Change manager dialog opened">Change manager</button><button type="button" class="btn sm" data-toast="Selected rows exported">${I("download", 14)}Export selected</button></div>
        <div class="tscroll"><table class="tbl ppl"><caption class="sr">People directory, 14 employees</caption><thead><tr>
          <th scope="col" class="c-ck"><input type="checkbox" data-check-all aria-label="Select all visible people"></th>
          ${th("Employee")}${th("Position")}${th("Type", "c-ty")}${th("Status")}${th("Location", "c-loc")}${th("Hired", "c-hd")}${th("Manager", "c-mg")}<th scope="col" class="c-act"><span class="sr">Actions</span></th></tr></thead>
          <tbody>${rows}</tbody></table></div>
        <div class="pager"><span class="mut">Showing <b>1–14</b> of 14</span><span class="grow"></span>
          <label class="pp">Rows <select class="inp sm" aria-label="Rows per page"><option>25</option><option>50</option><option>100</option></select></label>
          <button type="button" class="ib sq" disabled aria-label="Previous page">${I("back", 16)}</button><button type="button" class="ib sq on" aria-current="page">1</button><button type="button" class="ib sq" disabled aria-label="Next page">${I("chev", 16)}</button></div>
      </section>`);
  }

  function detail(a, done) {
    const extra = {
      leave: [["Balance after", "5.5 of 15 vacation days"], ["Team cover", "2 of 3 sales staff in office"]],
      overtime: [["Pre-approved", "No · filed after the shift"], ["OT this period", "2.5 h (this request)"]],
      correction: [["Original punch", "None recorded on 16 Nov"], ["Requested time-in", "08:04 · within grace"]],
      payroll: [["Run", D.run.code + " · " + D.run.period], ["Net pay", "₱" + D.run.net]],
    }[a.kind];
    const sod = a.kind === "payroll";
    return `<div class="dt-h">${av(a.ini, "big")}<div><p class="dt-k">${kindTag(a.kind)} ${sla(a)}</p><h2>${a.who}</h2><p class="mut">${a.what}</p></div></div>
      ${done ? `<div class="banner ${done === "approve" ? "ok" : "err"}">${I(done === "approve" ? "check" : "x", 16)}<span>${done === "approve" ? "Approved · the requester is notified" : "Declined · the reason was sent to the requester"}</span></div>` : ""}
      <dl class="facts"><div><dt>When</dt><dd>${a.when}</dd></div><div><dt>Note</dt><dd>${a.note}</dd></div>${extra.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}<div><dt>Route</dt><dd>Manager (you) → HR notified</dd></div></dl>
      <ol class="steps"><li class="done">Submitted · ${a.kind === "correction" ? "16 Nov" : "17 Nov"}</li><li class="cur">Your decision${a.sla === "Escalated" ? " · escalated" : ""}</li><li>${a.kind === "payroll" ? "Lock and pay" : "Recorded in payroll"}</li></ol>
      ${sod ? `<div class="banner info">${I("shield", 16)}<span><b>Separation of duties.</b> You prepared this run, so another approver must approve it.</span></div>` : ""}
      ${done ? "" : `<div class="dt-a">${sod ? `<button type="button" class="btn pri" disabled>Approve</button><button type="button" class="btn" data-go="payroll">Open run</button>` : `<button type="button" class="btn pri" data-act="approve">${I("check", 16)}Approve</button><button type="button" class="btn" data-open="decline">${I("x", 16)}Decline…</button>`}<button type="button" class="btn ghost" data-toast="Question sent to ${a.who}">Ask for info</button></div>`}
      <div class="ov" data-sheet="decline"><div class="dlg" role="dialog" aria-modal="true" aria-labelledby="dec7"><h2 id="dec7">Decline ${a.who}'s request?</h2><p class="mut">${a.what} · ${a.when}. The reason is shown to the requester and kept in the audit log.</p>
        <label class="lbl" for="why7">Reason</label><textarea id="why7" class="inp" rows="3">Team coverage is too thin on those dates.</textarea>
        <div class="dlg-a"><button type="button" class="btn" data-close>Cancel</button><button type="button" class="btn danger" data-act="decline" data-autoclose>Decline request</button></div></div></div>`;
  }

  function approvals() {
    const A = D.approvals, byK = count(A, (a) => a.kind);
    const side = `<div class="fg"><p class="legend-t">Kind</p><div class="vlist" data-filters role="group" aria-label="Kind">${[["all", "All requests", A.length, "inbox"], ...Object.entries(byK).map(([k, n]) => [k, window.KIND[k], n, { leave: "cal", overtime: "clock", correction: "refresh", payroll: "wallet" }[k]])].map(([k, l, n, ic], i) => `<button type="button" class="vi ${i ? "" : "on"}" data-filter="${k}" aria-pressed="${!i}">${I(ic, 16)}<span>${l}</span><em>${n}</em></button>`).join("")}</div></div>`
      + chk("SLA", [{ l: "Escalated", c: 1 }, { l: "Due within 24 h", c: 3 }, { l: "Later", c: 2 }])
      + `<div class="fg"><p class="legend-t">Assigned</p><div class="seg2" role="group" aria-label="Assigned"><button type="button" data-seg class="on">To me</button><button type="button" data-seg>My team</button></div></div>`;
    const list = A.map((a, i) => `<li data-row data-kind="${a.kind}" data-id="${a.id}" class="li">
      <button type="button" class="pick ${i ? "" : "on"}" data-pick="${a.id}">${av(a.ini)}<span class="pk-m"><span class="pk-1"><b>${a.who}</b>${kindTag(a.kind)}</span><span class="mut">${a.what}</span><span class="pk-2">${sla(a)}<span class="mut sm">${a.when}</span></span></span></button></li>`).join("");
    return hero({ eyebrow: "Workspace · Approvals", title: "Approvals", sub: "Requests from your team that need a decision, oldest deadline first",
      figs: [{ l: "Pending", v: "6" }, { l: "Escalated", v: "1", d: "act today", t: "bad" }, { l: "Due within 24 h", v: "3" }, { l: "Median decision time", v: "5.2 h", d: "−0.8 h", t: "up" }] })
      + layout(side, `<div class="split">
        <section class="card list-c"><div class="tbar">${fbtn}<label class="sbox"><span class="sr">Search requests</span>${I("search", 16)}<input type="search" data-search placeholder="Search requests…"></label></div><ul class="plist">${list}</ul></section>
        <section class="card detail" data-id="${A[0].id}" aria-live="polite">${detail(A[0])}</section></div>`);
  }

  function payroll() {
    const R = D.run, st = R.stages;
    const dp = count(D.people, (p) => p.dept);
    const side = chk("Department", Object.entries(dp).map(([l, c]) => ({ l, c }))) + `<div class="fg"><label class="ck"><input type="checkbox"><span>Only lines with flags</span><em>3</em></label></div>
      <div class="fg"><p class="legend-t">Run history</p><ul class="hist">${D.runHistory.map((h) => `<li><button type="button" data-toast="${h.code} is posted and locked (read-only)"><b>${h.code}</b><span class="mut">${h.period} · ${h.people} people</span><span class="num">₱${h.net}</span><span class="pill posted">Posted</span></button></li>`).join("")}</ul></div>`;
    const lines = R.lines.map((l) => `<tr data-row><td data-v="${l.n}"><div class="emp">${av(l.n.split(" ").map((w) => w[0]).join("").slice(0, 2))}<b>${l.n}</b></div></td><td class="num" data-label="Gross">₱${l.g}</td><td class="num" data-label="Deductions">₱${l.d}</td><td class="num strong" data-label="Net">₱${l.net}</td><td data-label="Flag">${l.flag ? `<span class="tag flag">${l.flag}</span>` : `<span class="mut">—</span>`}</td></tr>`).join("");
    const g = 476250, d = 92118.4, n = 384131.6, p = 377020.1, sc = (v) => ((v / g) * 100).toFixed(2);
    return hero({ eyebrow: `Payroll · ${R.group}`, title: `Pay run ${R.code}`, sub: `Period ${R.period} · pay date ${R.pay} · ${R.people} people · prepared by ${R.preparedBy}`,
      figs: [{ l: "Net pay", v: "₱" + R.net, d: R.delta, t: "up" }, { l: "Gross pay", v: "₱" + R.gross }, { l: "Deductions", v: "₱" + R.ded }, { l: "Status", v: "Computed", d: "2 of 7" }] })
      + layout(side, `<div class="banner warn big">${I("alert", 18)}<span><b>Rules unverified — not for production pay.</b> The Country Pack rules behind these figures are waiting for a payroll specialist to verify them. You can compute and review this run for testing; it cannot be paid.</span></div>
        <section class="card"><div class="card-h"><h2>Run progress</h2>${fbtn}</div>
          <ol class="stepper">${st.map((s, i) => `<li class="${i < 1 ? "done" : i === 1 ? "cur" : ""}"><span class="sn">${i < 1 ? I("check", 14, 2.6) : i + 1}</span><span class="sl">${s[0].toUpperCase() + s.slice(1)}</span>${i === 1 ? `<small>by ${R.computedBy}</small>` : i === 0 ? `<small>by ${R.preparedBy}</small>` : ""}</li>`).join("")}</ol>
          <div class="banner info">${I("shield", 16)}<span><b>Separation of duties.</b> You prepared this run, so another approver must approve it. You can still mark it reviewed.</span></div>
          <div class="row">
            <button type="button" class="btn pri" data-toast="Marked reviewed · approvers notified">${I("check", 16)}Mark reviewed</button>
            <button type="button" class="btn" data-toast="Recompute queued · 14 people">${I("refresh", 16)}Recompute</button>
            <button type="button" class="btn" data-toast="Register downloaded · watermarked UNVERIFIED">${I("download", 16)}Register</button>
            <span class="grow"></span>
            <button type="button" class="btn danger-o" data-open="lock">${I("lock", 16)}Lock run…</button></div></section>
        <div class="grid g2">
          <section class="card"><div class="card-h"><h2>Where the money goes</h2><span class="mut sm">vs ${D.runHistory[0].code}</span></div>
            <svg class="split-bar" viewBox="0 0 100 14" preserveAspectRatio="none" role="img" aria-label="Of ₱476,250.00 gross, ₱384,131.60 is net pay and ₱92,118.40 deductions"><rect class="sb-n" width="${sc(n)}" height="14" rx="3"/><rect class="sb-d" x="${(+sc(n) + 0.6).toFixed(2)}" width="${(+sc(d) - 0.6).toFixed(2)}" height="14" rx="3"/></svg>
            <ul class="legend"><li><i class="lg sb-n"></i>Net 80.7%</li><li><i class="lg sb-d"></i>Deductions 19.3%</li></ul>
            <dl class="cmp"><div><dt>This run</dt><dd class="num">₱${R.net}</dd><svg viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true"><rect class="cb a" width="100" height="8" rx="4"/></svg></div>
              <div><dt>Previous run</dt><dd class="num">₱${R.prev}</dd><svg viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true"><rect class="cb b" width="${((p / n) * 100).toFixed(1)}" height="8" rx="4"/></svg></div></dl>
            <p class="delta-l"><span class="dl up">${R.delta}</span> ₱7,111.50 more, mostly overtime (2.5 h) and one new hire</p></section>
          <section class="card"><div class="card-h"><h2>Checks before approval</h2><span class="pill computed">3 notes</span></div>
            <ul class="checks"><li class="ok">${I("check", 15, 2.4)}All 14 people have a computed line</li><li class="ok">${I("check", 15, 2.4)}No negative net pay</li><li class="warn">${I("alert", 15, 2.2)}Mark Villanueva has an open punch correction</li><li class="warn">${I("alert", 15, 2.2)}Juan dela Cruz is on leave 24 – 26 Nov</li><li class="warn">${I("alert", 15, 2.2)}Country Pack rules are unverified</li></ul></section>
        </div>
        <section class="card tcard" data-scope><div class="card-h pad"><h2>Lines</h2><span class="mut sm">Showing 5 of 14</span><span class="grow"></span><label class="sbox sm"><span class="sr">Search lines</span>${I("search", 15)}<input type="search" data-search placeholder="Find a person"></label></div>
          <div class="tscroll"><table class="tbl lines"><caption class="sr">Pay run lines</caption><thead><tr>${["Employee", "Gross", "Deductions", "Net pay", "Flag"].map((h, i) => `<th scope="col" class="${i && i < 4 ? "num" : ""}"><button type="button" class="th" data-sort>${h}${I("sort", 12)}</button></th>`).join("")}</tr></thead><tbody>${lines}</tbody>
          <tfoot><tr><th scope="row">Run total · 14 people</th><td class="num">₱${R.gross}</td><td class="num">₱${R.ded}</td><td class="num strong">₱${R.net}</td><td></td></tr></tfoot></table></div></section>
        <div class="ov" data-sheet="lock"><div class="dlg" role="dialog" aria-modal="true" aria-labelledby="lock7"><span class="dlg-ic">${I("lock", 22)}</span><h2 id="lock7">Lock pay run ${R.code}?</h2>
          <p>A locked run is <b>immutable</b>: its amounts, lines and payslips can never change again. Mistakes found later are corrected as adjustments in a following run.</p>
          <p class="mut">Locking needs the run approved by someone other than its preparer, and rules verified by a payroll specialist. Neither is true yet.</p>
          <label class="ck"><input type="checkbox"><span>I understand a locked run cannot be edited</span></label>
          <div class="dlg-a"><button type="button" class="btn" data-close>Cancel</button><button type="button" class="btn danger" data-toast="Not locked · needs a second approver and verified rules" data-autoclose>Lock run</button></div></div></div>`);
  }

  function states() {
    return hero({ eyebrow: "System · States", title: "States and feedback", sub: "Empty, loading, error and success states, form validation, banners and toasts", noSeg: true })
      + layout("", `<div class="grid">
        <section class="card s4 state"><svg class="ill" viewBox="0 0 120 90" aria-hidden="true"><rect class="il-a" x="18" y="30" width="84" height="50" rx="10"/><path class="il-b" d="M18 56h24l6 9h24l6-9h24"/><circle class="il-c" cx="94" cy="20" r="6"/><circle class="il-d" cx="28" cy="14" r="4"/><path class="il-e" d="M60 8v12M54 14h12"/></svg>
          <h2>You're all caught up</h2><p class="mut">No requests are waiting for your decision. New ones appear here and in your notifications.</p><button type="button" class="btn" data-toast="Showing decided requests">View decided requests</button><p class="cap">Empty</p></section>
        <section class="card s4 load"><div class="card-h"><h2>Live attendance</h2><button type="button" class="btn sm" data-reload>${I("refresh", 14)}Reload</button></div>
          <ul class="ld">${D.people.slice(0, 4).map((p) => `<li>${av(p.ini, "skx")}<span class="skx"><b>${p.n}</b></span><span class="skx mut">${p.loc}</span><span class="skx pill active">In</span></li>`).join("")}</ul>
          <div class="skel" aria-hidden="true"><i></i><i></i><i class="s"></i></div><p class="cap">Loading · press Reload to see the skeleton</p></section>
        <section class="card s4 state err"><span class="big-ic bad">${I("alert", 26)}</span><h2>We couldn't load the payroll register</h2><p class="mut">The server took too long to answer. Nothing was changed. Reference <code>req 7f3a-91c2</code>.</p>
          <div class="row c"><button type="button" class="btn pri" data-toast="Retrying… register loaded">${I("refresh", 16)}Try again</button><button type="button" class="btn" data-toast="Details copied">Copy details</button></div><p class="cap">Error</p></section>
        <section class="card s7 form"><div class="card-h"><h2>New leave request</h2><span class="pill bad-p">2 problems</span></div>
          <div class="banner err" role="alert">${I("alert", 16)}<span>Fix 2 fields before sending: <a href="#from7">start date</a>, <a href="#reason7">reason</a>.</span></div>
          <div class="fgrid">
            <div class="fld"><label class="lbl" for="type7">Leave type</label><select id="type7" class="inp"><option>Vacation · 8.5 days left</option><option>Sick · 6 days left</option></select></div>
            <div class="fld"><label class="lbl" for="half7">Length</label><div class="seg2" role="group" aria-label="Length" id="half7"><button type="button" data-seg class="on">Full days</button><button type="button" data-seg>Half day</button></div></div>
            <div class="fld bad"><label class="lbl" for="from7">From</label><input id="from7" class="inp" type="text" value="12 Nov 2026" aria-invalid="true" aria-describedby="from7e"><p class="fe" id="from7e">${I("alert", 13, 2.2)}Pick a start date on or after today, 18 Nov.</p></div>
            <div class="fld"><label class="lbl" for="to7">To</label><input id="to7" class="inp" type="text" value="14 Nov 2026" aria-describedby="to7h"><p class="fh" id="to7h">3 working days</p></div>
            <div class="fld full bad"><label class="lbl" for="reason7">Reason</label><textarea id="reason7" class="inp" rows="2" aria-invalid="true" aria-describedby="reason7e">Trip</textarea><p class="fe" id="reason7e">${I("alert", 13, 2.2)}Add a short reason, at least 10 characters.</p></div>
          </div>
          <div class="row"><button type="button" class="btn pri" data-toast="Fix the 2 highlighted fields first">Send request</button><button type="button" class="btn ghost" data-toast="Draft saved in this browser">Save draft</button></div><p class="cap">Form validation</p></section>
        <section class="card s5 state ok"><span class="big-ic good">${I("check", 26, 2.4)}</span><h2>Leave request sent</h2><p class="mut">Rosa Lim will review it. You'll get a notification when it's decided.</p>
          <dl class="facts tight"><div><dt>Request</dt><dd>LV-2026-0413</dd></div><div><dt>Dates</dt><dd>24 – 26 Nov · 3 days</dd></div><div><dt>Balance after</dt><dd>5.5 vacation days</dd></div></dl><p class="cap">Success</p></section>
        <section class="card s7"><div class="card-h"><h2>Banners</h2></div>
          <div class="banner info">${I("shield", 16)}<span><b>Heads up.</b> Payslips for 1 – 15 Nov are ready to view.</span></div>
          <div class="banner warn">${I("alert", 16)}<span><b>Rules unverified.</b> Statutory figures await payroll-specialist verification.</span></div>
          <div class="banner err">${I("x", 16)}<span><b>Bank file rejected.</b> Two account numbers failed the check digit.</span></div>
          <div class="banner ok">${I("check", 16)}<span><b>Saved.</b> Shift schedule for December is published.</span></div></section>
        <section class="card s5"><div class="card-h"><h2>Toasts</h2></div><p class="mut">Short confirmations appear at the bottom and leave on their own.</p>
          <div class="row"><button type="button" class="btn" data-toast="Saved · changes are live">Saved</button><button type="button" class="btn" data-toast="Copied to clipboard">Copied</button><button type="button" class="btn" data-toast="Couldn't reach the server · retrying in 5 s">Offline</button></div></section>
      </div>`);
  }

  window.CONCEPT = {
    num: "07", name: "Aurora Analytics", tag: "Gradient band, data-first",
    desc: "Premium analytics look: an aurora gradient band in the Ascend H colours carries each page's title, headline figures and period; a two-tier top navigation; a contextual filter panel on the left; big, labelled charts.",
    swatches: ["#0F1B33", "#2BC4A9", "#8B8DF8", "#F3F5F9", "#0E7C6B"],
    shell, screens: { overview, people, approvals, payroll, states },
    onPick(id, root) {
      const a = D.approvals.find((x) => String(x.id) === String(id)), box = root.querySelector(".detail");
      root.querySelectorAll(".pick").forEach((b) => b.classList.toggle("on", b.dataset.pick === String(id)));
      const li = root.querySelector(`.li[data-id="${id}"]`);
      box.dataset.id = id;
      box.innerHTML = detail(a, li && li.dataset.done);
      if (root.closest(".stage").dataset.w === "390") box.scrollIntoView({ behavior: "smooth", block: "start" });
    },
    init(root) {
      root.addEventListener("click", (e) => {
        const ac = e.target.closest(".detail [data-act]");
        if (ac) {
          const box = ac.closest(".detail"), id = box.dataset.id, li = root.querySelector(`.li[data-id="${id}"]`);
          if (li) { li.classList.add("done", ac.dataset.act); li.dataset.done = ac.dataset.act; }
          setTimeout(() => (box.innerHTML = detail(D.approvals.find((x) => String(x.id) === id), ac.dataset.act)), 0);
        }
        if (e.target.closest("[data-autoclose]")) root.querySelectorAll("[data-sheet].open").forEach((s) => s.classList.remove("open"));
        const mi = e.target.closest(".rm-pop button");
        if (mi) mi.closest("details").removeAttribute("open");
        if (e.target.closest(".drawer [data-go], .drawer [data-toast]")) root.querySelectorAll("[data-sheet].open").forEach((s) => s.classList.remove("open"));
      });
    },
  };
})();
