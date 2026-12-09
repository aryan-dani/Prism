"""POST /tts client forwards to the CPU Kokoro server and returns WAV."""

from __future__ import annotations

import json
import os
import threading
import unittest
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import expo.tts as tts


def _silent_wav() -> bytes:
    import io

    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(24000)
        out.writeframes(b"\x00\x00" * 240)
    return buffer.getvalue()


class _Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt: str, *args) -> None:
        return

    def _json(self, code: int, payload: dict) -> None:
        body = json.dumps(payload).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:  # noqa: N802
        if self.path.split("?", 1)[0] == "/health":
            self._json(200, {"engine": "kokoro-onnx", "device": "cpu", "loaded": True, "voice": "af_heart"})
            return
        self._json(404, {"detail": "not found"})

    def do_POST(self) -> None:  # noqa: N802
        length = int(self.headers.get("Content-Length") or "0")
        body = json.loads(self.rfile.read(length).decode())
        if body.get("text") == "fail":
            self._json(503, {"detail": "TTS failed: warmup"})
            return
        wav = _silent_wav()
        self.send_response(200)
        self.send_header("Content-Type", "audio/wav")
        self.send_header("Content-Length", str(len(wav)))
        self.end_headers()
        self.wfile.write(wav)


class TtsClientTest(unittest.TestCase):
    def setUp(self) -> None:
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        host, port = self.server.server_address
        self._prior = os.environ.get("EXPO_TTS_ORIGIN")
        os.environ["EXPO_TTS_ORIGIN"] = f"http://{host}:{port}"

    def tearDown(self) -> None:
        self.server.shutdown()
        self.thread.join(timeout=3)
        self.server.server_close()
        if self._prior is None:
            os.environ.pop("EXPO_TTS_ORIGIN", None)
        else:
            os.environ["EXPO_TTS_ORIGIN"] = self._prior

    def test_empty_text_is_rejected(self) -> None:
        with self.assertRaises(tts.TtsError) as caught:
            tts.synthesize_wav("   ")
        self.assertEqual(caught.exception.status, 400)

    def test_speak_returns_wav(self) -> None:
        wav = tts.synthesize_wav("The shutoff valve is under the sink.", voice="af_heart")
        self.assertTrue(wav.startswith(b"RIFF"))

    def test_remote_error_is_surfaced(self) -> None:
        with self.assertRaises(tts.TtsError) as caught:
            tts.synthesize_wav("fail")
        self.assertEqual(caught.exception.status, 503)
        self.assertIn("warmup", caught.exception.message)

    def test_ready_reads_health(self) -> None:
        status = tts.ready()
        self.assertEqual(status["device"], "cpu")
        self.assertTrue(status["loaded"])
        self.assertTrue(status["host"].startswith("http://127.0.0.1:"))


if __name__ == "__main__":
    unittest.main()
