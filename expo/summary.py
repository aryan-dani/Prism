"""Extractive ticket summary. No model and no network.

``text`` is what the Kohler team receives. A model replaces
``expo.seams.summarize``; this module stays the default that works while
that plug-in is empty.
"""

from __future__ import annotations

import re

NOT_STATED = "Not stated"

# Longer names first so "kitchen sink" wins over "sink" when they start together.
_PRODUCTS: tuple[tuple[str, str], ...] = (
    ("smart bathroom fan", "smart bathroom fan"),
    ("bathroom fan", "bathroom fan"),
    ("bath fan", "bathroom fan"),
    ("cleansing seat", "cleansing seat"),
    ("kitchen sink", "kitchen sink"),
    ("bathroom sink", "bathroom sink"),
    ("bathtub", "bathtub"),
    ("sensate", "Sensate"),
    ("bidet", "bidet"),
    ("numi", "Numi"),
    ("blade", "Blade"),
    ("faucet", "faucet"),
    ("toilet", "toilet"),
    ("sink", "sink"),
    ("bath", "bath"),
)

_FAIL = re.compile(
    r"\b(weak|leaks?|leaking|drips?|dripping|won't|will not|doesn't|does not|"
    r"isn't|is not|not heating|not working|broken|noises?|noisy|cold|error|keeps running|"
    r"clog(?:ged)?|failed|failure|stuck|loose|cracked|missing|damaged|wrong|slow)\b",
    re.I,
)
_TRIED = re.compile(
    r"\b(already|i tried|i've tried|i have tried|we tried|we've tried|i checked|"
    r"i cleaned|i reset|i replaced|i tightened|i restarted|i flushed|i reseated|"
    r"i reinstalled|i did that|i followed)\b",
    re.I,
)
_WANT = re.compile(
    r"\b(i want|i need|i'd like|i would like|please|can you|could you|send me|"
    r"replacement|refund|technician|warranty)\b",
    re.I,
)
_STILL = re.compile(
    r"\b(still|didn't help|did not help|no change|same problem|that didn't work|"
    r"did not work|no luck)\b",
    re.I,
)
_QUESTION = re.compile(r"^(how|what|where|when|why|can|could|should)\b", re.I)
_AND = re.compile(r"\s+\band\b\s+", re.I)
_SENTENCE = re.compile(r"[^.!?]+[.!?]+|[^.!?]+$")
_STEP = re.compile(r"\s*\d+[.)]\s+(.*)")


def _product(text: str) -> str | None:
    best: str | None = None
    best_at: int | None = None
    best_len = -1
    for needle, label in _PRODUCTS:
        match = re.search(rf"\b{re.escape(needle)}\b", text, re.I)
        if not match:
            continue
        if (
            best_at is None
            or match.start() < best_at
            or (match.start() == best_at and len(needle) > best_len)
        ):
            best_at = match.start()
            best_len = len(needle)
            best = label
    return best


def _sentences(text: str) -> list[str]:
    parts = [part.strip() for part in _SENTENCE.findall(text) if part.strip()]
    return parts or ([text.strip()] if text.strip() else [])


def _clauses(sentence: str) -> list[str]:
    parts = [part.strip(" ,") for part in _AND.split(sentence) if part.strip(" ,")]
    return parts or [sentence.strip()]


def _kind(clause: str) -> str | None:
    if _TRIED.search(clause):
        return "tried"
    if _WANT.search(clause):
        return "want"
    if _FAIL.search(clause) or _STILL.search(clause):
        return "fail"
    if clause.endswith("?") or _QUESTION.search(clause):
        return "want"
    return None


def _customer_lines(turns: list[dict]) -> list[str]:
    lines = []
    for turn in turns:
        if turn.get("role") != "user":
            continue
        text = str(turn.get("text") or "").strip()
        if text:
            lines.append(text)
    return lines


def _desk_steps(turns: list[dict]) -> str | None:
    steps: list[str] = []
    for turn in turns:
        if turn.get("role") != "support":
            continue
        text = str(turn.get("text") or "")
        if "confidence floor" in text.lower():
            continue
        for line in text.splitlines():
            match = _STEP.match(line)
            if match and match.group(1).strip():
                steps.append(match.group(1).strip().rstrip("."))
    if not steps:
        return None
    return "Desk already suggested: " + "; ".join(steps[:4])


def _join(items: list[str]) -> str:
    seen: list[str] = []
    folded: set[str] = set()
    for item in items:
        clean = re.sub(r"\s+", " ", item).strip(" .")
        key = clean.lower()
        if not clean or key in folded:
            continue
        folded.add(key)
        seen.append(clean)
    return "; ".join(seen)


def _finish(text: str) -> str:
    if not text:
        return NOT_STATED
    text = text[0].upper() + text[1:]
    if text[-1] not in ".!?":
        text += "."
    return text


def extract_summary(turns: list[dict] | None) -> dict:
    """Product, failure, what was tried, and what the customer wants."""
    rows = list(turns or [])
    customers = _customer_lines(rows)
    blob = " ".join(customers)
    product = _product(blob) or _product(
        " ".join(str(turn.get("text") or "") for turn in rows if turn.get("role") == "support")
    )
    buckets: dict[str, list[str]] = {"fail": [], "tried": [], "want": []}
    last: str | None = None
    rejected = False
    for text in customers:
        if _STILL.search(text) or re.search(r"\bi did that\b|\bi followed\b", text, re.I):
            rejected = True
        for sentence in _sentences(text):
            for clause in _clauses(sentence):
                kind = _kind(clause)
                if kind is None:
                    if last and buckets[last]:
                        buckets[last][-1] = f"{buckets[last][-1].rstrip(' .')}; {clause.strip(' .')}"
                    continue
                buckets[kind].append(clause)
                last = kind
    if rejected:
        steps = _desk_steps(rows)
        if steps:
            buckets["tried"].append(steps)

    explicit = [item for item in buckets["want"] if _WANT.search(item)]
    failed = _finish(_join(buckets["fail"])) if buckets["fail"] else NOT_STATED
    tried = _finish(_join(buckets["tried"])) if buckets["tried"] else NOT_STATED
    wants = _finish(_join(explicit or buckets["want"])) if (explicit or buckets["want"]) else NOT_STATED
    product_label = product or NOT_STATED
    text = "\n".join(
        [
            f"Product: {product_label}",
            f"What failed: {failed}",
            f"Already tried: {tried}",
            f"Customer wants: {wants}",
        ]
    )
    return {
        "product": product_label,
        "failed": failed,
        "tried": tried,
        "wants": wants,
        "text": text,
    }
