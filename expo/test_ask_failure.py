"""A timed-out answer stays on the case as a sentence, not a blank turn."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import expo.desk as desk
from expo.desk import create_conversation, failure_message, get_conversation
from expo.warmup import WarmError


class AskFailureTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        root = Path(self._tmp.name)
        self._patches = [
            patch.object(desk, "CONVERSATIONS_PATH", root / "conversations.json"),
            patch.object(desk, "CACHE_PATH", root / "cache.json"),
            patch.object(desk, "TICKETS_PATH", root / "tickets.jsonl"),
            patch.object(desk, "OUTBOX_PATH", root / "outbox.jsonl"),
            patch.object(desk, "LIVE_CHUNKS", root / "chunks.jsonl"),
            patch.object(desk, "LIVE_BM25", root / "bm25.pkl"),
        ]
        for item in self._patches:
            item.start()

    def tearDown(self) -> None:
        for item in reversed(self._patches):
            item.stop()
        self._tmp.cleanup()

    def test_failure_message_unwraps_a_detail_blob(self) -> None:
        raw = '["detail":"Ollama at http://100.111.110.89:11434 did not answer: timed out"]'
        text = failure_message(RuntimeError(raw))
        self.assertEqual(text, "Ollama at http://100.111.110.89:11434 did not answer: timed out")
        self.assertNotIn("[", text)
        self.assertNotIn("{", text)

    def test_timeout_stays_on_the_case(self) -> None:
        created = create_conversation()
        question = "How do I replace the batteries in the smart bathroom fan remote?"
        boom = WarmError(502, "Ollama at http://100.111.110.89:11434 did not answer: timed out")
        with patch.object(desk, "_model_name", return_value="qwen3.5:9b-q4_K_M"), patch(
            "expo.support.answer_question", side_effect=boom
        ):
            with self.assertRaises(WarmError):
                desk.ask_in_conversation(created["id"], question)
        saved = get_conversation(created["id"])
        self.assertFalse(saved["pending"])
        self.assertEqual(saved["status"], "open")
        self.assertEqual(saved["turns"][0]["role"], "user")
        self.assertEqual(saved["turns"][0]["text"], question)
        self.assertEqual(saved["turns"][1]["role"], "support")
        self.assertTrue(saved["turns"][1]["error"])
        self.assertIn("did not answer", saved["turns"][1]["text"])
        self.assertNotIn("[", saved["turns"][1]["text"])
        self.assertIn("did not answer", saved["preview"])


if __name__ == "__main__":
    unittest.main()
