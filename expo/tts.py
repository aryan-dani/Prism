"""Local Kokoro TTS for the Expo desk.

Runs on CPU via onnxruntime so dengcao/Qwen3-14B:Q5_K_M stays on the GPU.
Weights live under expo/tts_models/ and are downloaded once if missing.
"""

from __future__ import annotations

import io
import threading
import urllib.request
import wave
from pathlib import Path

import numpy as np

EXPO_ROOT = Path(__file__).resolve().parent
MODEL_DIR = EXPO_ROOT / "tts_models"
MODEL_ONNX = MODEL_DIR / "kokoro-v1.0.onnx"
VOICES_BIN = MODEL_DIR / "voices-v1.0.bin"
MODEL_URL = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx"
VOICES_URL = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin"

# Natural American English voice; ~82M params, CPU only.
DEFAULT_VOICE = "af_heart"
DEFAULT_LANG = "en-us"
DEFAULT_SPEED = 1.0

_lock = threading.Lock()
_engine = None
_load_error: str | None = None


class TtsError(Exception):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


def _download(url: str, dest: Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    try:
        urllib.request.urlretrieve(url, tmp)
        tmp.replace(dest)
    finally:
        if tmp.exists():
            tmp.unlink(missing_ok=True)


def ensure_models() -> None:
    if not MODEL_ONNX.is_file() or MODEL_ONNX.stat().st_size < 1_000_000:
        _download(MODEL_URL, MODEL_ONNX)
    if not VOICES_BIN.is_file() or VOICES_BIN.stat().st_size < 100_000:
        _download(VOICES_URL, VOICES_BIN)


def _get_engine():
    global _engine, _load_error
    with _lock:
        if _engine is not None:
            return _engine
        if _load_error:
            raise TtsError(503, _load_error)
        try:
            ensure_models()
            from kokoro_onnx import Kokoro

            _engine = Kokoro(str(MODEL_ONNX), str(VOICES_BIN))
            return _engine
        except Exception as exc:  # noqa: BLE001 — surface as a desk-friendly error
            _load_error = f"Kokoro TTS failed to load: {exc}"
            raise TtsError(503, _load_error) from exc


def synthesize_wav(text: str, *, voice: str = DEFAULT_VOICE) -> bytes:
    """Return one WAV for the spoken lead. Empty text raises."""
    clean = " ".join((text or "").split()).strip()
    if not clean:
        raise TtsError(400, "nothing to speak")
    if len(clean) > 1200:
        clean = clean[:1197].rstrip() + "…"

    engine = _get_engine()
    samples, sample_rate = engine.create(clean, voice=voice, speed=DEFAULT_SPEED, lang=DEFAULT_LANG)
    audio = np.asarray(samples, dtype=np.float32)
    pcm = np.clip(audio * 32767.0, -32768, 32767).astype(np.int16)

    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(int(sample_rate))
        out.writeframes(pcm.tobytes())
    return buffer.getvalue()


def ready() -> dict:
    present = MODEL_ONNX.is_file() and VOICES_BIN.is_file()
    return {
        "engine": "kokoro-onnx",
        "voice": DEFAULT_VOICE,
        "device": "cpu",
        "models_present": present,
        "loaded": _engine is not None,
        "error": _load_error,
    }
