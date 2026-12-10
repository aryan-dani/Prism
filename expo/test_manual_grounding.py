"""Retrieval and grounding for the three desk questions. No model call."""

from __future__ import annotations

import unittest

from pathlib import Path

from expo.manuals import (
    DirectAnswerTap,
    ground_manual_answer,
    install_passage,
    pick_manual_chunks,
    prepared_refusal,
    product_for,
    rank_manual_indexes,
)
from expo.support import _source_list
from expo.workflow import _refuse_cross_product, retrieve_manuals


class _Chunk:
    def __init__(self, text: str, filename: str) -> None:
        self.text = text
        self.metadata = {"filename": filename, "source_url": f"expo://corpus/{filename}"}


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
        self.assertTrue(
            "Numi User-manual.pdf" in answer.direct_answer
            or "Numi-1-1-Quick-Reference-Guide.pdf" in answer.direct_answer
            or "Numi-K-3901-Homeowners-Guide-1411744-5.pdf" in answer.direct_answer
        )
        self.assertIn("heated seat", answer.direct_answer.lower())
        self.assertIn("do not contain a fault procedure", answer.direct_answer.lower())
        self.assertNotIn("replace the", answer.direct_answer.lower())

    def test_power_save_quotes_the_feature_not_the_power_button(self) -> None:
        question = "What does Power Save do on the Numi toilet?"
        chunks = retrieve_manuals(question)
        self.assertTrue(chunks)
        self.assertIn("power save", chunks[0].text.lower())
        answer = ground_manual_answer(
            question,
            chunks,
            _Answer("Numi User-manual.pdf: Turn the power off and wait 10 seconds."),
        )
        self.assertIn("power save", answer.direct_answer.lower())
        self.assertIn("heated seat", answer.direct_answer.lower())
        self.assertNotIn("10 seconds", answer.direct_answer.lower())
        self.assertFalse(answer.no_answer)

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

    def test_sensate_install_guide_seats_the_faucet(self) -> None:
        chunks = retrieve_manuals("How do I seat the Sensate faucet?")
        self.assertTrue(chunks)
        self.assertTrue(all("sensate" in str(chunk.metadata.get("filename") or "").lower() for chunk in chunks))
        blob = " ".join(" ".join(chunk.text.lower().split()) for chunk in chunks)
        self.assertIn("thread the ring onto the shank", blob)
        self.assertIn("washer contacts the underside of the sink", blob)
        answer = ground_manual_answer(
            "How do I seat the Sensate faucet?",
            chunks,
            _Answer("Turn the collar clockwise until the faucet seats."),
        )
        self.assertFalse(answer.no_answer)
        self.assertIn("Sensate-K-72218-Installation-and-Care-1276182-2.pdf", answer.direct_answer)
        self.assertIn("thread the ring onto the shank", answer.direct_answer.lower())
        self.assertIn("washer contacts the underside", answer.direct_answer.lower())
        self.assertNotIn("clockwise", answer.direct_answer.lower())
        self.assertTrue(answer.sources)

    def test_numi_still_refuses_a_borrowed_coin_cell(self) -> None:
        chunks = retrieve_manuals("The Numi seat is not heating.")
        answer = _Answer("Replace the CR2032 coin battery.", no_answer=False)
        answer.no_answer = False
        refused = _refuse_cross_product("The Numi seat is not heating.", answer, chunks)
        self.assertTrue(refused.no_answer)
        self.assertNotIn("CR2032", refused.direct_answer)

    def test_warranty_length_keeps_residential_and_commercial_terms(self) -> None:
        question = "What is the residential warranty length for an intelligent toilet?"
        chosen = pick_manual_chunks(question, retrieve_manuals(question))
        blob = " ".join(chunk.text for chunk in chosen)
        self.assertIn("normal residential usage for three (3) years", blob)
        self.assertIn("used commercially or used outside of the Americas", blob)
        self.assertIn("one (1) year", blob)
        self.assertTrue(
            any(
                chunk.metadata.get("filename") == "Kohler-Intelligent-Toilet-and-C3-Three-Year-Limited-Warranty.pdf"
                for chunk in chosen
            )
        )
        self.assertIsNone(prepared_refusal(question, chosen))
        answer = ground_manual_answer(question, chosen, _Answer("Numi User-manual.pdf does not say that.", no_answer=True))
        self.assertIn("three (3) years", answer.direct_answer)
        self.assertIn("normal residential", answer.direct_answer.lower())
        self.assertIn("one (1) year", answer.direct_answer)
        self.assertIn("outside of the Americas", answer.direct_answer)
        self.assertIn("commercially", answer.direct_answer.lower())
        self.assertNotIn("does not say that", answer.direct_answer.lower())

    def test_sensate_mount_keeps_the_ring_and_washer(self) -> None:
        question = "How do I mount or seat a Sensate faucet?"
        chosen = pick_manual_chunks(question, retrieve_manuals(question))
        blob = " ".join(" ".join(chunk.text.split()) for chunk in chosen).lower()
        self.assertIn("thread the ring onto the shank", blob)
        self.assertIn("washer contacts the underside of the sink", blob)
        mounted = install_passage(question, chosen)
        self.assertIsNotNone(mounted)
        self.assertIn("washer contacts the underside", mounted[1].lower())
        answer = ground_manual_answer(
            question,
            chosen,
            _Answer("Fasten the solenoid bracket with two screws.", no_answer=False),
        )
        self.assertIn("thread the ring onto the shank", answer.direct_answer.lower())
        self.assertIn("washer contacts the underside of the sink", answer.direct_answer.lower())
        self.assertNotIn("solenoid", answer.direct_answer.lower())

    def test_three_year_warranty_pdf_is_inside_the_answer_window(self) -> None:
        question = "What is the residential warranty length for the intelligent toilet?"
        chunks = retrieve_manuals(question)
        names = [str(chunk.metadata.get("filename") or "") for chunk in chunks]
        pdf = "Kohler-Intelligent-Toilet-and-C3-Three-Year-Limited-Warranty.pdf"
        self.assertIn(pdf, names)
        if "Kohler-Help-Warranty.md" in names:
            self.assertLess(names.index(pdf), names.index("Kohler-Help-Warranty.md"))

    def test_continued_warranty_stays_on_the_product_already_named(self) -> None:
        question = "What is the commercial warranty length in months for use in Dubai?"
        earlier = ["It is the Blade seat and the spray is weak."]
        chunks = retrieve_manuals(question, earlier=earlier)
        answer = ground_manual_answer(
            question,
            chunks,
            _Answer("The commercial warranty is 24 months.", no_answer=False),
            earlier,
        )
        self.assertTrue(answer.no_answer)
        self.assertIn("do not cover that", answer.direct_answer.lower())
        self.assertIn("raise a ticket", answer.direct_answer.lower())
        self.assertNotIn("which product", answer.direct_answer.lower())
        self.assertNotIn("24 months", answer.direct_answer)
        self.assertNotIn(".pdf", answer.direct_answer.lower())

    def test_vague_complaint_asks_which_product(self) -> None:
        question = "It is not working and I am frustrated."
        chunks = retrieve_manuals(question)
        answer = ground_manual_answer(question, chunks, _Answer("Replace the filter and the warranty is 10 years.", no_answer=False))
        self.assertTrue(answer.no_answer)
        self.assertIn("which product", answer.direct_answer.lower())
        self.assertNotIn("10 years", answer.direct_answer)
        self.assertNotIn("filter", answer.direct_answer.lower())
        self.assertEqual(_source_list(chunks, prepared_refusal(question, chunks)), [])

    def test_missing_seal_code_is_not_replaced_with_power_save(self) -> None:
        question = "Which Numi page lists the June 2030 showroom heater seal code?"
        chunks = retrieve_manuals(question)
        invented = _Answer(
            "Numi User-manual.pdf: Power Save reduces the heated seat temperature. The seal code is 4491.",
            no_answer=False,
        )
        answer = ground_manual_answer(question, chunks, invented)
        self.assertTrue(answer.no_answer)
        self.assertNotIn("4491", answer.direct_answer)
        self.assertNotIn("Power Save", answer.direct_answer)
        self.assertIn("do not cover that", answer.direct_answer.lower())
        self.assertNotIn(".pdf", answer.direct_answer.lower())
        self.assertTrue(answer.sources)

    def test_retract_follow_up_stays_on_the_blade_manual(self) -> None:
        question = "After I extend it, how do I retract the wand?"
        chunks = retrieve_manuals(question, earlier=["How do I clean the Blade spray wand?"])
        self.assertTrue(any("blade" in str(chunk.metadata.get("filename") or "").lower() for chunk in chunks))
        answer = ground_manual_answer(
            question,
            chunks,
            _Answer("The manuals do not establish that for the product you asked about."),
        )
        self.assertIn("retract", answer.direct_answer.lower())
        kept = _refuse_cross_product(question, answer, chunks)
        self.assertFalse(kept.no_answer)
        self.assertIn("retract", kept.direct_answer.lower())

    def test_follow_up_keeps_the_product_until_the_question_names_another(self) -> None:
        self.assertEqual(product_for("How do I put the wand back?", ["How do I clean the Blade spray wand?"]), "blade")
        self.assertEqual(product_for("What does Power Save do on the Numi?", ["How do I clean the Blade spray wand?"]), "numi")

    def test_a_how_to_that_is_not_installation_is_not_refused_up_front(self) -> None:
        question = "How do I clear a blockage in the Numi toilet?"
        chunks = retrieve_manuals(question)
        self.assertTrue(chunks)
        self.assertIsNone(prepared_refusal(question, chunks))

    def test_the_thread_does_not_name_the_index(self) -> None:
        text = Path(__file__).resolve().parents[1].joinpath("frontend/src/expo/Support.tsx").read_text(encoding="utf-8")
        self.assertNotIn("In the Expo index", text)
        self.assertNotIn("frequent-question cache", text)
        self.assertNotIn(">Cached<", text)
        self.assertNotIn("Confidence floor", text)
        self.assertNotIn("desk_config.json", text)

    def test_suggestions_are_manual_questions_not_the_refusals(self) -> None:
        text = Path(__file__).resolve().parents[1].joinpath("frontend/src/expo/suggestions.ts").read_text(encoding="utf-8")
        self.assertNotIn("not heating", text.lower())
        self.assertNotIn("seat the sensate", text.lower())
        self.assertGreaterEqual(text.count("?"), 8)
        for question, filename, needle in (
            ("What coin battery does the smart bathroom fan remote use?", "SFC", "2032"),
            ("How do I clean the Blade spray wand?", "Blade", "clogged"),
            ("What does Power Save do on the Numi toilet?", "Numi", "heated seat"),
        ):
            chunks = retrieve_manuals(question)
            blob = "\n".join(chunk.text for chunk in chunks).lower()
            self.assertTrue(chunks, question)
            self.assertIn(filename.lower(), str(chunks[0].metadata.get("filename") or "").lower())
            self.assertIn(needle, blob)

    def test_battery_replacement_keeps_the_cell_and_the_mix_warning(self) -> None:
        question = "How do I replace the batteries in the smart bathroom fan remote?"
        chosen = pick_manual_chunks(question, retrieve_manuals(question))
        blob = "\n".join(chunk.text for chunk in chosen)
        self.assertTrue(chosen)
        self.assertTrue(all(chunk.metadata.get("filename") == "SFCQuickStartGuide.pdf" for chunk in chosen))
        self.assertIn("docking plate", blob.lower())
        self.assertIn("CR2032 3V lithium", blob)
        self.assertIn("Do not mix old and new batteries", blob)
        steps = _Chunk(
            "Remove the remote control from the docking plate. "
            "Open the battery compartment on the remote control by sliding the battery cover upwards. "
            "Remove the batteries. "
            "Install the replacement batteries. "
            "Reinstall the battery cover to the battery compartment. "
            "Place the remote control back on the docking plate.",
            "SFCQuickStartGuide.pdf",
        )
        warning = _Chunk(
            "Replacement batteries must match the existing CR2032 3V lithium battery type.\n"
            "Do not mix old and new batteries, different brands or types of batteries, "
            "such as alkaline, carbon-zinc, or rechargeable batteries.",
            "SFCQuickStartGuide.pdf",
        )
        answer = ground_manual_answer(
            question,
            [steps, warning],
            _Answer(
                "Remove the remote control from the docking plate. Install the replacement batteries.",
                no_answer=False,
            ),
        )
        self.assertIn("docking plate", answer.direct_answer.lower())
        self.assertIn("Place the remote control back on the docking plate.", answer.direct_answer)
        self.assertIn("CR2032 3V lithium", answer.direct_answer)
        self.assertIn("Do not mix old and new batteries", answer.direct_answer)
        self.assertNotIn("screwdriver", answer.direct_answer.lower())
        kept = _refuse_cross_product(question, answer, [steps, warning])
        self.assertFalse(kept.no_answer)
        self.assertIn("CR2032", kept.direct_answer)

    def test_battery_answer_does_not_invent_the_cell_without_that_chunk(self) -> None:
        question = "How do I replace the batteries in the smart bathroom fan remote?"
        steps = _Chunk(
            "Remove the remote control from the docking plate.\nInstall the replacement batteries.",
            "SFCQuickStartGuide.pdf",
        )
        answer = ground_manual_answer(
            question,
            [steps],
            _Answer("Remove the remote control from the docking plate.", no_answer=False),
        )
        self.assertIn("docking plate", answer.direct_answer.lower())
        self.assertNotIn("CR2032", answer.direct_answer)
        self.assertNotIn("mix old and new", answer.direct_answer.lower())

    def test_rank_skips_a_score_without_a_document(self) -> None:
        docs = ["The heated seat warms until the sensor opens."]
        metas = [{"filename": "Numi Homeowner Guide.pdf", "source_priority": 100}]
        ordered = rank_manual_indexes(docs, metas, [1.5, 9.0], "The Numi seat is not heating.")
        self.assertEqual(ordered, [0])

    def test_a_garbled_spray_wand_asks_what_was_meant(self) -> None:
        from expo.manuals import intended_question

        self.assertEqual(
            intended_question("how should i cleave this prey wand on the blade seat"),
            "how should I clean the spray wand on my Blade seat?",
        )
        self.assertIsNone(intended_question("How should I clean the spray wand on my Blade seat?"))

    def test_direct_answer_tap_reads_json_string(self) -> None:
        tap = DirectAnswerTap()
        pieces = []
        for piece in ('{"direct_ans', 'wer": "Heated seat', ' is warm.","confidence":"low"}'):
            pieces.extend(tap.feed(piece))
        self.assertEqual("".join(pieces), "Heated seat is warm.")
        self.assertTrue(tap.done)


if __name__ == "__main__":
    unittest.main()
