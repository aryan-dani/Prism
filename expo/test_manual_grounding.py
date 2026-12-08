"""Retrieval and grounding for the three desk questions. No model call."""

from __future__ import annotations

import unittest

from expo.manuals import DirectAnswerTap, ground_manual_answer
from expo.workflow import _refuse_cross_product, retrieve_manuals


class _Answer:
    def __init__(self, text: str, *, no_answer: bool = True) -> None:
        self.direct_answer = text
        self.no_answer = no_answer
        self.confidence = "low"
        self.key_facts = []
        self.steps = []
        self.sources: list[str] = []


class ManualGroundingTest(unittest.TestCase):
    def test_numi_heating_chunk_is_the_heated_seat_passage(self) -> None:
        chunks = retrieve_manuals("The Numi seat is not heating.")
        self.assertTrue(chunks)
        self.assertTrue(all("numi" in str(chunk.metadata.get("filename") or "").lower() for chunk in chunks))
        blob = "\n".join(chunk.text for chunk in chunks).lower()
        self.assertIn("heated seat", blob)
        self.assertIn("heating option", blob)
        answer = ground_manual_answer(
            "The Numi seat is not heating.",
            chunks,
            _Answer("The context does not contain troubleshooting for a heated seat that is not warming."),
        )
        self.assertFalse(answer.no_answer)
        self.assertIn("Numi User-manual.pdf", answer.direct_answer)
        self.assertIn("heated seat", answer.direct_answer.lower())
        self.assertNotIn("does not contain", answer.direct_answer.lower())

    def test_blade_weak_spray_chunk_names_the_clogged_tip(self) -> None:
        chunks = retrieve_manuals("the blade spray is weak")
        self.assertTrue(chunks)
        self.assertTrue(all("blade" in str(chunk.metadata.get("filename") or "").lower() for chunk in chunks))
        blob = "\n".join(chunk.text for chunk in chunks).lower()
        self.assertIn("clogged", blob)
        self.assertIn("spray", blob)
        answer = ground_manual_answer(
            "the blade spray is weak",
            chunks,
            _Answer("The manuals do not establish that for the product you asked about."),
        )
        self.assertFalse(answer.no_answer)
        self.assertIn("BladeHomeownerGuide", answer.direct_answer)
        self.assertIn("clogged", answer.direct_answer.lower())
        kept = _refuse_cross_product("the blade spray is weak", answer, chunks)
        self.assertFalse(kept.no_answer)
        self.assertIn("clogged", kept.direct_answer.lower())

    def test_sensate_file_has_no_install_steps(self) -> None:
        chunks = retrieve_manuals("How do I seat the Sensate faucet?")
        self.assertTrue(chunks)
        self.assertTrue(all("sensate" in str(chunk.metadata.get("filename") or "").lower() for chunk in chunks))
        blob = "\n".join(chunk.text for chunk in chunks).lower()
        self.assertNotIn("installation instructions", blob)
        self.assertIn("firmware", blob)
        answer = ground_manual_answer(
            "How do I seat the Sensate faucet?",
            chunks,
            _Answer("Turn the collar clockwise until the faucet seats."),
        )
        self.assertTrue(answer.no_answer)
        self.assertIn("Sensate Technical Reference Manual.docx", answer.direct_answer)
        self.assertIn("does not include steps for seating or installing the faucet", answer.direct_answer)
        self.assertNotIn("clockwise", answer.direct_answer.lower())
        self.assertTrue(answer.sources)

    def test_numi_still_refuses_a_borrowed_coin_cell(self) -> None:
        chunks = retrieve_manuals("The Numi seat is not heating.")
        answer = _Answer("Replace the CR2032 coin battery.", no_answer=False)
        answer.no_answer = False
        refused = _refuse_cross_product("The Numi seat is not heating.", answer, chunks)
        self.assertTrue(refused.no_answer)
        self.assertNotIn("CR2032", refused.direct_answer)

    def test_direct_answer_tap_reads_json_string(self) -> None:
        tap = DirectAnswerTap()
        pieces = []
        for piece in ('{"direct_ans', 'wer": "Heated seat', ' is warm.","confidence":"low"}'):
            pieces.extend(tap.feed(piece))
        self.assertEqual("".join(pieces), "Heated seat is warm.")
        self.assertTrue(tap.done)


if __name__ == "__main__":
    unittest.main()
