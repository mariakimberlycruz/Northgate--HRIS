"""Makes an original, royalty-free soft background track (no samples, no copyrighted music) and mixes it quietly under the narration.
  python music.py ../Northgate-HRIS-Tutorial.mp4          (writes the mix in place; keeps a copy of the picture untouched)"""
import glob, os, subprocess, sys, wave
import numpy as np

SR = 44100
FFMPEG = next(iter(glob.glob(os.path.expanduser("~/AppData/Local/CapCut/Apps/*/ffmpeg.exe"))), "ffmpeg")
BPM = 84
BEAT = 60 / BPM
# four-bar loop of warm chords (Cmaj7, Am7, Fmaj7, G6), 4 beats each; root in Hz
CHORDS = [(130.81, [0, 4, 7, 11]), (110.00, [0, 3, 7, 10]), (87.31, [0, 4, 7, 11]), (98.00, [0, 4, 7, 9])]

def tone(f, n, kind):
    t = np.arange(n) / SR
    if kind == "pad":
        w = sum(np.sin(2 * np.pi * f * (1 + d) * t) for d in (-0.003, 0, 0.003)) / 3 + 0.25 * np.sin(2 * np.pi * 2 * f * t)
        a = np.minimum(1, t / 1.2) * np.minimum(1, (n / SR - t) / 1.6)
    else:   # soft pluck
        w = np.sin(2 * np.pi * f * t) + 0.3 * np.sin(4 * np.pi * f * t) * np.exp(-t * 6)
        a = np.minimum(1, t / 0.01) * np.exp(-t * 3.2)
    return w * a

def make(seconds):
    n = int(seconds * SR); out = np.zeros(n + SR * 8)
    bar = int(4 * BEAT * SR); i = 0; step = 0
    rng = np.random.default_rng(7)
    while i < n:
        root, iv = CHORDS[step % 4]
        for k in iv:                                   # pad voices, an octave above the root
            f = root * 2 * 2 ** (k / 12); s = tone(f, bar + int(1.6 * SR), "pad"); out[i:i + len(s)] += 0.10 * s
        s = tone(root, bar + int(1.6 * SR), "pad"); out[i:i + len(s)] += 0.16 * s     # bass
        for b in range(8):                              # eighth-note pluck arpeggio, sparse
            if rng.random() < 0.72:
                k = iv[(b * 3 + step) % 4]; f = root * 4 * 2 ** (k / 12)
                s = tone(f, int(1.4 * SR), "pluck"); p = i + int(b * BEAT / 2 * SR); out[p:p + len(s)] += 0.07 * s
        i += bar; step += 1
    out = out[:n]
    for d, g in ((0.33, 0.35), (0.51, 0.25), (0.77, 0.18)):     # simple echo for space
        dd = int(d * SR); out[dd:] += g * out[:-dd]
    out /= np.abs(out).max()
    fade = int(3 * SR); out[:fade] *= np.linspace(0, 1, fade); out[-fade:] *= np.linspace(1, 0, fade)
    return out

def duration(path):
    r = subprocess.run([FFMPEG, "-i", path], capture_output=True, text=True).stderr
    h, m, s = r.split("Duration:")[1].split(",")[0].strip().split(":"); return int(h) * 3600 + int(m) * 60 + float(s)

if __name__ == "__main__":
    mp4 = os.path.abspath(sys.argv[1]); vol = float(os.environ.get("MUSIC_VOL", "0.11"))
    dur = duration(mp4); wav = mp4 + ".music.wav"
    m = make(dur)
    w = wave.open(wav, "wb"); w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR); w.writeframes((m * 32767).astype("<i2").tobytes()); w.close()
    tmp = mp4 + ".mixed.mp4"
    subprocess.run([FFMPEG, "-y", "-loglevel", "error", "-i", mp4, "-i", wav, "-filter_complex",
                    f"[1:a]volume={vol}[m];[0:a][m]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.9:level=disabled[a]", "-map", "0:v", "-map", "[a]",
                    "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", tmp], check=True)
    os.replace(tmp, mp4); os.remove(wav); print("music mixed into", mp4, f"{dur/60:.1f} min")
