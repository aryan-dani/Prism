"""Support answers from Expo's manual index.

Retrieval is the BM25 index in expo/index (manuals only). Generation goes
through the Prism engine. Conversation files stay labels and are not retrieved.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

# Internal index locations. The customer sees the manual's filename instead.
_INTERNAL_PATH = re.compile(
    r"(?:expo://corpus/|expo://|corpus/)[^\n\"'<>]+?\.(?:pdf|docx)",
    re.IGNORECASE,
)
_SOURCE_LABEL = re.compile(r"source\s*url|source\s*path|file\s*path|corpus", re.IGNORECASE)

EXPO_ROOT = Path(__file__).resolve().parent
_BACKEND = EXPO_ROOT.parent / "backend"
for _entry in (str(EXPO_ROOT.parent), str(_BACKEND)):
    if _entry not in sys.path and Path(_entry).is_dir():
        sys.path.insert(0, _entry)


def _title_map(chunks: list | None) -> dict[str, str]:
    found: dict[str, str] = {}
    for chunk in chunks or []:
        meta = getattr(chunk, "metadata", None) or {}
        title = str(meta.get("filename") or meta.get("title") or "").strip()
        url = str(meta.get("source_url") or "").strip()
        if not title:
            continue
        if url:
            found[url] = title
        found[f"expo://corpus/{title}"] = title
        found[f"corpus/{title}"] = title
    return found


def _manual_title(token: str, titles: dict[str, str]) -> str:
    raw = (token or "").strip().strip(".,);\"'")
    if raw in titles:
        return titles[raw]
    name = raw.split("/")[-1].strip()
    for title in titles.values():
        if title == name:
            return title
    return name or "the manual"


def _replace_paths(text: str, titles: dict[str, str]) -> str:
    if not text or not _INTERNAL_PATH.search(text):
        return text

    def swap(match: re.Match[str]) -> str:
        return _manual_title(match.group(0), titles)

    return _INTERNAL_PATH.sub(swap, text)


def hide_internal_paths(answer, chunks: list | None = None):
    """Show manual filenames. Never leave an expo:// or corpus path in the answer."""
    titles = _title_map(chunks)
    answer.direct_answer = _replace_paths(getattr(answer, "direct_answer", "") or "", titles)
    answer.steps = [_replace_paths(step, titles) for step in (answer.steps or [])]
    answer.caveats = [_replace_paths(item, titles) for item in (answer.caveats or [])]
    if getattr(answer, "clarification_question", None):
        answer.clarification_question = _replace_paths(answer.clarification_question, titles)
    if getattr(answer, "sustainability_note", None):
        answer.sustainability_note = _replace_paths(answer.sustainability_note, titles)
    kept = []
    seen_manuals: set[str] = set()
    for fact in answer.key_facts or []:
        original = fact.value or ""
        value = _replace_paths(original, titles)
        label = fact.label or ""
        source_id = fact.source_id
        if source_id and _INTERNAL_PATH.search(source_id):
            source_id = None
        if _INTERNAL_PATH.fullmatch(original.strip()) or (
            _SOURCE_LABEL.search(label) and _INTERNAL_PATH.search(original)
        ):
            label = "Manual"
            value = _manual_title(original, titles)
        if label == "Manual":
            if value in seen_manuals:
                continue
            seen_manuals.add(value)
        fact.label = label
        fact.value = value
        fact.source_id = source_id
        kept.append(fact)
    answer.key_facts = kept
    if getattr(answer, "table", None):
        answer.table.columns = [_replace_paths(column, titles) for column in answer.table.columns]
        answer.table.rows = [
            [_replace_paths(cell, titles) for cell in row] for row in answer.table.rows
        ]
    renamed: list[str] = []
    for source in answer.sources or []:
        title = _manual_title(source, titles) if _INTERNAL_PATH.search(source or "") else source
        if title and title not in renamed:
            renamed.append(title)
    answer.sources = renamed
    return answer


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
    text = "\n\n".join(part for part in parts if part).strip()
    missing = [source for source in (answer.sources or []) if source and source not in text]
    if missing:
        text = f"{text}\n\nManual: {', '.join(missing)}".strip()
    return text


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
    by_title = {info["title"]: info for info in by_url.values()}
    if chosen:
        picked = []
        for item in chosen:
            info = by_url.get(item) or by_title.get(item)
            if info and info not in picked:
                picked.append(info)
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

    answer = hide_internal_paths(
        generate(
            question,
            picked,
            model,
            on_token=on_token,
            on_replace=on_replace,
            history=history,
        ),
        picked,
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
