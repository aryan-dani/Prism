"""Uncached generation emits more than one token before the reply settles."""

from __future__ import annotations

import json
import unittest
from unittest.mock import patch

from expo.workflow import _answer


class _Chunk:
    def __init__(self, text: str, filename: str, url: str) -> None:
        self.text = text
        self.metadata = {"filename": filename, "source_url": url, "title": filename}
        self.fused_score = 1.0


class _FakeClient:
    def __init__(self, raw: str) -> None:
        self.raw = raw

    def chat(self, **kwargs):
        if kwargs.get("stream"):
            size = 18
            return ({"message": {"content": self.raw[i : i + size]}} for i in range(0, len(self.raw), size))
        return {"message": {"content": self.raw}}


class StreamTokenTest(unittest.TestCase):
    def test_uncached_answer_emits_more_than_one_token(self) -> None:
        question = "The Blade spray wand is clogged."
        chunk = _Chunk(
            "Cleaning the Spray Wand. The spray tip can become clogged. "
            "Clean the spray wand with a soft-bristled brush and hot water.",
            "BladeHomeownerGuide (1).pdf",
            "expo://corpus/BladeHomeownerGuide (1).pdf",
        )
        payload = {
            "query": question,
            "domain": "customer_support",
            "direct_answer": "Clean the spray wand with a soft-bristled brush and hot water.",
            "key_facts": [],
            "steps": ["Raise the lid.", "Extend the wand.", "Clean the tip."],
            "caveats": [],
            "sources": [chunk.metadata["source_url"]],
            "confidence": "high",
            "no_answer": False,
        }
        raw = json.dumps(payload)
        tokens: list[str] = []
        with patch("prism.core.ollama_client.get_ollama_client", return_value=_FakeClient(raw)):
            answer = _answer(question, [chunk], "qwen3.5:9b-q4_K_M", on_token=tokens.append)
        self.assertGreater(len(tokens), 1)
        self.assertIn("spray wand", answer.direct_answer.lower())
        self.assertFalse(answer.no_answer)

    def test_absent_fact_streams_only_the_refusal(self) -> None:
        question = "Which Numi page lists the August 2032 showroom seal code?"
        chunk = _Chunk(
            "Power Save. Conserves energy by reducing the heated seat temperature.",
            "Numi User-manual.pdf",
            "expo://corpus/Numi User-manual.pdf",
        )

        def chat(**_kwargs):
            raise AssertionError("the model must not draft a missing fact")

        tokens: list[str] = []
        with patch("prism.core.ollama_client.get_ollama_client", return_value=type("Client", (), {"chat": staticmethod(chat)})()):
            answer = _answer(question, [chunk], "qwen3.5:9b-q4_K_M", on_token=tokens.append)
        shown = "".join(tokens).lower()
        self.assertGreater(len(tokens), 1)
        self.assertIn("do not cover that", shown)
        self.assertIn("raise a ticket", shown)
        self.assertNotIn("will not guess", shown)
        self.assertNotIn(".pdf", shown)
        self.assertNotIn("power save", shown)
        self.assertTrue(answer.no_answer)


if __name__ == "__main__":
    unittest.main()
