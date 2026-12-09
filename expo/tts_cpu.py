"""Kokoro TTS for the Expo desk, on the GPU PC's CPU.

Run this on dell@100.111.110.89. It listens on 100.111.110.89:8096 and
uses onnxruntime's CPUExecutionProvider only, so dengcao/Qwen3-14B:Q5_K_M
stays resident on the GPU.

    C:\\Users\\Dell\\prism-tts\\.venv\\Scripts\\python.exe -u tts_cpu.py

Install the CPU build, not the GPU one:

    pip install "kokoro-onnx==0.6.1" "onnxruntime==1.32.0" "numpy>=2"
"""

from __future__ import annotations

import io
import json
import os
import sys
import threading
import traceback
import urllib.request
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

# This process only. Do not hide the GPU from Ollama.
os.environ["ONNX_PROVIDER"] = "CPUExecutionProvider"
os.environ["CUDA_VISIBLE_DEVICES"] = "-1"

import numpy as np
import onnxruntime as ort

HOST = os.environ.get("EXPO_TTS_BIND", "100.111.110.89")
PORT = int(os.environ.get("EXPO_TTS_PORT", "8096"))
DEFAULT_VOICE = "af_heart"
DEFAULT_LANG = "en-us"
DEFAULT_SPEED = 1.0
MAX_CHARS = 1200

ROOT = Path(__file__).resolve().parent
MODEL_DIR = ROOT / "tts_models"
MODEL_ONNX = MODEL_DIR / "kokoro-v1.0.onnx"
VOICES_BIN = MODEL_DIR / "voices-v1.0.bin"
MODEL_URL = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx"
VOICES_URL = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin"

_lock = threading.Lock()
_engine = None
_providers: list[str] = []
_log_path = ROOT / "tts.log"


def _log(message: str) -> None:
    print(message, flush=True)
    with _log_path.open("a", encoding="utf-8") as handle:
        handle.write(message + "\n")


def _download(url: str, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.is_file() and dest.stat().st_size > 100_000:
        _log(f"have {dest.name}")
        return
    tmp = dest.with_suffix(dest.suffix + ".part")
    _log(f"downloading {dest.name}")
    try:
        urllib.request.urlretrieve(url, tmp)
        tmp.replace(dest)
    finally:
        if tmp.exists():
            tmp.unlink()


def _wav(samples: np.ndarray, sample_rate: int) -> bytes:
    audio = np.asarray(samples, dtype=np.float32)
    pcm = np.clip(audio * 32767.0, -32768, 32767).astype(np.int16)
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(int(sample_rate))
        out.writeframes(pcm.tobytes())
    return buffer.getvalue()


def _load() -> None:
    global _engine, _providers
    available = ort.get_available_providers()
    if "CPUExecutionProvider" not in available:
        raise RuntimeError(f"CPUExecutionProvider is missing from {available}")
    _download(MODEL_URL, MODEL_ONNX)
    _download(VOICES_URL, VOICES_BIN)
    from kokoro_onnx import Kokoro

    session = ort.InferenceSession(str(MODEL_ONNX), providers=["CPUExecutionProvider"])
    _providers = list(session.get_providers())
    if _providers != ["CPUExecutionProvider"]:
        raise RuntimeError(f"refusing to start on providers {_providers}")
    _engine = Kokoro.from_session(session, str(VOICES_BIN))
    _engine.create("Ready.", voice=DEFAULT_VOICE, speed=DEFAULT_SPEED, lang=DEFAULT_LANG)
    _log(f"kokoro ready providers={_providers} voice={DEFAULT_VOICE}")


def _speak(text: str, voice: str) -> bytes:
    clean = " ".join((text or "").split()).strip()
    if not clean:
        raise ValueError("nothing to speak")
    if len(clean) > MAX_CHARS:
        clean = clean[: MAX_CHARS - 3].rstrip() + "…"
    chosen = (voice or DEFAULT_VOICE).strip() or DEFAULT_VOICE
    if _engine is None:
        raise RuntimeError("Kokoro is not loaded")
    with _lock:
        samples, sample_rate = _engine.create(
            clean,
            voice=chosen,
            speed=DEFAULT_SPEED,
            lang=DEFAULT_LANG,
        )
    return _wav(samples, int(sample_rate))


def _status() -> dict:
    return {
        "engine": "kokoro-onnx",
        "voice": DEFAULT_VOICE,
        "device": "cpu",
        "providers": _providers,
        "loaded": _engine is not None,
        "host": f"http://{HOST}:{PORT}",
        "error": None,
    }


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args) -> None:
        _log(f"{self.address_string()} {fmt % args}")

    def _json(self, code: int, payload: dict) -> None:
        body = json.dumps(payload).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self) -> dict:
        length = int(self.headers.get("Content-Length") or "0")
        if length <= 0 or length > 64_000:
            raise ValueError("nothing to speak")
        raw = self.rfile.read(length)
        data = json.loads(raw.decode())
        if not isinstance(data, dict):
            raise ValueError("nothing to speak")
        return data

    def do_GET(self) -> None:  # noqa: N802
        path = self.path.split("?", 1)[0]
        if path not in ("/health", "/tts"):
            self._json(404, {"detail": "not found"})
            return
        self._json(200, _status())

    def do_POST(self) -> None:  # noqa: N802
        path = self.path.split("?", 1)[0]
        if path != "/tts":
            self._json(404, {"detail": "not found"})
            return
        try:
            body = self._read_json()
            wav = _speak(str(body.get("text") or ""), str(body.get("voice") or ""))
        except ValueError as exc:
            self._json(400, {"detail": str(exc)})
            return
        except KeyError:
            self._json(400, {"detail": "unknown voice"})
            return
        except Exception as exc:  # noqa: BLE001
            self._json(503, {"detail": f"TTS failed: {exc}"})
            return
        self.send_response(200)
        self.send_header("Content-Type", "audio/wav")
        self.send_header("Content-Length", str(len(wav)))
        self.end_headers()
        self.wfile.write(wav)


def main() -> None:
    _log_path.write_text("", encoding="utf-8")
    try:
        _load()
    except Exception:
        _log(traceback.format_exc())
        raise SystemExit(1) from None
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    _log(f"listening on http://{HOST}:{PORT}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        server.shutdown()


if __name__ == "__main__":
    sys.exit(main())
