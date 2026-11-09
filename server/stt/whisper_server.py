"""
Local speech-to-text for Jarvis: faster-whisper behind a tiny HTTP server on 127.0.0.1.

Started (and restarted) by the Node server (server/src/stt/whisper.ts); never exposed to the network.
Every request must carry the per-launch token the Node server passes in WHISPER_TOKEN.

  GET  /health                  -> {"ready", "loading", "device", "model", "error"}
  POST /transcribe?device=auto|cpu
       body: 16 kHz mono PCM16 WAV, header X-Prompt: url-encoded initial prompt
       -> {"text", "language", "languageProb", "avgLogprob", "noSpeechProb", "confidence", "device", "ms"}

device=auto uses the GPU model (CUDA float16) when it loaded, otherwise the CPU model (int8).
device=cpu is asked for when the GPU is busy (Video Studio rendering): the CPU model is loaded lazily.
"""

import io
import json
import math
import os
import sys
import threading
import time
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse


def _add_cuda_dll_dirs():
    """pip's nvidia-cublas / nvidia-cudnn wheels put their DLLs in site-packages/nvidia/*/bin."""
    if os.name != "nt":
        return
    for base in sys.path:
        root = os.path.join(base, "nvidia")
        if not os.path.isdir(root):
            continue
        for sub in os.listdir(root):
            dll_dir = os.path.join(root, sub, "bin")
            if os.path.isdir(dll_dir):
                try:
                    os.add_dll_directory(dll_dir)
                except OSError:
                    pass
                os.environ["PATH"] = dll_dir + os.pathsep + os.environ.get("PATH", "")


_add_cuda_dll_dirs()

import numpy as np  # noqa: E402
from faster_whisper import WhisperModel  # noqa: E402

PORT = int(os.environ.get("WHISPER_PORT", "3002"))
TOKEN = os.environ.get("WHISPER_TOKEN", "")
MODEL = os.environ.get("WHISPER_MODEL", "small")
CPU_MODEL = os.environ.get("WHISPER_CPU_MODEL", MODEL)
# A model folder downloaded into server/stt/models/ (offline, no Hugging Face client): used instead of the name.
MODEL_PATH = os.environ.get("WHISPER_MODEL_PATH") or MODEL
MAX_BODY = 4 * 1024 * 1024  # ~2 min of 16 kHz PCM16; the browser sends at most ~15 s
LANGS = ("hi", "en")  # Hinglish: only these two are accepted from auto-detect

state = {"ready": False, "loading": True, "device": None, "model": MODEL, "error": None}
models = {}  # "cuda" / "cpu" -> WhisperModel
load_lock = threading.Lock()
run_lock = threading.Lock()  # one transcription at a time per process (keeps VRAM flat)


def log(msg):
    print(f"[whisper] {msg}", flush=True)


def warm_up(model):
    """transcribe() is lazy: the segments must be consumed for the decoder to really run once."""
    noise = (np.random.default_rng(0).standard_normal(16000 * 2) * 0.05).astype(np.float32)
    segs, _ = model.transcribe(noise, beam_size=5, initial_prompt="Jarvis, Akshay. Hinglish.", without_timestamps=True)
    list(segs)


def load(device):
    with load_lock:
        if device in models:
            return models[device]
        t0 = time.time()
        if device == "cuda":
            last = None
            # The 6 GB GPU is shared with Ollama and Windows: big models try the smaller int8_float16 first.
            order = ("int8_float16", "float16") if MODEL.startswith("large") else ("float16", "int8_float16")
            for ctype in order:
                try:
                    m = WhisperModel(MODEL_PATH, device="cuda", compute_type=ctype)
                    warm_up(m)  # VRAM check + CUDA kernels ready before the first real sentence
                    models["cuda"] = m
                    log(f"loaded {MODEL} on cuda ({ctype}) in {time.time() - t0:.1f}s")
                    return m
                except Exception as e:  # noqa: BLE001 - any CUDA/cuDNN/OOM problem means: use the CPU
                    last = e
            raise RuntimeError(f"cuda unavailable: {last}")
        m = WhisperModel(CPU_MODEL, device="cpu", compute_type="int8", cpu_threads=max(2, (os.cpu_count() or 4) // 2))
        warm_up(m)
        models["cpu"] = m
        log(f"loaded {CPU_MODEL} on cpu (int8) in {time.time() - t0:.1f}s")
        return m


def boot():
    try:
        load("cuda")
        state["device"] = "cuda"
    except Exception as e:  # noqa: BLE001
        log(f"GPU model not available ({str(e)[:160]}); using the CPU")
        try:
            load("cpu")
            state["device"] = "cpu"
        except Exception as e2:  # noqa: BLE001
            state["error"] = str(e2)[:300]
    state["ready"] = bool(models)
    state["loading"] = False


def read_wav(data):
    with wave.open(io.BytesIO(data), "rb") as w:
        if w.getsampwidth() != 2:
            raise ValueError("expected 16-bit PCM")
        rate, ch = w.getframerate(), w.getnchannels()
        pcm = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
    if ch > 1:
        pcm = pcm.reshape(-1, ch).mean(axis=1)
    if rate != 16000:  # simple linear resample (the browser already sends 16 kHz)
        n = int(len(pcm) * 16000 / rate)
        pcm = np.interp(np.linspace(0, len(pcm), n, endpoint=False), np.arange(len(pcm)), pcm).astype(np.float32)
    return pcm


def run(model, audio, prompt, language):
    segments, info = model.transcribe(
        audio,
        language=language,
        task="transcribe",
        beam_size=5,
        temperature=[0.0, 0.2, 0.4],
        initial_prompt=prompt or None,
        condition_on_previous_text=False,
        vad_filter=True,
        vad_parameters={"min_silence_duration_ms": 500},
        without_timestamps=True,
    )
    segs = list(segments)
    return segs, info


def transcribe(audio, prompt, want):
    device = "cpu" if want == "cpu" else ("cuda" if "cuda" in models else "cpu")
    model = models.get(device) or load(device)
    t0 = time.time()
    with run_lock:
        segs, info = run(model, audio, prompt, None)
        lang = info.language
        # Hindi spoken with English words is often detected as Urdu (same speech, other script) or something
        # else entirely: re-run with whichever of hi/en the detector liked more.
        if lang not in LANGS:
            probs = dict(info.all_language_probs or [])
            lang = "hi" if probs.get("hi", 0) + probs.get("ur", 0) >= probs.get("en", 0) else "en"
            segs, info = run(model, audio, prompt, lang)
    text = " ".join(s.text.strip() for s in segs).strip()
    if segs:
        total = sum(max(1, len(s.tokens)) for s in segs)
        avg_lp = sum(s.avg_logprob * max(1, len(s.tokens)) for s in segs) / total
        no_speech = max(s.no_speech_prob for s in segs)
    else:
        avg_lp, no_speech = -5.0, 1.0
    # 0..1, comparable to the browser's confidence: avg_logprob -0.2 -> 0.9, -0.5 -> 0.75, -1.0 -> 0.5
    confidence = max(0.0, min(1.0, 1.0 + avg_lp * 0.5)) * (1.0 - 0.5 * no_speech)
    return {
        "text": text,
        "language": lang,
        "languageProb": round(float(info.language_probability or 0), 3),
        "avgLogprob": round(float(avg_lp), 3),
        "noSpeechProb": round(float(no_speech), 3),
        "confidence": round(confidence, 3),
        "device": device,
        "ms": int((time.time() - t0) * 1000),
    }


class Handler(BaseHTTPRequestHandler):
    server_version = "jarvis-whisper"

    def log_message(self, *args):  # no request logging: transcripts are not written anywhere
        return

    def _send(self, code, body):
        data = json.dumps(body).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _authorized(self):
        return bool(TOKEN) and self.headers.get("X-Token") == TOKEN

    def do_GET(self):
        if not self._authorized():
            return self._send(401, {"error": "unauthorized"})
        if urlparse(self.path).path == "/health":
            return self._send(200, state)
        self._send(404, {"error": "not found"})

    def do_POST(self):
        if not self._authorized():
            return self._send(401, {"error": "unauthorized"})
        url = urlparse(self.path)
        if url.path != "/transcribe":
            return self._send(404, {"error": "not found"})
        if not state["ready"]:
            return self._send(503, {"error": "loading" if state["loading"] else (state["error"] or "not ready")})
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 44 or length > MAX_BODY:
            return self._send(400, {"error": "bad audio size"})
        try:
            audio = read_wav(self.rfile.read(length))
        except Exception as e:  # noqa: BLE001
            return self._send(400, {"error": f"bad wav: {str(e)[:100]}"})
        want = (parse_qs(url.query).get("device") or ["auto"])[0]
        prompt = unquote(self.headers.get("X-Prompt") or "")[:600]
        try:
            self._send(200, transcribe(audio, prompt, want))
        except Exception as e:  # noqa: BLE001
            log(f"transcribe failed: {str(e)[:200]}")
            self._send(500, {"error": "transcribe failed"})


def main():
    if not TOKEN:
        log("WHISPER_TOKEN missing; refusing to start")
        sys.exit(2)
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    threading.Thread(target=boot, daemon=True).start()
    log(f"listening on 127.0.0.1:{PORT} (model {MODEL})")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
