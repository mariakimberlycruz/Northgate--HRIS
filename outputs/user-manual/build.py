"""Builds Northgate-HRIS-User-Manual.pdf from content.py and shots/.  Run:  python build.py
Needs: playwright (with Chrome installed) and PyMuPDF (fitz). Two passes: the second fills the contents and index page numbers."""
import html, os, re, sys, base64
import fitz
from playwright.sync_api import sync_playwright
from content import PARTS, INDEX

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "Northgate-HRIS-User-Manual.pdf")
TMP = os.path.join(HERE, "_pass.pdf")
e = html.escape

def img(fn):
    with open(os.path.join(HERE, "shots", fn), "rb") as f:
        return "data:image/png;base64," + base64.b64encode(f.read()).decode()

# chapter numbering
chapters = []  # (num, id, title, part_idx)
n = 0
for pi, (_, _, chs) in enumerate(PARTS):
    for cid, title, _b in chs:
        n += 1
        chapters.append((n, cid, title, pi))

CSS = """
@page { size: A4; margin: 20mm 17mm 20mm 17mm; }
@page :first { margin: 0; }
* { box-sizing: border-box; }
body { font-family: 'Segoe UI', Arial, sans-serif; font-size: 10.5pt; line-height: 1.5; color: #1b2433; margin: 0; }
.cover { display: flex; flex-direction: column; justify-content: center; page-break-after: always;
  background: linear-gradient(160deg,#0c1530 0%,#14306b 100%); margin: 0; padding: 0 22mm; color: #fff; height: 297mm; }
.cover .brand { font-size: 13pt; letter-spacing: .18em; text-transform: uppercase; color: #8fb0ff; }
.cover h1 { font-size: 40pt; line-height: 1.1; margin: 14mm 0 6mm; font-weight: 700; }
.cover p { font-size: 14pt; color: #c9d6ff; max-width: 120mm; }
.cover .meta { margin-top: 40mm; font-size: 10pt; color: #8fa5de; }
h1.toc { font-size: 22pt; margin: 0 0 6mm; }
.part { page-break-before: always; padding-top: 55mm; }
.part .lab { font-size: 12pt; letter-spacing: .15em; text-transform: uppercase; color: #2563eb; }
.part h1 { font-size: 30pt; margin: 4mm 0 0; line-height: 1.15; }
.part .in { margin-top: 12mm; font-size: 11pt; color: #44506a; }
.part .in div { padding: 1.5mm 0; border-bottom: 1px solid #e3e8f2; }
h2 { font-size: 17pt; margin: 9mm 0 3mm; color: #0c1f4a; border-bottom: 2px solid #2563eb; padding-bottom: 1.5mm; break-after: avoid; }
h2 .num { color: #2563eb; margin-right: 2mm; }
h3 { font-size: 12pt; margin: 6mm 0 1.5mm; color: #14306b; break-after: avoid; }
p { margin: 0 0 3mm; }
ul, ol { margin: 0 0 3mm; padding-left: 6mm; } li { margin-bottom: 1.2mm; }
ol { counter-reset: s; list-style: none; padding-left: 0; }
ol li { counter-increment: s; position: relative; padding-left: 8mm; }
ol li::before { content: counter(s); position: absolute; left: 0; top: 0.3mm; width: 5.2mm; height: 5.2mm; border-radius: 50%;
  background: #2563eb; color: #fff; font-size: 8pt; text-align: center; line-height: 5.2mm; font-weight: 700; }
.note, .warn { padding: 3mm 4mm; border-radius: 2mm; margin: 0 0 4mm; break-inside: avoid; }
.note { background: #eef4ff; border-left: 1.2mm solid #2563eb; }
.warn { background: #fff4e0; border-left: 1.2mm solid #d97706; }
.note b, .warn b { display: block; font-size: 8.5pt; letter-spacing: .08em; text-transform: uppercase; margin-bottom: .5mm; }
table { border-collapse: collapse; width: 100%; margin: 1mm 0 4mm; font-size: 9.5pt; break-inside: avoid; }
th { text-align: left; background: #14306b; color: #fff; padding: 1.8mm 2.5mm; font-weight: 600; }
td { padding: 1.8mm 2.5mm; border-bottom: 1px solid #dfe5f1; vertical-align: top; } tr:nth-child(even) td { background: #f6f8fc; }
figure { margin: 2mm 0 5mm; break-inside: avoid; }
.shot { border: 1px solid #c8d1e3; border-radius: 1.5mm; overflow: hidden; box-shadow: 0 1px 4px rgba(20,40,90,.12); }
.shot img { display: block; width: 100%; height: auto; }
figcaption { font-size: 8.5pt; color: #5a6783; margin-top: 1.2mm; font-style: italic; }
.toc a, .idx a { color: inherit; text-decoration: none; }
.toc .tp { font-weight: 700; margin-top: 4mm; color: #0c1f4a; }
.toc .tc { display: flex; padding: .8mm 0 .8mm 4mm; } .toc .tc span.d { flex: 1; border-bottom: 1px dotted #aab4cc; margin: 0 2mm 1.4mm; }
.idxwrap { columns: 2; column-gap: 10mm; font-size: 10pt; } .idxwrap div { break-inside: avoid; padding: .6mm 0; }
.idxwrap b { color: #0c1f4a; }
.how h3 { margin-top: 4mm; }
"""

def block(b, ch_prefix):
    k = b[0]
    if k == "p": return f"<p>{e(b[1])}</p>"
    if k == "h": return f"<h3>{e(b[1])}</h3>"
    if k == "ul": return "<ul>" + "".join(f"<li>{e(x)}</li>" for x in b[1]) + "</ul>"
    if k == "steps": return "<ol>" + "".join(f"<li>{e(x)}</li>" for x in b[1]) + "</ol>"
    if k == "note": return f'<div class="note"><b>Note</b>{e(b[1])}</div>'
    if k == "warn": return f'<div class="warn"><b>Important</b>{e(b[1])}</div>'
    if k == "table":
        return "<table><tr>" + "".join(f"<th>{e(h)}</th>" for h in b[1]) + "</tr>" + "".join("<tr>" + "".join(f"<td>{e(c)}</td>" for c in r) + "</tr>" for r in b[2]) + "</table>"
    if k == "shot":
        _, fn, cap, mh = b
        return f'<figure><div class="shot" style="max-height:{mh*0.1222:.1f}mm"><img src="{img(fn)}"></div><figcaption>{e(cap)}</figcaption></figure>'
    raise ValueError(k)

def render(pages, idx):
    o = [f"<html><head><meta charset='utf-8'><title>Northgate HRIS User Manual</title><style>{CSS}</style></head><body>"]
    o.append('<div class="cover"><div class="brand">Northgate HRIS</div><h1>User Manual</h1><p>People, time and pay in one place. How it works, what it is for, and how to use each screen.</p>'
             '<div class="meta">For employees, managers, HR, payroll and administrators<br>Version 1.0 · December 2026 · DRAFT for review<br>Screens shown use fake demo data</div></div>')
    # how to use this manual
    o.append('<div class="how"><h1 class="toc">How to use this manual</h1>'
             '<h3>Find things fast</h3><ul><li>Search the PDF: press Ctrl F and type a word. Every screen name and button name used in the system is written exactly as it appears on screen.</li>'
             '<li>Use the bookmarks: open the bookmark or outline panel of your PDF viewer for a clickable list of parts and chapters.</li>'
             '<li>Click any line in the Contents or the Index at the back to jump to the page.</li></ul>'
             '<h3>Read the part for your job</h3><ul><li>Everyone: Part 1 and Part 2.</li><li>Managers: add Part 3.</li><li>HR: Part 4. Payroll: Part 5. Administrators: Part 6. Data protection officer: Part 7.</li></ul>'
             '<h3>What the boxes mean</h3><div class="note"><b>Note</b>Useful to know.</div><div class="warn"><b>Important</b>Read before you act.</div>'
             '<h3>About the screenshots</h3><p>Pictures come from a demo company with made-up people, so names and figures are not real. Your screens may show fewer menus, depending on your role.</p></div>')
    # contents
    o.append('<div style="page-break-before:always" class="toc"><h1 class="toc">Contents</h1>')
    for pi, (lab, title, chs) in enumerate(PARTS):
        o.append(f'<div class="tp"><a href="#part{pi}">{lab}: {e(title)}</a></div>')
        for num, cid, t, p in chapters:
            if p == pi:
                o.append(f'<div class="tc"><a href="#{cid}">{num}&nbsp;&nbsp;{e(t)}</a><span class="d"></span><span>{pages.get(cid, "00")}</span></div>')
    o.append(f'<div class="tp"><a href="#index">Index</a></div><div class="tc"><a href="#index">Index of topics</a><span class="d"></span><span>{pages.get("index","00")}</span></div></div>')
    # body
    num = 0
    for pi, (lab, title, chs) in enumerate(PARTS):
        o.append(f'<div class="part" id="part{pi}"><div class="lab">{lab}</div><h1>{e(title)}</h1><div class="in">' +
                 "".join(f"<div>{e(t)}</div>" for _, t, _b in chs) + "</div></div>")
        for cid, t, blocks in chs:
            num += 1
            o.append(f'<h2 id="{cid}"><span class="num">{num}</span>{e(t)}</h2>')
            o.append("".join(block(b, num) for b in blocks))
    # index
    o.append('<div style="page-break-before:always" id="index"><h1 class="toc">Index</h1><div class="idxwrap idx">')
    for term in sorted(INDEX, key=str.lower):
        o.append(f'<div><b>{e(term)}</b> &nbsp; {idx.get(term, "00")}</div>')
    o.append("</div></div></body></html>")
    return "\n".join(o)

def to_pdf(htm, path):
    hp = os.path.join(HERE, "_manual.html")
    open(hp, "w", encoding="utf-8").write(htm)
    with sync_playwright() as p:
        b = p.chromium.launch(channel="chrome", headless=True)
        pg = b.new_page()
        pg.goto("file:///" + hp.replace("\\", "/"))
        pg.wait_for_timeout(800)
        pg.pdf(path=path, format="A4", print_background=True, prefer_css_page_size=True, margin={"top": "20mm", "bottom": "20mm", "left": "17mm", "right": "17mm"})
        b.close()

def analyse(path):
    d = fitz.open(path)
    body0 = next(i for i in range(len(d)) if "welcome and getting started" in d[i].get_text().lower() and "contents" not in d[i].get_text().lower())
    idx_page = next(i for i in range(len(d) - 1, -1, -1) if d[i].get_text().strip().startswith("Index"))
    pages = {"index": idx_page + 1}
    num = 0
    for pi, (lab, title, chs) in enumerate(PARTS):
        for cid, t, _ in chs:
            num += 1
            hit = None
            for i in range(body0, idx_page):
                if d[i].search_for(f"{num}{t}") or d[i].search_for(t) and re.search(rf"^{num}\s*\n?{re.escape(t[:20])}", d[i].get_text(), re.M):
                    hit = i; break
            if hit is None:  # fall back to plain title search after the contents
                for i in range(body0, idx_page):
                    if d[i].search_for(t): hit = i; break
            pages[cid] = (hit if hit is not None else 0) + 1
    idx = {}
    for term in INDEX:
        found = []
        for i in range(body0, idx_page):
            if d[i].search_for(term): found.append(i + 1)
        idx[term] = ", ".join(map(str, found[:7])) + (" …" if len(found) > 7 else "") if found else "—"
    return d, pages, idx, body0, idx_page

def finish(path, pages, idx, body0, idx_page):
    d = fitz.open(path)
    toc = []
    num = 0
    for pi, (lab, title, chs) in enumerate(PARTS):
        first = pages[chs[0][0]]
        toc.append([1, f"{lab}: {title}", max(first - 1, 1)])
        for cid, t, _ in chs:
            num += 1
            toc.append([2, f"{num}  {t}", pages[cid]])
    toc.append([1, "Index", pages["index"]])
    d.set_toc(toc)
    total = len(d)
    for i in range(1, total):
        pg = d[i]
        r = pg.rect
        pg.insert_text((r.width / 2 - 8, r.height - 26), str(i + 1), fontsize=9, color=(0.35, 0.4, 0.5))
        pg.insert_text((50, r.height - 26), "Northgate HRIS User Manual", fontsize=8, color=(0.55, 0.6, 0.7))
    d.set_metadata({"title": "Northgate HRIS User Manual", "author": "Northgate HRIS", "subject": "User manual (draft for review)"})
    d.save(OUT, garbage=3, deflate=True)
    return total

to_pdf(render({}, {}), TMP)
_, pages, idx, b0, ip = analyse(TMP)
to_pdf(render(pages, idx), TMP)
_, pages2, idx2, b0, ip = analyse(TMP)
if pages2 != pages or idx2 != idx:  # numbers could shift a page: one more round
    to_pdf(render(pages2, idx2), TMP)
    _, pages2, idx2, b0, ip = analyse(TMP)
total = finish(TMP, pages2, idx2, b0, ip)
import gc; gc.collect()
try: os.remove(TMP)
except OSError: pass
print("pages:", total); print(pages2)
