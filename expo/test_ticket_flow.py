"""Ticket summary and the local outbox. These tests never call Ollama."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import expo.desk as desk
from expo.delivery import CHANNEL, NOT_SENT
from expo.desk import DeskError, create_conversation, get_conversation, get_ticket, list_tickets, open_ticket
from expo.summary import NOT_STATED, extract_summary


class TicketFlowTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        root = Path(self._tmp.name)
        self.root = root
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

    def _offer(self, conversation_id: str, turns: list[tuple[str, str]]) -> str:
        support_id = "support-offer"
        with desk.LOCK:
            state = desk._load_state()
            conv = state["conversations"][conversation_id]
            for index, (role, text) in enumerate(turns):
                conv["turns"].append(
                    {
                        "id": f"turn-{index}",
                        "role": role,
                        "text": text,
                        "at": desk._now(),
                        "offer_ticket": role == "support" and index == len(turns) - 1,
                        "ticket_id": None,
                    }
                )
            conv["turns"][-1]["id"] = support_id
            desk._store_state(state)
        return support_id

    def test_summary_covers_product_failure_tried_and_wants(self) -> None:
        summary = extract_summary(
            [
                {"role": "user", "text": "The Blade spray is weak. What should I check first?"},
                {
                    "role": "support",
                    "text": "This sits below the medium confidence floor, so I will not state a repair fact.",
                },
                {"role": "user", "text": "I already cleaned the filter and I want a replacement spray head."},
            ]
        )
        self.assertEqual(summary["product"], "Blade")
        self.assertIn("spray is weak", summary["failed"].lower())
        self.assertIn("cleaned the filter", summary["tried"].lower())
        self.assertIn("replacement spray head", summary["wants"].lower())
        self.assertTrue(summary["text"].startswith("Product: Blade"))
        self.assertIn("What failed:", summary["text"])
        self.assertIn("Already tried:", summary["text"])
        self.assertIn("Customer wants:", summary["text"])

    def test_summary_names_numi_and_leaves_tried_unstated(self) -> None:
        summary = extract_summary(
            [{"role": "user", "text": "The Numi seat is not heating. I need a technician."}]
        )
        self.assertEqual(summary["product"], "Numi")
        self.assertIn("not heating", summary["failed"].lower())
        self.assertEqual(summary["tried"], NOT_STATED)
        self.assertIn("technician", summary["wants"].lower())

    def test_summary_keeps_desk_steps_the_customer_already_followed(self) -> None:
        summary = extract_summary(
            [
                {"role": "user", "text": "The toilet keeps running."},
                {"role": "support", "text": "1. Check the flapper.\n2. Turn the water off."},
                {"role": "user", "text": "I did that. It still runs. I want a replacement flapper."},
            ]
        )
        self.assertEqual(summary["product"], "toilet")
        self.assertIn("flapper", summary["tried"].lower())
        self.assertIn("still runs", summary["failed"].lower())
        self.assertIn("replacement flapper", summary["wants"].lower())

    def test_open_ticket_writes_outbox_and_does_not_email(self) -> None:
        def refuse_model(*_args, **_kwargs):
            raise AssertionError("the model was called")

        with (
            patch("expo.workflow._answer", refuse_model),
            patch("prism.core.ollama_client.get_ollama_client", refuse_model),
        ):
            created = create_conversation()
            support_id = self._offer(
                created["id"],
                [
                    ("user", "The Blade spray is weak. What should I check first?"),
                    ("user", "I already cleaned the filter and I want a replacement spray head."),
                    ("support", "I can raise a ticket and a specialist will follow up."),
                ],
            )
            result = open_ticket(created["id"], support_id)
        delivery = result["delivery"]
        self.assertEqual(delivery["state"], "queued")
        self.assertEqual(delivery["channel"], CHANNEL)
        self.assertFalse(delivery["sent"])
        self.assertFalse(delivery["emailed"])
        self.assertEqual(delivery["detail"], NOT_SENT)
        stored_line = json.loads((self.root / "outbox.jsonl").read_text(encoding="utf-8"))
        self.assertEqual(stored_line["summary"]["text"], result["summary"]["text"])
        self.assertFalse(stored_line["delivery"]["emailed"])
        stored = get_conversation(created["id"])
        offer = next(turn for turn in stored["turns"] if turn["id"] == support_id)
        self.assertEqual(offer["ticket_id"], result["ticket_id"])
        self.assertEqual(offer["ticket_summary"]["product"], "Blade")
        again = open_ticket(created["id"], support_id)
        self.assertEqual(again["ticket_id"], result["ticket_id"])
        lines = [
            line
            for line in (self.root / "outbox.jsonl").read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]
        self.assertEqual(len(lines), 1)

    def test_failed_delivery_leaves_the_case_unticketed(self) -> None:
        def down(_ticket):
            raise RuntimeError("kohler down")

        created = create_conversation()
        support_id = self._offer(
            created["id"],
            [
                ("user", "The Sensate faucet drips."),
                ("support", "I can raise a ticket."),
            ],
        )
        with patch("expo.delivery.post_to_kohler", down), self.assertRaises(DeskError) as caught:
            open_ticket(created["id"], support_id)
        self.assertEqual(caught.exception.status, 502)
        stored = get_conversation(created["id"])
        self.assertTrue(all(not turn.get("ticket_id") for turn in stored["turns"]))
        self.assertFalse((self.root / "outbox.jsonl").exists())

    def test_legacy_ticket_is_not_marked_sent(self) -> None:
        record = {
            "id": "tkt_legacy",
            "conversation_id": "old",
            "question": "The sink is cracked.",
            "created_at": "2026-01-01T00:00:00+00:00",
            "status": "open",
        }
        (self.root / "tickets.jsonl").write_text(json.dumps(record) + "\n", encoding="utf-8")
        listed = list_tickets()["tickets"]
        self.assertEqual(listed[0]["id"], "tkt_legacy")
        self.assertFalse(listed[0]["delivery"]["sent"])
        self.assertFalse(listed[0]["delivery"]["emailed"])
        self.assertEqual(listed[0]["delivery"]["state"], "not_delivered")
        full = get_ticket("tkt_legacy")
        self.assertEqual(full["transcript"], [])
        self.assertIn("was not sent", full["delivery"]["detail"])

    def test_review_routes_return_summary_transcript_and_delivery(self) -> None:
        from expo.server import TicketRequest, ticket_list, ticket_one, tickets

        created = create_conversation()
        support_id = self._offer(
            created["id"],
            [
                ("user", "How do I seat the Sensate faucet?"),
                ("support", "I can raise a ticket."),
            ],
        )
        body = tickets(TicketRequest(conversation_id=created["id"], turn_id=support_id))
        self.assertEqual(body["summary"]["product"], "Sensate")
        self.assertFalse(body["delivery"]["emailed"])
        listing = ticket_list()
        self.assertEqual(listing["tickets"][0]["id"], body["ticket_id"])
        payload = ticket_one(body["ticket_id"])
        self.assertEqual(payload["summary"]["text"], body["summary"]["text"])
        self.assertTrue(
            any(turn["role"] == "user" and "Sensate" in turn["text"] for turn in payload["transcript"])
        )
        self.assertEqual(payload["delivery"]["channel"], "local_outbox")
        from fastapi import HTTPException

        with self.assertRaises(HTTPException) as missing:
            ticket_one("tkt_missing")
        self.assertEqual(missing.exception.status_code, 404)

    def test_seams_stay_separate(self) -> None:
        from expo import seams

        self.assertIsNot(seams.retrieve, seams.generate)
        self.assertIsNot(seams.generate, seams.deliver)
        self.assertIsNot(seams.deliver, seams.summarize)
        summary_source = (desk.EXPO_ROOT / "summary.py").read_text(encoding="utf-8").lower()
        delivery_source = (desk.EXPO_ROOT / "delivery.py").read_text(encoding="utf-8").lower()
        self.assertNotIn("ollama", summary_source)
        self.assertNotIn("ollama", delivery_source)

    def _ranks(self, floor: str) -> dict:
        return {
            "confidence_threshold": floor,
            "confidence_rank": {"none": 0, "low": 1, "medium": 2, "high": 3},
        }

    def test_low_answer_is_served_when_floor_is_none(self) -> None:
        decided = desk.apply_threshold(
            {
                "reply": "Check the aerator, then tell me the model number.",
                "confidence": "low",
                "no_answer": False,
                "sources": [{"title": "Guide", "source_url": "expo://corpus/guide"}],
                "used_manuals": True,
            },
            self._ranks("none"),
        )
        self.assertFalse(decided["offer_ticket"])
        self.assertEqual(decided["reply"], "Check the aerator, then tell me the model number.")
        self.assertEqual(decided["confidence"], "low")
        self.assertTrue(decided["used_manuals"])

    def test_no_answer_at_floor_none_is_not_rewritten_as_a_ticket(self) -> None:
        decided = desk.apply_threshold(
            {
                "reply": "The manuals do not list this order.",
                "confidence": "low",
                "no_answer": True,
                "sources": [],
                "used_manuals": False,
            },
            self._ranks("none"),
        )
        self.assertTrue(decided["offer_ticket"])
        self.assertNotIn("confidence floor", decided["reply"])
        self.assertIn("order", decided["reply"])

    def test_low_answer_is_refused_only_when_it_is_below_the_floor(self) -> None:
        decided = desk.apply_threshold(
            {
                "reply": "Check the aerator.",
                "confidence": "low",
                "no_answer": False,
                "sources": [],
                "used_manuals": False,
            },
            self._ranks("medium"),
        )
        self.assertTrue(decided["offer_ticket"])
        self.assertIn("medium confidence floor", decided["reply"])

    def test_cached_ticket_above_the_floor_is_not_replayed(self) -> None:
        config = self._ranks("none")
        question = "where is the customer care number in the fan guide"
        desk.store_cache(
            question,
            {
                "reply": "This sits below the none confidence floor, so I will not state a repair fact.",
                "confidence": "low",
                "no_answer": True,
                "offer_ticket": True,
                "sources": [],
                "used_manuals": False,
            },
            config,
        )
        self.assertIsNone(desk.lookup_cache(question, config))

    def test_cited_low_answer_is_not_a_ticket(self) -> None:
        decided = desk.apply_threshold(
            {
                "reply": "Power Save reduces the heated seat temperature.",
                "confidence": "low",
                "no_answer": False,
                "sources": [{"title": "Numi User-manual.pdf", "source_url": "expo://corpus/Numi User-manual.pdf"}],
                "used_manuals": True,
            },
            self._ranks("none"),
        )
        self.assertFalse(decided["offer_ticket"])

    def test_missing_manual_fact_recommends_a_ticket(self) -> None:
        decided = desk.apply_threshold(
            {
                "reply": "The Sensate file does not include seating steps.",
                "confidence": "low",
                "no_answer": True,
                "sources": [{"title": "Sensate Technical Reference Manual.docx", "source_url": "expo://x"}],
                "used_manuals": False,
            },
            self._ranks("none"),
        )
        self.assertTrue(decided["offer_ticket"])
        self.assertIn("seating", decided["reply"])

    def test_manual_raise_on_a_cited_answer_stays_in_the_outbox(self) -> None:
        created = create_conversation()
        with desk.LOCK:
            state = desk._load_state()
            conv = state["conversations"][created["id"]]
            conv["turns"] = [
                {"id": "u1", "role": "user", "text": "How do I clean the Blade spray wand?", "at": desk._now()},
                {
                    "id": "s1",
                    "role": "support",
                    "text": "Clean the spray tip with a soft brush.",
                    "at": desk._now(),
                    "offer_ticket": False,
                    "used_manuals": True,
                    "no_answer": False,
                },
            ]
            desk._store_state(state)
        result = desk.open_ticket(created["id"], "s1", manual=True)
        self.assertEqual(result["delivery"]["channel"], "local_outbox")
        self.assertFalse(result["delivery"]["emailed"])
        self.assertEqual(result["summary"]["product"], "Blade")
        stored = get_conversation(created["id"])
        turn = next(item for item in stored["turns"] if item["id"] == "s1")
        self.assertEqual(turn["ticket_id"], result["ticket_id"])

    def test_delete_removes_the_case_and_does_not_recreate_it(self) -> None:
        created = create_conversation()
        other = create_conversation()
        self.assertEqual(desk.delete_conversation(created["id"])["deleted"], created["id"])
        with self.assertRaises(DeskError):
            get_conversation(created["id"])
        self.assertEqual(get_conversation(other["id"])["id"], other["id"])

    def test_format_renders_the_stored_object_without_a_model(self) -> None:
        created = create_conversation()
        canonical = {
            "query": "How do I clean the Blade spray wand?",
            "domain": "customer_support",
            "direct_answer": "Clean the spray tip with a soft-bristled brush and hot water.",
            "key_facts": [
                {"label": "Tool", "value": "soft-bristled brush"},
                {"label": "Water", "value": "hot"},
                {"label": "Part", "value": "spray tip"},
            ],
            "steps": ["Raise the lid and seat.", "Extend the wand.", "Clean the tip."],
            "table": None,
            "caveats": [],
            "sources": ["expo://corpus/BladeHomeownerGuide (1).pdf"],
            "confidence": "high",
            "no_answer": False,
        }
        with desk.LOCK:
            state = desk._load_state()
            state["conversations"][created["id"]]["turns"] = [
                {"id": "s1", "role": "support", "text": canonical["direct_answer"], "canonical": canonical}
            ]
            desk._store_state(state)
        prose = desk.render_turn_format(created["id"], "s1", "prose")
        json_body = desk.render_turn_format(created["id"], "s1", "json")
        xml_body = desk.render_turn_format(created["id"], "s1", "xml")
        email = desk.render_turn_format(created["id"], "s1", "email")
        excel = desk.render_turn_format(created["id"], "s1", "excel")
        self.assertIn("soft-bristled brush", prose["content"])
        self.assertIn("spray tip", json_body["content"])
        self.assertIn("<", xml_body["content"])
        self.assertTrue(email["content"].startswith("Subject:"))
        self.assertTrue(excel["binary"])
        self.assertGreater(len(excel["content"]), 20)

    def _assert_no_internal_path(self, text: str, title: str) -> None:
        lowered = text.lower()
        self.assertNotIn("expo://", lowered)
        self.assertNotIn("corpus/", lowered)
        self.assertNotIn("corpus\\", lowered)
        self.assertIn(title, text)

    def test_answer_text_and_formats_hide_corpus_paths(self) -> None:
        import base64
        from io import BytesIO

        from openpyxl import load_workbook
        from prism.core.answer import CanonicalAnswer

        from expo.support import _present, hide_internal_paths

        title = "SFCQuickStartGuide.pdf"
        path = f"expo://corpus/{title}"
        raw = CanonicalAnswer.model_validate(
            {
                "query": "On the smart bathroom fan, which coin battery does the remote take?",
                "domain": "customer_support",
                "direct_answer": f"The remote uses a CR2032 cell. See {path}.",
                "key_facts": [
                    {"label": "Battery Type", "value": "CR2032 3V lithium"},
                    {"label": "Source URL", "value": path, "source_id": path},
                    {"label": "Where", "value": f"Listed in corpus/{title}"},
                ],
                "steps": [f"Read corpus/{title} before replacing the cell."],
                "caveats": [f"Do not mix batteries. Source file {path}."],
                "sources": [path],
                "confidence": "high",
                "no_answer": False,
            }
        )
        shown = _present(hide_internal_paths(CanonicalAnswer.model_validate(raw.model_dump())))
        self._assert_no_internal_path(shown, title)
        self.assertNotIn("Battery Type:", shown)
        self.assertNotIn("1. Read", shown)
        titled = _present(
            CanonicalAnswer.model_validate(
                {
                    "query": "Which coin battery does the fan remote take?",
                    "domain": "customer_support",
                    "direct_answer": "The remote uses a CR2032 cell.",
                    "sources": [title],
                    "confidence": "high",
                    "no_answer": False,
                }
            )
        )
        self.assertNotIn("expo://", titled.lower())
        self.assertIn("CR2032", titled)
        self.assertNotIn("Manual:", titled)

        created = create_conversation()
        with desk.LOCK:
            state = desk._load_state()
            state["conversations"][created["id"]]["turns"] = [
                {
                    "id": "s1",
                    "role": "support",
                    "text": raw.direct_answer,
                    "canonical": raw.model_dump(),
                }
            ]
            desk._store_state(state)
        for fmt in ("prose", "json", "xml", "email"):
            self._assert_no_internal_path(
                desk.render_turn_format(created["id"], "s1", fmt)["content"],
                title,
            )
        excel = desk.render_turn_format(created["id"], "s1", "excel")
        blob = base64.b64decode(excel["content"])
        self.assertNotIn(b"expo://", blob.lower())
        self.assertNotIn(b"corpus/", blob.lower())
        book = load_workbook(BytesIO(blob))
        cells = "\n".join(
            str(value)
            for row in book.active.iter_rows(values_only=True)
            for value in row
            if value is not None
        )
        self._assert_no_internal_path(cells, title)

    def test_cited_passage_marks_a_sentence_from_the_chunk(self) -> None:
        from expo.support import cited_passage

        chunk = (
            "[SFCQuickStartGuide.pdf]\n"
            "Humidity. Hold the fan button for 3 seconds until the beep. "
            "Waiting 3 seconds after the last press saves the setting."
        )
        passage, highlight = cited_passage(chunk, "hold the fan button for 3 seconds until the beep")
        self.assertIn(highlight, passage)
        self.assertIn("fan button", highlight.lower())
        self.assertIn(highlight, passage)


if __name__ == "__main__":
    unittest.main()
