"""Builds the tutorial video in Full HD (1920x1080): records the real system (demo data only) as sharp screencast frames, speaks each sentence
with the Kokoro voice (runs on this computer), burns the subtitles into the picture, writes an .srt, and joins everything into one MP4.
  python make_video.py            (the whole video)        python make_video.py tour home     (just those scenes, to test)
Needs: the dev stack up (web :5181 with the Developer sign-in buttons), Chrome, Kokoro model files (see tts.py), ffmpeg with h264_mf + aac (CapCut's copy is used)."""
import base64, glob, os, re, shutil, subprocess, sys, time, wave
from playwright.sync_api import sync_playwright
from helpers import P, nap
from scenes import SCENES, CARDS
from tts import synth, VOICE

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
WORK = os.path.join(HERE, "_work"); os.makedirs(WORK, exist_ok=True)
BASE = os.environ.get("UI_SHOTS_URL", "http://localhost:5181")
W, H = 1920, 1080
BITRATE = os.environ.get("VIDEO_BITRATE", "3500k")
FFMPEG = next(iter(glob.glob(os.path.expanduser("~/AppData/Local/CapCut/Apps/*/ffmpeg.exe"))), "ffmpeg")
BUTTON = {"emp": "Ana Reyes", "mgr": "Ben Aquino", "hr": "Olivia Santos"}
only = set(sys.argv[1:])

def env():
    d = {}
    for line in open(os.path.join(ROOT, "apps/web/.env.local"), encoding="utf-8"):
        if "=" in line and not line.startswith("#"):
            k, v = line.strip().split("=", 1); d[k] = v
    return d
ENV = env()

# how a sentence is written in the subtitle (the spoken text spells letters out: "H R" is said as letters, shown as HR)
SUB = [(r"Northgate H R I S", "Northgate HRIS"), (r"K P Is", "KPIs"), (r"K P I", "KPI"), (r"H R\b", "HR"), (r"Company I D", "Company ID"), (r"\bI D\b", "ID"),
       (r"C S V", "CSV"), (r"S S S", "SSS"), (r"O J T", "OJT"), (r"\bI T\b", "IT"), (r"seven A M to three P M", "7 AM to 3 PM"), (r"Phil Health", "PhilHealth"),
       (r"Pag ibig", "Pag-IBIG"), (r"seventy two hours", "72 hours"), (r"one hundred percent", "100%"), (r"seven days", "7 days"), (r"Control key and press K", "Ctrl key and press K"),
       (r"\bone to five\b", "1 to 5"), (r"Part one\.", "Part 1."), (r"Part two\.", "Part 2."), (r"Part three\.", "Part 3."), (r"Part four\.", "Part 4."), (r"Part five\.", "Part 5."), (r"Part six\.", "Part 6."), (r"Part seven\.", "Part 7.")]
def sub_text(t):
    for a, b in SUB: t = re.sub(a, b, t)
    return t

scenes = [s for s in SCENES if not only or s[0] in only]
print("voice:", VOICE, flush=True)
speech = synth([t for _, _, steps in scenes for t, _ in steps], os.path.join(WORK, "tts_k"))
params = next(iter(speech.values()))[2]

def card_html(cid):
    h, s = CARDS[cid]
    big = "88px" if cid in ("c_intro", "c_outro") else "124px"
    return f"""<html><body style="margin:0;height:100vh;display:flex;flex-direction:column;justify-content:center;align-items:center;
      background:linear-gradient(160deg,#0c1530,#14306b);color:#fff;font-family:'Segoe UI',Arial,sans-serif;text-align:center">
      <div style="letter-spacing:.2em;text-transform:uppercase;color:#8fb0ff;font-size:30px;margin-bottom:34px">Northgate HRIS user tutorial</div>
      <div style="font-size:{big};font-weight:700;line-height:1.1;max-width:1600px">{h}</div>
      <div style="font-size:44px;color:#c9d6ff;margin-top:34px;max-width:1500px">{s}</div></body></html>"""

records, frames_of = {}, {}

def run_person(pw, who, items):
    b = pw.chromium.launch(channel="chrome", headless=True)
    ctx = b.new_context(viewport={"width": W, "height": H}, device_scale_factor=1)
    ctx.add_init_script(path=os.path.join(HERE, "..", "mask.js"))
    pg = ctx.new_page(); p = P(pg)
    p.vals = {"company": ENV.get("VITE_DEMO_COMPANY", "acme-demo"), "email": "ana.reyes@acme-demo.test", "password": ENV.get("VITE_DEMO_PASSWORD", "")}
    fdir = os.path.join(WORK, "frames_" + who); shutil.rmtree(fdir, ignore_errors=True); os.makedirs(fdir)
    frames = []
    cdp = ctx.new_cdp_session(pg)
    def on_frame(ev):
        try:
            path = os.path.join(fdir, f"{len(frames):06d}.jpg")
            with open(path, "wb") as f: f.write(base64.b64decode(ev["data"]))
            frames.append((ev["metadata"]["timestamp"], path))
            cdp.send("Page.screencastFrameAck", {"sessionId": ev["sessionId"]})
        except Exception as ex: print("frame error", ex)
    cdp.on("Page.screencastFrame", on_frame)
    t0 = time.time()
    cdp.send("Page.startScreencast", {"format": "jpeg", "quality": 92, "everyNthFrame": 1})
    pg.goto(BASE + "/")
    if who in BUTTON or who == "emp0":
        pg.wait_for_selector(".dev-signin button")
        if who == "emp0":     # the sign-in scene types into the real form, so hide the developer buttons
            pg.add_style_tag(content=".dev-signin{display:none!important}")
        else:
            pg.evaluate("(n)=>[...document.querySelectorAll('.dev-signin button')].find(b=>b.textContent.includes(n)).click()", BUTTON[who])
            pg.wait_for_selector(".dev-signin", state="detached", timeout=60000); nap(2.5)
    recs = []
    for cid, _w, steps in items:
        print(" scene", cid, flush=True)
        if cid in CARDS: pg.set_content(card_html(cid)); p.ensure(); nap(0.4)
        seg0 = time.time() - t0; marks = []
        for text, fn in steps:
            f, dur, _ = speech[text]
            m = time.time() - t0
            p.clear(); p.sub(sub_text(text)); marks.append((m, dur, sub_text(text)))
            if fn:
                try: fn(p)
                except Exception as ex: print("   ! step failed:", str(ex)[:90], flush=True)
            left = (m + dur + 0.35) - (time.time() - t0)
            if left > 0: nap(left)
        p.sub(""); nap(0.5)
        recs.append((cid, seg0, time.time() - t0, marks))
    try: cdp.send("Page.stopScreencast")
    except Exception: pass
    ctx.close(); b.close()
    return t0, frames, recs

with sync_playwright() as pw:
    groups = {}
    for sc in scenes: groups.setdefault(sc[1], []).append(sc)
    for who, items in groups.items():
        print("recording", who, flush=True)
        t0, fr, recs = run_person(pw, who, items)
        frames_of[who] = [(ts - t0, path) for ts, path in sorted(fr)]   # frame times are epoch seconds in the same clock as time.time()
        records[who] = recs
        print("  frames:", len(fr), flush=True)

# ---- cut each scene from its frames, add its speech, join ----
clips, srt, offset = [], [], 0.0
by_id = {}
for who, recs in records.items():
    for cid, s0, s1, marks in recs: by_id[cid] = (who, s0, s1, marks)

def ts(t):
    h, r = divmod(t, 3600); m, s = divmod(r, 60); return f"{int(h):02d}:{int(m):02d}:{int(s):02d},{int((s - int(s)) * 1000):03d}"

for sc in scenes:
    cid = sc[0]; who, s0, s1, marks = by_id[cid]
    length = s1 - s0
    # audio: every sentence placed at the moment it was shown
    wp = os.path.join(WORK, f"{cid}.wav")
    rate, nch, sw = params.framerate, params.nchannels, params.sampwidth
    buf = bytearray(b"\x00" * int(length * rate) * nch * sw)
    for (m, dur, text), (t, _) in zip(marks, sc[2]):
        w = wave.open(speech[t][0]); data = w.readframes(w.getnframes()); w.close()
        pos = int((m - s0) * rate) * nch * sw
        buf[pos:pos + len(data)] = data[:len(buf) - pos]
        srt.append((offset + (m - s0), offset + (m - s0) + dur, text))
    out = wave.open(wp, "wb"); out.setparams(params); out.writeframes(bytes(buf)); out.close()
    # picture: the frame that was on screen at the start, then every change until the end
    fr = frames_of[who]
    before = [x for x in fr if x[0] <= s0]
    seq = [(s0, (before[-1] if before else fr[0])[1])] + [(t, p) for t, p in fr if s0 < t < s1]
    lines = []
    for i, (t, p) in enumerate(seq):
        nxt = seq[i + 1][0] if i + 1 < len(seq) else s1
        lines.append(f"file '{p.replace(chr(92), '/')}'\nduration {max(nxt - t, 0.001):.4f}\n")
    lines.append(f"file '{seq[-1][1].replace(chr(92), '/')}'\n")
    lp = os.path.join(WORK, f"{cid}.txt"); open(lp, "w", encoding="utf-8").write("".join(lines))
    clip = os.path.join(WORK, f"{cid}.mp4")
    subprocess.run([FFMPEG, "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", lp, "-i", wp, "-t", f"{length:.3f}",
                    "-map", "0:v", "-map", "1:a", "-vf", "fps=30,format=nv12", "-c:v", "h264_mf", "-b:v", BITRATE, "-c:a", "aac", "-b:a", "160k", "-ar", "44100", "-ac", "1", clip], check=True)
    clips.append(clip); offset += length
    print(" encoded", cid, f"{length:.0f}s", flush=True)

lst = os.path.join(WORK, "list.txt")
open(lst, "w", encoding="utf-8").write("".join(f"file '{c.replace(chr(92), '/')}'\n" for c in clips))
name = "Northgate-HRIS-Tutorial" if not only else "test-" + "-".join(sorted(only))[:40]
final = os.path.join(HERE, "..", name + ".mp4")
subprocess.run([FFMPEG, "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", lst, "-c", "copy", "-movflags", "+faststart", final], check=True)
with open(os.path.join(HERE, "..", name + ".srt"), "w", encoding="utf-8") as f:
    for i, (a, b2, t) in enumerate(srt, 1): f.write(f"{i}\n{ts(a)} --> {ts(b2)}\n{t}\n\n")
for who in frames_of: shutil.rmtree(os.path.join(WORK, "frames_" + who), ignore_errors=True)
print("done", os.path.abspath(final), f"{offset/60:.1f} min")
