// Web concept harness. Each concept page sets window.CONCEPT before this script:
//   { num, name, tag, desc, swatches: [...], shell(inner, screenId) => html, screens: { overview, people, approvals, payroll, states }, init?(root, screenId), onPick?(id, root) }
// The stage is a CSS container (container-name: app), so a concept's @container rules respond to the width switcher (1440 / 1024 / 390).
// URL: c1.html?s=people&w=390&m=alt  (screen, width, mode). The alt mode is the concept's other theme: .app[data-mode="alt"].
// Declarative interactions inside concept markup:
//   data-go="screen"          switch screen                     data-mode-toggle        flip base/alt theme
//   data-filter="v"           chip in a [data-filters] group; rows with data-kind inside the nearest [data-scope] (or the app) are shown when they match ("all" = every row)
//   data-search               text input; hides [data-row] in the nearest [data-scope] whose text does not contain the query
//   data-sort                 on a <th>: sorts that table's tbody rows by this column (numbers understood), toggles aria-sort
//   data-act="approve|decline" inside [data-row]: marks the row .done, adds a status, shows a toast
//   data-toast="text"         show a toast                      data-seg                segmented control (siblings lose .on)
//   data-open="id" / data-close   open/close the element with data-sheet="id" (gets .open)   Ctrl+K or "/" opens data-sheet="palette"; Esc closes
//   data-pick="id"            select a row (siblings lose .on), calls CONCEPT.onPick(id, root)
//   data-check / data-check-all   row checkboxes; [data-selcount] shows the count and [data-bulk] gets .show when > 0
//   data-collapse             toggles .collapsed on the .app (sidebar collapse)
//   data-reload               shows the app's .is-loading class for 1.1s (skeleton demo)
(function () {
  const C = window.CONCEPT;
  const SCREENS = [["overview", "Overview"], ["people", "People"], ["approvals", "Approvals"], ["payroll", "Payroll run"], ["states", "States"]];
  const WIDTHS = [["1440", "Desktop"], ["1024", "Tablet"], ["390", "Phone"]];
  const q = new URLSearchParams(location.search);
  let screen = SCREENS.some((s) => s[0] === q.get("s")) ? q.get("s") : "overview";
  let width = WIDTHS.some((w) => w[0] === q.get("w")) ? q.get("w") : "1440";
  let mode = q.get("m") === "alt" ? "alt" : "base";
  const bare = q.get("bare") === "1"; // screenshots: no toolbar

  document.title = `${C.num} · ${C.name} — Northgate web concept`;
  document.body.classList.toggle("bare", bare);
  const bar = document.createElement("header");
  bar.className = "pg-bar";
  bar.innerHTML = `
    <a class="pg-back" href="index.html">← Gallery</a>
    <div class="pg-id"><span class="pg-num">${C.num}</span><strong>${C.name}</strong><span class="pg-tag">${C.tag}</span></div>
    <nav class="pg-tabs" aria-label="Concept screens">${SCREENS.map(([k, l]) => `<button type="button" data-s="${k}">${l}</button>`).join("")}</nav>
    <div class="pg-tabs" role="group" aria-label="Width">${WIDTHS.map(([k, l]) => `<button type="button" data-w="${k}">${l}</button>`).join("")}</div>
    <button type="button" class="pg-mode" data-m>Theme</button>
    <span class="pg-sw">${C.swatches.map((s) => `<i class="sw" data-c="${s}" title="${s}"></i>`).join("")}</span>`;
  // swatch colours are set through CSSOM (allowed under a strict CSP), not style attributes
  bar.querySelectorAll(".sw").forEach((i) => (i.style.background = i.dataset.c));
  if (!bare) document.body.appendChild(bar);

  const stage = document.createElement("div");
  stage.className = "stage";
  document.body.appendChild(stage);

  function render() {
    stage.dataset.w = width;
    stage.innerHTML = `<div class="app" data-mode="${mode}" data-screen="${screen}">${C.shell(C.screens[screen](), screen)}</div>`;
    bar.querySelectorAll("[data-s]").forEach((b) => b.classList.toggle("on", b.dataset.s === screen));
    bar.querySelectorAll("[data-w]").forEach((b) => b.classList.toggle("on", b.dataset.w === width));
    bar.querySelector("[data-m]").textContent = mode === "alt" ? "Theme: alt" : "Theme: base";
    const u = new URL(location.href);
    u.searchParams.set("s", screen); u.searchParams.set("w", width); u.searchParams.set("m", mode);
    try { history.replaceState(null, "", u); } catch { /* sandboxed viewers may refuse URL changes; the toolbar still works */ }
    if (C.init) C.init(app(), screen);
  }
  const app = () => stage.querySelector(".app");

  bar.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.s) screen = b.dataset.s;
    if (b.dataset.w) width = b.dataset.w;
    if (b.hasAttribute("data-m")) mode = mode === "alt" ? "base" : "alt";
    render();
  });

  function toast(text) {
    const a = app();
    a.querySelectorAll(".toast").forEach((t) => t.remove());
    const t = document.createElement("div");
    t.className = "toast";
    t.setAttribute("role", "status");
    t.textContent = text;
    a.appendChild(t);
    setTimeout(() => t.classList.add("in"), 10);
    setTimeout(() => t.classList.remove("in"), 2600);
    setTimeout(() => t.remove(), 3000);
  }
  const scopeOf = (el) => el.closest("[data-scope]") || app();
  const closeAll = () => app().querySelectorAll("[data-sheet].open").forEach((s) => s.classList.remove("open"));
  function openSheet(id) {
    const s = app().querySelector(`[data-sheet="${id}"]`);
    if (!s) return;
    s.classList.add("open");
    const f = s.querySelector("input, button, [tabindex]");
    if (f) setTimeout(() => f.focus(), 30);
  }
  function selCount() {
    const a = app();
    const n = a.querySelectorAll("[data-check]:checked").length;
    a.querySelectorAll("[data-selcount]").forEach((s) => (s.textContent = String(n)));
    a.querySelectorAll("[data-bulk]").forEach((s) => s.classList.toggle("show", n > 0));
  }

  stage.addEventListener("click", (e) => {
    const t = e.target.closest("[data-go],[data-filter],[data-sort],[data-act],[data-toast],[data-seg],[data-open],[data-close],[data-pick],[data-collapse],[data-mode-toggle],[data-reload]");
    if (!t) {
      if (e.target.matches("[data-sheet].open")) closeAll(); // click on a backdrop
      return;
    }
    if (t.tagName === "A") e.preventDefault();
    if (t.dataset.go) { screen = t.dataset.go; render(); return; }
    if (t.hasAttribute("data-mode-toggle")) { mode = mode === "alt" ? "base" : "alt"; render(); return; }
    if (t.hasAttribute("data-collapse")) { app().classList.toggle("collapsed"); return; }
    if (t.hasAttribute("data-reload")) { const a = app(); a.classList.add("is-loading"); setTimeout(() => a.classList.remove("is-loading"), 1100); return; }
    if (t.dataset.filter) {
      const g = t.closest("[data-filters]");
      if (g) g.querySelectorAll("[data-filter]").forEach((c) => { c.classList.toggle("on", c === t); c.setAttribute("aria-pressed", String(c === t)); });
      const v = t.dataset.filter;
      scopeOf(t).querySelectorAll("[data-kind]").forEach((r) => (r.hidden = v !== "all" && r.dataset.kind !== v));
      return;
    }
    if (t.hasAttribute("data-sort")) {
      const th = t.closest("th"), table = th.closest("table"), idx = [...th.parentNode.children].indexOf(th);
      const dir = th.getAttribute("aria-sort") === "ascending" ? "descending" : "ascending";
      table.querySelectorAll("th").forEach((h) => h.removeAttribute("aria-sort"));
      th.setAttribute("aria-sort", dir);
      const body = table.tBodies[0], rows = [...body.rows];
      const val = (r) => { const s = (r.cells[idx]?.dataset.v ?? r.cells[idx]?.textContent ?? "").trim(); const n = parseFloat(s.replace(/[^0-9.-]/g, "")); return /^[\s₱0-9.,%+-]+$/.test(s) && !isNaN(n) ? n : s.toLowerCase(); };
      rows.sort((a, b) => (val(a) > val(b) ? 1 : val(a) < val(b) ? -1 : 0) * (dir === "ascending" ? 1 : -1)).forEach((r) => body.appendChild(r));
      return;
    }
    if (t.dataset.act) {
      const row = t.closest("[data-row]");
      if (row) { row.classList.add("done", t.dataset.act); row.dataset.done = t.dataset.act; }
      toast(t.dataset.act === "approve" ? "Approved · the requester is notified" : "Declined · a reason was recorded");
      return;
    }
    if (t.hasAttribute("data-seg")) { t.parentNode.querySelectorAll("[data-seg]").forEach((s) => s.classList.toggle("on", s === t)); }
    if (t.dataset.pick) {
      t.parentNode.querySelectorAll("[data-pick]").forEach((s) => s.classList.toggle("on", s === t));
      if (C.onPick) C.onPick(t.dataset.pick, app());
    }
    if (t.dataset.open) { openSheet(t.dataset.open); return; }
    if (t.hasAttribute("data-close")) { closeAll(); return; }
    if (t.dataset.toast) toast(t.dataset.toast);
  });
  stage.addEventListener("input", (e) => {
    const t = e.target;
    if (t.hasAttribute("data-search")) {
      const v = t.value.trim().toLowerCase();
      scopeOf(t).querySelectorAll("[data-row]").forEach((r) => (r.hidden = v !== "" && !r.textContent.toLowerCase().includes(v)));
    }
  });
  stage.addEventListener("change", (e) => {
    const t = e.target;
    if (t.hasAttribute("data-check-all")) scopeOf(t).querySelectorAll("[data-check]").forEach((c) => { if (!c.closest("[hidden]")) c.checked = t.checked; });
    if (t.hasAttribute("data-check") || t.hasAttribute("data-check-all")) selCount();
  });
  document.addEventListener("keydown", (e) => {
    if ((e.key === "k" && (e.ctrlKey || e.metaKey)) || (e.key === "/" && !/INPUT|TEXTAREA/.test(document.activeElement.tagName))) { e.preventDefault(); openSheet("palette"); }
    if (e.key === "Escape") closeAll();
  });
  render();
})();
