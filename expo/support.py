"""Support answers from Expo's manual index.

Retrieval is the BM25 index in expo/index (manuals only). Generation goes
through the Prism engine. Conversation files stay labels and are not retrieved.
"""

from __future__ import annotations

import sys
from pathlib import Path

EXPO_ROOT = Path(__file__).resolve().parent
_BACKEND = EXPO_ROOT.parent / "backend"
for _entry in (str(EXPO_ROOT.parent), str(_BACKEND)):
    if _entry not in sys.path and Path(_entry).is_dir():
        sys.path.insert(0, _entry)


def _present(answer) -> str:
    parts = [answer.direct_answer.strip()]
    facts: list[str] = []
    for fact in answer.key_facts:
        value = fact.value
        unit = fact.unit or ""
        if unit and unit.lower() not in value.lower():
            value = f"{value} {unit}".strip()
        facts.append(f"{fact.label}: {value}")
    if facts:
        parts.append("\n".join(facts))
    if answer.steps:
        parts.append("\n".join(f"{index}. {step}" for index, step in enumerate(answer.steps, 1)))
    if answer.caveats and not answer.no_answer:
        parts.append("Note: " + " ".join(answer.caveats))
    return "\n\n".join(part for part in parts if part).strip()


def _source_list(chunks: list, answer) -> list[dict]:
    by_url: dict[str, dict] = {}
    for chunk in chunks:
        url = str(chunk.metadata.get("source_url") or "").strip()
        if not url or url in by_url:
            continue
        by_url[url] = {
            "title": str(chunk.metadata.get("filename") or chunk.metadata.get("title") or "Manual"),
            "source_url": url,
        }
    chosen = [str(url).strip() for url in (getattr(answer, "sources", None) or []) if str(url).strip()]
    if chosen:
        picked = [by_url[url] for url in chosen if url in by_url]
        if picked:
            return picked
    if getattr(answer, "no_answer", False):
        return []
    return list(by_url.values())


def answer_question(question: str, *, model: str, on_token=None, on_replace=None, history=None) -> dict:
    from prism.core.answer import no_context_answer
    from prism.ingest.chunk import count_tokens

    from expo.seams import generate, retrieve

    question = (question or "").strip()
    if not question:
        raise ValueError("question is empty")

    earlier = [
        str(turn.get("text") or "")
        for turn in (history or [])
        if turn.get("role") == "user" and str(turn.get("text") or "").strip()
    ]
    picked = []
    budget = 2800
    for chunk in retrieve(question, earlier=earlier):
        cost = count_tokens(chunk.text)
        if picked and cost > budget:
            break
        picked.append(chunk)
        budget -= cost
        if budget < 400:
            break

    if not picked:
        blank = no_context_answer(question, "customer_support")
        return {
            "reply": _present(blank),
            "confidence": blank.confidence,
            "sources": [],
            "used_manuals": False,
            "no_answer": True,
            "model": model,
            "canonical": blank.model_dump(),
        }

    answer = generate(
        question,
        picked,
        model,
        on_token=on_token,
        on_replace=on_replace,
        history=history,
    )
    return {
        "reply": _present(answer),
        "confidence": answer.confidence,
        "sources": _source_list(picked, answer),
        "used_manuals": not answer.no_answer,
        "no_answer": bool(answer.no_answer),
        "model": model,
        "canonical": answer.model_dump(),
    }
