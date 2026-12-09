"""Expo TTS client.

POST /tts on this API forwards to Kokoro running on the GPU PC CPU
(http://100.111.110.89:8096). Synthesis does not run in this process
and does not use the GPU, so dengcao/Qwen3-14B:Q5_K_M stays resident.
"""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.request

DEFAULT_ORIGIN = "http://100.111.110.89:8096"
DEFAULT_VOICE = "af_heart"
MAX_CHARS = 1200


class TtsError(Exception):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


def origin() -> str:
    return os.environ.get("EXPO_TTS_ORIGIN", DEFAULT_ORIGIN).rstrip("/")


def _detail(raw: bytes, fallback: str) -> str:
    text = raw.decode(errors="replace").strip()
    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        return text or fallback
    if isinstance(data, dict) and data.get("detail"):
        return str(data["detail"])
    return text or fallback


def synthesize_wav(text: str, *, voice: str = DEFAULT_VOICE) -> bytes:
    """Return one WAV for the spoken lead. Empty text raises."""
    clean = " ".join((text or "").split()).strip()
    if not clean:
        raise TtsError(400, "nothing to speak")
    if len(clean) > MAX_CHARS:
        clean = clean[: MAX_CHARS - 3].rstrip() + "…"
    chosen = (voice or DEFAULT_VOICE).strip() or DEFAULT_VOICE
    payload = json.dumps({"text": clean, "voice": chosen}).encode()
    request = urllib.request.Request(
        f"{origin()}/tts",
        data=payload,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=45) as response:
            wav = response.read()
    except urllib.error.HTTPError as exc:
        raise TtsError(exc.code, _detail(exc.read(), "TTS failed")) from exc
    except TtsError:
        raise
    except Exception as exc:  # noqa: BLE001
        raise TtsError(503, f"CPU TTS at {origin()} did not answer: {exc}") from exc
    if not wav.startswith(b"RIFF"):
        raise TtsError(502, "CPU TTS returned something other than WAV")
    return wav


def ready() -> dict:
    try:
        with urllib.request.urlopen(f"{origin()}/health", timeout=3) as response:
            data = json.loads(response.read().decode())
    except Exception as exc:  # noqa: BLE001
        return {
            "engine": "kokoro-onnx",
            "voice": DEFAULT_VOICE,
            "device": "cpu",
            "host": origin(),
            "loaded": False,
            "error": str(exc),
        }
    if not isinstance(data, dict):
        data = {}
    data.setdefault("engine", "kokoro-onnx")
    data.setdefault("voice", DEFAULT_VOICE)
    data.setdefault("device", "cpu")
    data["host"] = origin()
    return data
