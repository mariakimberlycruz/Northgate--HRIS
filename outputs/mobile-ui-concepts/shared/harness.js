// Phone-frame harness. Each concept page defines window.CONCEPT = { id, name, tag, desc, swatches, notes, screens, tabs?, wrap? }.
// Interactions (declarative attributes inside screen HTML):
//   data-go="screen"     switch this phone to another screen
//   data-filter="kind"   chip filter; rows carry data-kind; "all" shows every row
//   data-act="approve|decline" on a button inside [data-row]: marks the row done and shows a toast
//   data-toast="text"    show a toast in this phone
//   data-theme           toggle .alt on the phone (theme variants)
//   data-open="id" / data-close   open/close an element with that data-sheet id (sheets, dialogs)
//   data-seg             segmented control: siblings lose .on, this gains it
(function () {
  const C = window.CONCEPT, D = window.D;
  const START = [["home", "Employee · Home & time clock"], ["approvals", "Manager · Approvals inbox"], ["ops", "Staff · Operations overview"], ["payroll", "Payroll · Run detail (SoD)"], ["states", "States · empty / loading / error / success"]];
  document.title = `${C.name} — Northgate mobile concept`;
  const page = document.createElement("div");
  page.className = "pg";
  page.innerHTML = `
    <header class="pg-h">
      <a href="index.html" class="pg-back">← All concepts</a>
      <div class="pg-t"><span class="pg-n">${C.num}</span><div><h1>${C.name}</h1><p>${C.tag}</p></div></div>
      <div class="pg-sw">${C.swatches.map((s) => `<i style="background:${s}" title="${s}"></i>`).join("")}</div>
    </header>
    <p class="pg-d">${C.desc}</p>
    <div class="pg-row">${START.map(([s, l]) => `<figure><figcaption>${l}</figcaption><div class="phone" data-start="${s}"><div class="notch"></div><div class="screen"></div><div class="toast" role="status"></div></div></figure>`).join("")}</div>
    ${C.screens.web ? `<div class="pg-web"><figure><figcaption>Web · same React Native code in a desktop browser (Expo web, 1280 px) — tablet uses the same split at ≥ 768 px</figcaption><div class="phone web" data-start="web"><div class="screen"></div><div class="toast" role="status"></div></div></figure></div>` : ""}
    <section class="pg-notes">${Object.entries(C.notes).map(([k, v]) => `<div><h3>${k}</h3><p>${v}</p></div>`).join("")}</section>
    <p class="pg-foot">Prototype only — fake data (Acme Demo Corporation). Tap tabs, chips, Approve/Decline, and buttons; every phone is live. Rendered in HTML to preview a React Native design; the implementation would use the RN mapping above.</p>`;
  document.body.prepend(page);

  function render(p, name) {
    p.dataset.cur = name;
    const body = C.screens[name](D);
    const tabs = C.tabs ? C.tabs(name, D) : "";
    p.querySelector(".screen").innerHTML = C.wrap ? C.wrap(body, tabs, name, D) : `<main class="scroll">${body}</main>${tabs}`;
  }
  function toast(p, text) {
    const t = p.querySelector(".toast");
    t.textContent = text; t.classList.add("on");
    clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove("on"), 1800);
  }
  document.querySelectorAll(".phone").forEach((p) => render(p, p.dataset.start));
  document.addEventListener("click", (e) => {
    const p = e.target.closest(".phone"); if (!p) return;
    const el = (s) => e.target.closest(s);
    let x;
    if ((x = el("[data-go]"))) { e.preventDefault(); render(p, x.dataset.go); return; }
    if ((x = el("[data-filter]"))) {
      x.parentElement.querySelectorAll("[data-filter]").forEach((c) => c.classList.toggle("on", c === x));
      const k = x.dataset.filter;
      p.querySelectorAll("[data-kind]").forEach((r) => (r.style.display = k === "all" || r.dataset.kind === k ? "" : "none"));
      return;
    }
    if ((x = el("[data-act]"))) {
      const row = x.closest("[data-row]");
      if (row) { row.classList.add("done", x.dataset.act); row.querySelectorAll("[data-act]").forEach((b) => (b.disabled = true)); }
      toast(p, x.dataset.act === "approve" ? "Approved · requester notified" : "Declined · reason recorded");
      return;
    }
    if ((x = el("[data-seg]"))) { x.parentElement.querySelectorAll("[data-seg]").forEach((c) => c.classList.toggle("on", c === x)); }
    if ((x = el("[data-open]"))) { p.querySelector(`[data-sheet="${x.dataset.open}"]`)?.classList.add("open"); return; }
    if ((x = el("[data-close]"))) { x.closest("[data-sheet]")?.classList.remove("open"); return; }
    if ((x = el("[data-theme]"))) { p.classList.toggle("alt"); return; }
    if ((x = el("[data-toast]"))) { toast(p, x.dataset.toast); }
  });
  // Shared helpers for concept code
})();
