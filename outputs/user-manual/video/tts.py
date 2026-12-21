"""Narration voice: Kokoro (open model, runs on this computer, no text leaves it). Voice and speed can be changed with VOICE and SPEED.
Model files (not in the repo): ~/.cache/kokoro-onnx/kokoro-v1.0.onnx and voices-v1.0.bin  (https://github.com/thewh1teagle/kokoro-onnx, release model-files-v1.0)."""
import hashlib, os, wave
import numpy as np

VOICE = os.environ.get("VOICE", "af_heart")       # British, warm and polished. Others: bf_isabella, af_heart, bm_george, am_michael
SPEED = float(os.environ.get("SPEED", "1.04"))
LANG = "en-gb" if VOICE.startswith("b") else "en-us"
DIR = os.path.expanduser("~/.cache/kokoro-onnx")
_k = None

def path_for(cache_dir, text):
    return os.path.join(cache_dir, hashlib.md5(f"{VOICE}|{SPEED}|{text}".encode()).hexdigest() + ".wav")

def synth(sentences, cache_dir):
    global _k
    os.makedirs(cache_dir, exist_ok=True)
    todo = [s for s in dict.fromkeys(sentences) if not os.path.exists(path_for(cache_dir, s))]
    if todo:
        from kokoro_onnx import Kokoro
        _k = _k or Kokoro(os.path.join(DIR, "kokoro-v1.0.onnx"), os.path.join(DIR, "voices-v1.0.bin"))
        for i, s in enumerate(todo, 1):
            audio, sr = _k.create(s, voice=VOICE, speed=SPEED, lang=LANG)
            pcm = (np.clip(audio, -1, 1) * 32767).astype("<i2").tobytes()
            w = wave.open(path_for(cache_dir, s), "wb"); w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr); w.writeframes(pcm); w.close()
            print(f"  voice {i}/{len(todo)}", flush=True)
    out = {}
    for s in sentences:
        f = path_for(cache_dir, s); w = wave.open(f); out[s] = (f, w.getnframes() / w.getframerate(), w.getparams()); w.close()
    return out
