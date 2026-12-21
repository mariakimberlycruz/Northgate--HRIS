"""Browser helpers for the tutorial video: a visible cursor, red highlight boxes, burned-in subtitles. Demo data only; nothing is ever submitted."""
import time as _time

PAGE = [None]
def nap(s):
    """Sleep without freezing Playwright's event loop (screencast frames must be acknowledged while we wait)."""
    if PAGE[0] is not None: PAGE[0].wait_for_timeout(max(1, int(s * 1000)))
    else: _time.sleep(s)

INIT = """() => {
  if (window.__vid) return; window.__vid = true;
  const css = document.createElement('style');
  css.textContent = `
   #__sub{position:fixed;left:50%;bottom:52px;transform:translateX(-50%);max-width:1500px;padding:16px 34px;background:rgba(10,15,30,.86);color:#fff;
     font:600 35px/1.35 'Segoe UI',Arial,sans-serif;text-align:center;border-radius:12px;z-index:2147483647;pointer-events:none;display:none;box-shadow:0 4px 18px rgba(0,0,0,.35)}
   #__cur{position:fixed;left:0;top:0;width:34px;height:34px;z-index:2147483646;pointer-events:none;transform:translate(-3px,-2px);filter:drop-shadow(0 2px 3px rgba(0,0,0,.45))}
   .__rip{position:fixed;width:16px;height:16px;border-radius:50%;border:3px solid #2563eb;z-index:2147483645;pointer-events:none;transform:translate(-50%,-50%);animation:__rip .6s ease-out forwards}
   @keyframes __rip{to{width:70px;height:70px;opacity:0}}
   .__hl{position:fixed;border:4px solid #e11d48;border-radius:8px;background:rgba(225,29,72,.08);z-index:2147483644;pointer-events:none;box-shadow:0 0 0 6px rgba(225,29,72,.18)}
   @keyframes __pulse{0%,100%{box-shadow:0 0 0 0 rgba(225,29,72,.5)}50%{box-shadow:0 0 0 8px rgba(225,29,72,0)}}
   .__badge{position:fixed;min-width:26px;height:26px;padding:0 7px;border-radius:13px;background:#e11d48;color:#fff;font:700 15px/26px 'Segoe UI',Arial;text-align:center;z-index:2147483644;pointer-events:none}
  `;
  document.head.appendChild(css);
  const sub = document.createElement('div'); sub.id = '__sub'; document.body.appendChild(sub);
  const cur = document.createElement('div'); cur.id = '__cur';
  cur.innerHTML = '<svg viewBox="0 0 24 24" width="34" height="34"><path d="M3 2l7 19 3-8 8-3z" fill="#fff" stroke="#111" stroke-width="1.6" stroke-linejoin="round"/></svg>';
  document.body.appendChild(cur);
  addEventListener('mousemove', e => { cur.style.left = e.clientX + 'px'; cur.style.top = e.clientY + 'px'; }, true);
  addEventListener('mousedown', e => { const r = document.createElement('div'); r.className = '__rip'; r.style.left = e.clientX + 'px'; r.style.top = e.clientY + 'px'; document.body.appendChild(r); setTimeout(() => r.remove(), 700); }, true);
}"""

CARD_JS = """(e, card) => {
  if (card) { let x = e, best = null;
    for (let i = 0; i < 7 && x && x.parentElement; i++) { x = x.parentElement; const s = getComputedStyle(x), r = x.getBoundingClientRect();
      if (r.width > 160 && r.height > 50 && ((parseFloat(s.borderTopWidth) > 0 && s.borderTopStyle !== 'none') || s.boxShadow !== 'none')) { best = x; break; } }
    if (best) e = best; }
  const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }"""

DRAW = """(boxes) => {
  document.querySelectorAll('.__hl,.__badge').forEach(e => e.remove());
  boxes.forEach((b, i) => {
    const d = document.createElement('div'); d.className = '__hl';
    d.style.cssText = `left:${b[0]-4}px;top:${b[1]-4}px;width:${b[2]+8}px;height:${b[3]+8}px`;
    document.body.appendChild(d);
    if (boxes.length > 1) { const n = document.createElement('div'); n.className = '__badge'; n.textContent = String(i + 1);
      n.style.left = Math.max(2, b[0] - 14) + 'px'; n.style.top = Math.max(2, b[1] - 14) + 'px'; document.body.appendChild(n); }
  });
}"""


class P:
    def __init__(self, pg):
        self.pg = pg
        PAGE[0] = pg
        self.mx, self.my = 900, 560

    # --- overlays ---
    def ensure(self):
        try: self.pg.evaluate(INIT)
        except Exception: pass

    def sub(self, text):
        self.ensure()
        try:
            self.pg.evaluate("(t)=>{const s=document.getElementById('__sub'); if(!s) return; if(t){s.textContent=t;s.style.display='block'}else s.style.display='none'}", text)
        except Exception: pass

    def clear(self):
        try: self.pg.evaluate("document.querySelectorAll('.__hl,.__badge').forEach(e=>e.remove())")
        except Exception: pass

    # --- finding things ---
    def find(self, kind, val):
        pg = self.pg
        main = pg.locator("main")
        if kind == "t": l = main.get_by_text(val, exact=False)
        elif kind == "T": l = pg.get_by_text(val, exact=True)
        elif kind == "l": l = pg.get_by_label(val, exact=False)
        elif kind == "p": l = pg.get_by_placeholder(val, exact=False)
        elif kind == "r": l = pg.locator("main, [role=dialog]").get_by_role("button", name=val)
        elif kind == "n": l = pg.locator("nav").get_by_role("link", name=val, exact=True)
        elif kind == "a": l = pg.locator(f"[aria-label*='{val}' i]")
        else: l = pg.locator(val)
        for i in range(min(l.count(), 6)):
            if l.nth(i).is_visible(): return l.nth(i)
        for role in ("button", "tab", "link", "radio"):
            l2 = pg.get_by_role(role, name=val)
            for i in range(min(l2.count(), 4)):
                if l2.nth(i).is_visible(): return l2.nth(i)
        if kind in ("r", "t"):
            l3 = pg.get_by_text(val, exact=False)
            for i in range(min(l3.count(), 6)):
                if l3.nth(i).is_visible(): return l3.nth(i)
        return None

    # --- movement ---
    def move(self, x, y, steps=22):
        for i in range(1, steps + 1):
            t = i / steps; t = t * t * (3 - 2 * t)
            self.pg.mouse.move(self.mx + (x - self.mx) * t, self.my + (y - self.my) * t)
            nap(0.018)
        self.mx, self.my = x, y

    def point(self, kind, val):
        el = self.find(kind, val)
        if el is None: print("  ! not found:", kind, val); return None
        try: el.scroll_into_view_if_needed(timeout=2000)
        except Exception: pass
        nap(0.25)
        b = el.bounding_box()
        if not b: return None
        self.move(b["x"] + min(b["width"] / 2, 90), b["y"] + b["height"] / 2)
        return el

    def hl(self, *specs, card=False, move=True):
        """Highlight one or several things: each spec is (kind, val) or (kind, val, card). Several get numbered badges."""
        self.ensure(); boxes = []
        for i, sp in enumerate(specs):
            kind, val = sp[0], sp[1]; cd = sp[2] if len(sp) > 2 else card
            el = self.find(kind, val)
            if el is None: print("  ! not found:", kind, val); continue
            try:
                if i == 0: el.scroll_into_view_if_needed(timeout=2000)
                boxes.append(el.evaluate(CARD_JS, bool(cd)))
            except Exception: pass
        if boxes:
            self.pg.evaluate(DRAW, boxes)
            if move:
                b = boxes[0]; self.move(b[0] + min(b[2] / 2, 120), b[1] + min(b[3] / 2, 40))

    def click(self, kind, val, wait=0.8):
        self.clear()
        el = self.point(kind, val)
        if el is None: return False
        try: el.click(timeout=4000)
        except Exception as ex: print("  ! click failed", val, str(ex)[:60]); return False
        nap(wait); self.ensure(); return True

    def type(self, kind, val, text, delay=0.07):
        el = self.point(kind, val)
        if el is None: return
        el.click(); nap(0.2)
        for ch in text:
            self.pg.keyboard.type(ch); nap(delay)

    def visit(self, route, label=None):
        """Open a screen the way a person would: click its menu entry if it is in the menu, else go by address."""
        self.clear()
        if label:
            el = self.find("n", label)
            if el is not None:
                try:
                    el.scroll_into_view_if_needed(timeout=1500); b = el.bounding_box()
                    self.move(b["x"] + b["width"] / 2, b["y"] + b["height"] / 2); el.click(timeout=3000)
                except Exception: self.pg.evaluate(f"location.hash='#{route}'")
            else: self.pg.evaluate(f"location.hash='#{route}'")
        else: self.pg.evaluate(f"location.hash='#{route}'")
        self.settle()

    def settle(self, extra=1.2):
        try: self.pg.wait_for_selector("main h1, main h2", timeout=9000)
        except Exception: pass
        try: self.pg.wait_for_function("!/Checking your punches|Loading |Loading\\u2026/.test(document.body.innerText) && !document.querySelector('[aria-busy=true]')", timeout=10000)
        except Exception: pass
        nap(extra); self.ensure()

    def scroll(self, y, wait=1.2):
        self.pg.evaluate(f"window.scrollTo({{top:{y},behavior:'smooth'}})"); nap(wait)

    def top(self): self.scroll(0, 0.8)

    def key(self, k, wait=0.6):
        self.pg.keyboard.press(k); nap(wait)
