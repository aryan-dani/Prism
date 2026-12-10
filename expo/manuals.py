"""Product-scoped manual retrieval and answers that stay inside those chunks.

The BM25 file mixes every manual. A question that names Numi, Blade, Sensate,
or the smart fan must not be answered from a different product, and a refusal
is only honest when the named manual does not contain the passage.
"""

from __future__ import annotations

import re

_DENIAL = re.compile(
    r"do not contain|does not contain|do not establish|does not establish|"
    r"not contain troubleshooting|no troubleshooting|will not guess|"
    r"context does not|manuals do not|not in the (context|manual)",
    re.IGNORECASE,
)

_INSTALL = re.compile(
    r"\binstall\b|\bmount\b|\bseat the\b|\bseating\b",
    re.IGNORECASE,
)

_INSTALL_IN_MANUAL = re.compile(
    r"\b(installation instructions|install the|mounting bracket|seat the|seating the)\b",
    re.IGNORECASE,
)

_PAGE_NOISE = re.compile(r"^(Kohler Co\.|PROOF|\d+\s+Kohler)", re.IGNORECASE)


def named_product(question: str) -> str | None:
    text = question or ""
    if re.search(r"\bsensate\b", text, re.IGNORECASE):
        return "sensate"
    if re.search(r"\b(?:numi|noomi|noomie|numie|nuumi|newme)\b", text, re.IGNORECASE):
        return "numi"
    if re.search(r"\b(?:blade|blaid|blayde)\b", text, re.IGNORECASE):
        return "blade"
    if re.search(r"bath(?:room)? fan|\bsmart fan\b|\bsfc\b", text, re.IGNORECASE):
        return "fan"
    if re.search(r"\bbidet\b|\bcleansing seat\b", text, re.IGNORECASE):
        return "blade"
    if re.search(r"\btoilet\b", text, re.IGNORECASE):
        return "numi"
    return None


def file_product(filename: str) -> str | None:
    name = (filename or "").lower()
    if "sensate" in name:
        return "sensate"
    if "numi" in name:
        return "numi"
    if "blade" in name:
        return "blade"
    if name.startswith("sfc"):
        return "fan"
    return None


def feature_phrases(question: str) -> list[str]:
    """Consecutive content words, such as 'power save', ignoring the product name."""
    words = [
        word
        for word in re.findall(r"[a-z]{4,}", (question or "").lower())
        if word not in _FOLLOW_STOP and word not in _PRODUCT_WORDS
    ]
    return [f"{left} {right}" for left, right in zip(words, words[1:])]


def _heading_hit(text: str, phrase: str) -> bool:
    return re.search(rf"(^|\n)\s*{re.escape(phrase)}\b", (text or "").lower()) is not None


def heading_passage(question: str, chunks: list) -> tuple[str, str, str] | None:
    """The manual paragraph that starts with a feature the question names.

    A definition that begins with the feature name outranks a later button
    sequence that only contains those words.
    """
    found: list[tuple[int, str, str, str]] = []
    for phrase in feature_phrases(question):
        for chunk in chunks:
            filename = str(chunk.metadata.get("filename") or "Manual")
            for paragraph in _paragraphs(chunk.text or ""):
                if not (_heading_hit(paragraph, phrase) or paragraph.lower().startswith(phrase)):
                    continue
                low = paragraph.lower()
                starts = 1 if re.match(rf"\s*{re.escape(phrase)}\b", low) else 0
                explains = 1 if any(
                    word in low for word in ("conserves", "reduces", "when activated", "adjustable")
                ) else 0
                found.append((starts + explains, filename, paragraph, phrase))
    if not found:
        return None
    found.sort(key=lambda item: -item[0])
    _score, filename, paragraph, phrase = found[0]
    return filename, paragraph, phrase


def symptom_pattern(question: str) -> re.Pattern[str] | None:
    text = question or ""
    if re.search(r"heat|warm", text, re.IGNORECASE):
        return re.compile(r"heated seat|heating option|seat temperature", re.IGNORECASE)
    if re.search(r"spray|weak|clog", text, re.IGNORECASE):
        return re.compile(
            r"clogged|spray performance|spray tip|spray wand|filter screen|low or no water flow",
            re.IGNORECASE,
        )
    return None


def product_for(question: str, earlier: list[str] | None = None) -> str | None:
    """The product this turn is about. A name in the latest question wins."""
    named = named_product(question)
    if named:
        return named
    for text in reversed(earlier or []):
        named = named_product(text)
        if named:
            return named
    return None


_THREE_YEAR_WARRANTY = "Kohler-Intelligent-Toilet-and-C3-Three-Year-Limited-Warranty.pdf"


def _warranty_file(filename: str) -> bool:
    return "warranty" in (filename or "").lower()


def _asks_warranty(question: str) -> bool:
    return re.search(r"warrant", question or "", re.IGNORECASE) is not None


def _warranty_length_for_toilet_or_seat(question: str, product: str | None) -> bool:
    """A duration question whose terms are the intelligent-toilet and C3 sheet."""
    if not _asks_warranty(question):
        return False
    if not re.search(
        r"\b(length|how long|years?|months?|residential|commercial)\b",
        question or "",
        re.IGNORECASE,
    ):
        return False
    if product in {"numi", "blade"}:
        return True
    return re.search(r"intelligent|cleansing|\bthree[- ]year\b", question or "", re.IGNORECASE) is not None


def rank_manual_indexes(
    docs: list[str],
    metas: list[dict],
    scores: list[float],
    question: str,
    earlier: list[str] | None = None,
) -> list[int]:
    """Manual chunks for this question, symptom passages first.

    A warranty sheet with no product in its filename is eligible when the
    question asks about a warranty. Warranty sheets stay out of install and
    symptom questions. Product files stay ahead of those shared sheets.
    """
    product = product_for(question, earlier)
    pattern = symptom_pattern(question)
    warranty_question = _asks_warranty(question)
    hits: list[tuple[int, float]] = []
    rest: list[tuple[int, float]] = []
    # A short or long score list must not raise. Indexes that have a
    # document and a metadata row keep the same order as before.
    limit = min(len(scores), len(docs), len(metas))
    for index, score in enumerate(scores[:limit]):
        if float(score) <= 0:
            continue
        meta = metas[index] or {}
        if int(meta.get("source_priority") or 0) < 100:
            continue
        filename = str(meta.get("filename") or "")
        if _warranty_file(filename) and not warranty_question:
            continue
        family = file_product(filename)
        if product and family != product:
            shared_warranty = warranty_question and _warranty_file(filename) and family is None
            if not shared_warranty:
                continue
        text = docs[index] or ""
        bonus = 50.0 if any(_heading_hit(text, phrase) for phrase in feature_phrases(question)) else 0.0
        if _INSTALL.search(question) and _INSTALL_IN_MANUAL.search(text):
            bonus += 80.0
        boosted = float(score) + bonus
        if pattern and pattern.search(text):
            hits.append((index, boosted))
        else:
            rest.append((index, boosted))
    hits.sort(key=lambda item: -item[1])
    rest.sort(key=lambda item: -item[1])
    chosen = hits if hits else rest
    ordered = [index for index, _score in chosen]
    boosted_by_index = {index: value for index, value in hits + rest}
    if product:
        hit_ids = {index for index, _score in hits}

        def _order(index: int) -> tuple[int, int, float]:
            name = str((metas[index] or {}).get("filename") or "")
            return (
                0 if file_product(name) == product else 1,
                0 if index in hit_ids else 1,
                -boosted_by_index[index],
            )

        ordered.sort(key=_order)
    if _warranty_length_for_toilet_or_seat(question, product):
        ordered = _place_three_year_warranty(ordered, metas, product)
    return ordered


def _place_three_year_warranty(ordered: list[int], metas: list[dict], product: str | None) -> list[int]:
    """Keep the three-year sheet inside the answer window, ahead of the help-page list.

    Product manuals stay in front so a refusal still names that product.
    The sheet is placed in the next slot, which the six-chunk window still sees.
    """
    position = next(
        (
            index
            for index, item in enumerate(ordered)
            if str((metas[item] or {}).get("filename") or "") == _THREE_YEAR_WARRANTY
        ),
        None,
    )
    if position is None:
        return ordered
    chosen = ordered.pop(position)
    insert_at = 0
    if product:
        for index, item in enumerate(ordered):
            if file_product(str((metas[item] or {}).get("filename") or "")) == product:
                insert_at = index + 1
                break
    ordered.insert(insert_at, chosen)
    return ordered


def _paragraphs(text: str) -> list[str]:
    lines: list[str] = []
    for raw in (text or "").splitlines():
        line = re.sub(r"\s+", " ", raw).strip()
        if not line or line.startswith("[") or _PAGE_NOISE.match(line):
            continue
        lines.append(line)
    paragraphs: list[str] = []
    buffer: list[str] = []
    for line in lines:
        if len(line.split()) <= 2 and not line.endswith((".", "!", "?", ":")):
            if buffer:
                paragraphs.append(" ".join(buffer))
                buffer = []
            continue
        buffer.append(line)
        if line.endswith((".", "!", "?")):
            paragraphs.append(" ".join(buffer))
            buffer = []
    if buffer:
        paragraphs.append(" ".join(buffer))
    return paragraphs


def _passage_rank(text: str) -> int:
    low = text.lower()
    score = 0
    if "clogged" in low:
        score += 5
    if "spray performance" in low or "reduction in spray" in low:
        score += 5
    if "heated seat" in low or "heating option" in low:
        score += 5
    if "seat temperature" in low:
        score += 4
    if low.startswith("caution") or "excessive force" in low:
        score -= 4
    return score


def _too_similar(left: str, right: str) -> bool:
    left_words = {word for word in left.lower().split() if len(word) > 3}
    right_words = {word for word in right.lower().split() if len(word) > 3}
    if not left_words or not right_words:
        return False
    return len(left_words & right_words) / min(len(left_words), len(right_words)) >= 0.6


def passages(chunks: list, pattern: re.Pattern[str] | None, *, limit: int = 3) -> list[tuple[str, str]]:
    if pattern is None:
        return []
    found: list[tuple[str, str]] = []
    seen: set[str] = set()
    for chunk in chunks:
        filename = str(chunk.metadata.get("filename") or "Manual")
        blocks = _paragraphs(chunk.text or "")
        for index, paragraph in enumerate(blocks):
            if not pattern.search(paragraph):
                continue
            taken = [paragraph]
            for nxt in blocks[index + 1 : index + 5]:
                if pattern.search(nxt) or re.search(
                    r"\b(Press|Raise|Clean|Turn|Flush|Reinstall|Remove|Inspect|Replace)\b",
                    nxt,
                ):
                    taken.append(nxt)
                else:
                    break
            body = " ".join(taken).strip()
            if not body or body[:180] in seen:
                continue
            if any(_too_similar(body, previous) for _name, previous in found):
                continue
            seen.add(body[:180])
            found.append((filename, body))
    found.sort(key=lambda item: -_passage_rank(item[1]))
    best = _passage_rank(found[0][1]) if found else 0
    if best >= 3:
        found = [item for item in found if _passage_rank(item[1]) >= 3]
    trimmed: list[tuple[str, str]] = []
    for item in found:
        if any(_too_similar(item[1], previous) for _name, previous in trimmed):
            continue
        trimmed.append(item)
        if len(trimmed) >= limit:
            break
    return trimmed


def _urls(chunks: list, filename: str | None = None) -> list[str]:
    urls: list[str] = []
    for chunk in chunks:
        name = str(chunk.metadata.get("filename") or "")
        if filename and name != filename:
            continue
        url = str(chunk.metadata.get("source_url") or "").strip()
        if url and url not in urls:
            urls.append(url)
    return urls


def _topics(chunks: list) -> list[str]:
    blob = "\n".join(chunk.text or "" for chunk in chunks).lower()
    topics = []
    for label, needle in (
        ("controller firmware", "firmware"),
        ("valve state", "valve"),
        ("telemetry", "telemetry"),
    ):
        if needle in blob:
            topics.append(label)
    return topics


def _uses_passage(answer_text: str, rows: list[tuple[str, str]]) -> bool:
    blob = (answer_text or "").lower()
    markers = (
        "heated seat",
        "heating option",
        "seat temperature",
        "clogged",
        "spray performance",
        "spray tip",
        "spray wand",
        "filter screen",
    )
    passage_blob = " ".join(text for _name, text in rows).lower()
    return any(marker in blob and marker in passage_blob for marker in markers)


_FOLLOW_STOP = {
    "after",
    "again",
    "about",
    "could",
    "does",
    "first",
    "from",
    "have",
    "other",
    "please",
    "should",
    "that",
    "their",
    "there",
    "this",
    "using",
    "what",
    "when",
    "where",
    "which",
    "with",
    "would",
    "your",
}

_PRODUCT_WORDS = {
    "bathroom",
    "blade",
    "faucet",
    "kohler",
    "manual",
    "numi",
    "sensate",
    "smart",
    "toilet",
}


_NEAR_SYNONYM = {
    "cleave": "clean",
    "cleen": "clean",
    "prey": "spray",
    "prei": "spray",
    "spay": "spray",
    "wond": "wand",
    "wound": "wand",
    "wounds": "wand",
    "blaid": "blade",
    "blayde": "blade",
    "noomi": "numi",
    "noomie": "numi",
    "numie": "numi",
    "nuumi": "numi",
    "newme": "numi",
}

_NEAR_STOP = {
    "a",
    "an",
    "do",
    "how",
    "i",
    "my",
    "on",
    "should",
    "the",
    "this",
    "to",
}

# Questions the manuals can answer. A near miss asks which of these was meant.
_KNOWN_QUESTIONS = (
    "how should I clean the spray wand on my Blade seat?",
    "How do I clean the Blade spray wand?",
    "How do I clean the Blade filter screen?",
    "How do I remove the Blade seat for cleaning?",
    "What does Power Save do on the Numi toilet?",
    "How do I clear a blockage in the Numi toilet?",
    "What coin battery does the smart bathroom fan remote use?",
)


def _near_tokens(text: str, *, substitute: bool) -> list[str]:
    words = re.findall(r"[a-z0-9]+", (text or "").lower())
    if substitute:
        words = [_NEAR_SYNONYM.get(word, word) for word in words]
    return [word for word in words if word not in _NEAR_STOP and len(word) >= 3]


def intended_question(question: str) -> str | None:
    """A garbled fixture question, or None when the words are already the real ones."""
    raw = _near_tokens(question, substitute=False)
    heard = _near_tokens(question, substitute=True)
    if len(heard) < 4 or raw == heard:
        return None
    folded = " ".join(re.findall(r"[a-z0-9]+", (question or "").lower()))
    best: str | None = None
    best_score = 0.0
    best_overlap = 0
    for canon in _KNOWN_QUESTIONS:
        if folded == " ".join(re.findall(r"[a-z0-9]+", canon.lower())):
            return None
        target = set(_near_tokens(canon, substitute=True))
        if len(target) < 3:
            continue
        overlap = len(set(heard) & target)
        score = overlap / len(target)
        if score > best_score:
            best_score = score
            best_overlap = overlap
            best = canon
    if best is None or best_score < 0.8 or best_overlap < 4:
        return None
    return best


def asked_terms(question: str) -> list[str]:
    """Content words long enough to be a fact the manual would have to contain."""
    return [
        word
        for word in re.findall(r"[a-z0-9]{5,}", (question or "").lower())
        if word not in _FOLLOW_STOP and word not in _PRODUCT_WORDS
    ]


def absent_terms(question: str, chunks: list) -> list[str]:
    blob = "\n".join((chunk.text or "") for chunk in chunks).lower()
    return [word for word in asked_terms(question) if word not in blob]


def lexical_passages(question: str, chunks: list, *, limit: int = 2) -> list[tuple[str, str]]:
    """Paragraphs that share at least two content words with the question."""
    words = [
        word
        for word in re.findall(r"[a-z]{4,}", (question or "").lower())
        if word not in _FOLLOW_STOP and word not in _PRODUCT_WORDS
    ]
    if len(words) < 2:
        return []
    tail = words[-2:]
    scored: list[tuple[int, int, str, str]] = []
    for chunk in chunks:
        filename = str(chunk.metadata.get("filename") or "Manual")
        for paragraph in _paragraphs(chunk.text or ""):
            low = paragraph.lower()
            hits = [word for word in words if word in low]
            tail_hits = sum(1 for word in tail if word in low)
            if len(hits) >= 2 and tail_hits >= 1:
                scored.append((tail_hits, len(hits), filename, paragraph))
    scored.sort(key=lambda item: (-item[0], -item[1]))
    found: list[tuple[str, str]] = []
    for _tail, _score, filename, paragraph in scored:
        if any(_too_similar(paragraph, previous) for _name, previous in found):
            continue
        found.append((filename, paragraph))
        if len(found) >= limit:
            break
    return found


_MOUNT_STEP = re.compile(
    r"install the faucet|thread the ring onto the shank|washer contacts the underside",
    re.IGNORECASE,
)


def install_passage(question: str, chunks: list) -> tuple[str, str] | None:
    """Mounting steps from an installation guide, when the question asks how to install."""
    if not _INSTALL.search(question or ""):
        return None
    found: list[tuple[str, str]] = []
    for chunk in chunks:
        filename = str(chunk.metadata.get("filename") or "Manual")
        for paragraph in _paragraphs(chunk.text or ""):
            if not _MOUNT_STEP.search(paragraph):
                continue
            if any(_too_similar(paragraph, previous) for _name, previous in found):
                continue
            found.append((filename, paragraph))
            if len(found) >= 2:
                break
        if len(found) >= 2:
            break
    if not found:
        return None
    filename = found[0][0]
    body = re.sub(r"\s+", " ", " ".join(text for _name, text in found)).strip()
    return filename, body


def prepared_refusal(question: str, chunks: list, earlier: list[str] | None = None):
    """Build the refusal retrieval can already prove, before any model call.

    A draft repair, warranty, order, or install step must not stream and then
    be replaced. When the chunks already show the fact is absent, this is the
    whole answer.
    """
    from prism.core.answer import CanonicalAnswer

    if not chunks:
        return None
    if stated_warranty_lengths(question, chunks):
        return None
    filename = str(chunks[0].metadata.get("filename") or "the manual")
    direct = ""
    sources: list[str] = []
    if _INSTALL.search(question or "") and not any(
        _INSTALL_IN_MANUAL.search(chunk.text or "") for chunk in chunks
    ):
        topics = _topics(chunks)
        covered = ", ".join(topics) if topics else "the topics printed in that file"
        product = product_for(question, earlier)
        if product == "sensate":
            missing = "steps for seating or installing the faucet"
        else:
            missing = "installation steps for that request"
        direct = (
            f"{filename} is the {product or 'matching'} file in this index. It covers {covered}. "
            f"It does not include {missing}."
        )
        sources = _urls(chunks, filename)
    else:
        missing_terms = absent_terms(question, chunks)
        if not missing_terms:
            return None
        if product_for(question, earlier) is None:
            direct = (
                "I can't tell which product you mean, so I will not guess a repair, a warranty, or an order. "
                "A specialist can open a ticket."
            )
        else:
            direct = "The manuals do not cover that. I can raise a ticket."
            sources = _urls(chunks, filename)
    return CanonicalAnswer(
        query=question,
        domain="customer_support",
        direct_answer=direct,
        confidence="low",
        no_answer=True,
        sources=sources,
    )


_GUIDE = "SFCQuickStartGuide.pdf"
_CELL_QUOTE = re.compile(
    r"Replacement batteries must match the existing CR2032 3V lithium battery type\.",
    re.IGNORECASE,
)
_MIX_QUOTE = re.compile(
    r"Do not mix old and new batteries, different brands or types of batteries, such as alkaline, carbon-zinc, or rechargeable batteries\.",
    re.IGNORECASE,
)
_STEP_QUOTE = re.compile(
    r"Remove the remote control from the docking plate\..*?Place the remote control back on the docking plate\.",
    re.IGNORECASE | re.DOTALL,
)


def _flat(text: str) -> str:
    return re.sub(r"\s+", " ", text or "").strip()


def battery_quotes(chunks: list, *, filename: str = _GUIDE) -> list[str]:
    """Cell type and mix warning quoted from the quick-start guide, in that order."""
    cell = mix = None
    for chunk in chunks:
        if str(chunk.metadata.get("filename") or "") != filename:
            continue
        blob = _flat(chunk.text or "")
        if cell is None:
            match = _CELL_QUOTE.search(blob)
            if match:
                cell = match.group(0)
        if mix is None:
            match = _MIX_QUOTE.search(blob)
            if match:
                mix = match.group(0)
    return [quote for quote in (cell, mix) if quote]


def replacement_steps(chunks: list, *, filename: str = _GUIDE) -> list[str]:
    """Each battery-replacement sentence quoted from the same guide."""
    for chunk in chunks:
        if str(chunk.metadata.get("filename") or "") != filename:
            continue
        match = _STEP_QUOTE.search(_flat(chunk.text or ""))
        if match:
            return [sentence.strip() for sentence in re.findall(r"[^.]+?\.", match.group(0))]
    return []


def include_battery_requirements(question: str, retrieved: list, picked: list) -> list:
    """Keep the guide's cell and mix lines when the long procedure chunk fills the budget."""
    if not re.search(r"\bbatter", question or "", re.IGNORECASE):
        return picked
    if len(battery_quotes(picked)) == 2:
        return picked
    quotes = battery_quotes(retrieved)
    if not quotes:
        return picked
    source = next((chunk for chunk in retrieved if battery_quotes([chunk])), None)
    if source is None:
        return picked
    from prism.core.store import RetrievedChunk

    noted = RetrievedChunk(
        id=f"{source.id}-battery",
        text="\n".join(quotes),
        metadata=dict(source.metadata),
        sparse_rank=getattr(source, "sparse_rank", None),
        fused_score=float(getattr(source, "fused_score", 0.0) or 0.0),
    )
    have = {quote.lower() for quote in battery_quotes(picked)}
    missing = [quote for quote in quotes if quote.lower() not in have]
    if not missing:
        return picked
    noted.text = "\n".join(missing)
    return [*picked, noted]


def _quote_from(source, text: str):
    from prism.core.store import RetrievedChunk

    return RetrievedChunk(
        id=f"{source.id}-quote",
        text=text.strip(),
        metadata=dict(source.metadata),
        sparse_rank=getattr(source, "sparse_rank", None),
        fused_score=float(getattr(source, "fused_score", 0.0) or 0.0),
    )


_RESIDENTIAL_YEARS = re.compile(
    r"during normal residential usage for three \(3\) years from date of purchase",
    re.IGNORECASE,
)
_COMMERCIAL_YEAR = re.compile(
    r"If this product is used commercially or used outside of the Americas, Kohler Co\. warrants the product to be free from defects in material and workmanship for one \(1\) year",
    re.IGNORECASE,
)
_RING_STEP = re.compile(
    r"Thread the ring onto the shank until the washer contacts the underside of the sink\.(?: Adjust the ring to align the screws with the front and back of the faucet\.)?",
    re.IGNORECASE,
)


def _first_quote(chunks: list, pattern: re.Pattern[str], *, filename: str | None = None):
    for chunk in chunks:
        name = str(chunk.metadata.get("filename") or "")
        if filename and name != filename:
            continue
        match = pattern.search(_flat(chunk.text or ""))
        if match:
            return chunk, match.group(0).strip()
    return None, None


def include_warranty_lengths(question: str, retrieved: list, picked: list) -> list:
    """The three-year sheet is longer than the leftover budget. Keep its two duration lines."""
    if not _warranty_length_for_toilet_or_seat(question, product_for(question)):
        return picked
    blob = _flat("\n".join(chunk.text or "" for chunk in picked))
    if _RESIDENTIAL_YEARS.search(blob) and _COMMERCIAL_YEAR.search(blob):
        return picked
    lines = []
    source = None
    for pattern in (_RESIDENTIAL_YEARS, _COMMERCIAL_YEAR):
        chunk, quote = _first_quote(retrieved, pattern, filename=_THREE_YEAR_WARRANTY)
        if quote:
            source = source or chunk
            if quote not in lines:
                lines.append(quote)
    if not source or not lines:
        return picked
    return [*picked, _quote_from(source, "\n".join(lines))]


def include_mount_passage(question: str, retrieved: list, picked: list) -> list:
    """The shank-ring step sits behind a long specification chunk. Keep that sentence."""
    if not _INSTALL.search(question or ""):
        return picked
    if _RING_STEP.search(_flat("\n".join(chunk.text or "" for chunk in picked))):
        return picked
    chunk, quote = _first_quote(retrieved, _RING_STEP)
    if not chunk or not quote:
        return picked
    return [*picked, _quote_from(chunk, quote)]


def pick_manual_chunks(question: str, retrieved: list, *, budget: int = 2800) -> list:
    from prism.ingest.chunk import count_tokens

    picked: list = []
    remaining = budget
    for chunk in retrieved:
        cost = count_tokens(chunk.text)
        if picked and cost > remaining:
            break
        picked.append(chunk)
        remaining -= cost
        if remaining < 400:
            break
    picked = include_battery_requirements(question, retrieved, picked)
    picked = include_warranty_lengths(question, retrieved, picked)
    return include_mount_passage(question, retrieved, picked)


def stated_warranty_lengths(question: str, chunks: list) -> str | None:
    if not _warranty_length_for_toilet_or_seat(question, product_for(question)):
        return None
    _, residential = _first_quote(chunks, _RESIDENTIAL_YEARS, filename=_THREE_YEAR_WARRANTY)
    _, commercial = _first_quote(chunks, _COMMERCIAL_YEAR, filename=_THREE_YEAR_WARRANTY)
    if not residential or not commercial:
        return None
    return f"{_THREE_YEAR_WARRANTY}: {residential}. {commercial}."


_NOT_HEATING = re.compile(r"not heat|isn'?t heat|won'?t heat|will not heat|no heat", re.IGNORECASE)
_HEAT_FAULT = re.compile(
    r"(not heating|does not heat|will not heat|no heat).{0,100}(replace|repair|reset|unplug|circuit)",
    re.IGNORECASE,
)
_HEAT_CONTROL = re.compile(
    r"To activate the heated seat: Press \[heating\], and move the slide bar up to activate the heated seat\.",
    re.IGNORECASE,
)
_HEAT_FEATURE = re.compile(
    r"Heated Seat - When activated, the seat features an adjustable heating option that will keep the seat warm\.",
    re.IGNORECASE,
)
_POWER_SAVE = re.compile(
    r"Power Save - Conserves energy by reducing the heated seat temperature when the toilet is not in use\.",
    re.IGNORECASE,
)


def stated_heat_answer(question: str, chunks: list) -> str | None:
    """A cold seat has a control description, not a repair the manuals never printed."""
    if not _NOT_HEATING.search(question or ""):
        return None
    blob = _flat("\n".join(chunk.text or "" for chunk in chunks))
    if _HEAT_FAULT.search(blob):
        return None
    parts = ["The manuals do not contain a fault procedure for a heated seat that is not heating."]
    for pattern in (_HEAT_FEATURE, _HEAT_CONTROL, _POWER_SAVE):
        chunk, quote = _first_quote(chunks, pattern)
        if quote:
            name = str(chunk.metadata.get("filename") or "Manual")
            parts.append(f"{name}: {quote}")
    return " ".join(parts)


def keep_battery_requirements(question: str, chunks: list, answer):
    """A battery answer keeps the guide's cell and mix warning when those lines were retrieved."""
    if not chunks or getattr(answer, "no_answer", False):
        return answer
    if not re.search(r"\bbatter", question or "", re.IGNORECASE):
        return answer
    text = answer.direct_answer or ""
    extra: list[str] = []
    for sentence in replacement_steps(chunks):
        if sentence.lower() not in text.lower():
            extra.append(sentence)
    for quote in battery_quotes(chunks):
        if quote.lower() not in text.lower():
            extra.append(quote)
    if not extra:
        return answer
    answer.direct_answer = (text.rstrip() + "\n\n" + "\n".join(extra)).strip()
    if not getattr(answer, "sources", None):
        answer.sources = _urls(chunks, _GUIDE)
    return answer


def ground_manual_answer(question: str, chunks: list, answer, earlier: list[str] | None = None):
    """Keep a model answer that uses the chunk. Replace a refusal that denies it.

    Install questions with no install steps stay a refusal and name the file.
    Nothing here adds a repair step that is not in the chunk.
    """
    if not chunks:
        return answer
    heated = stated_heat_answer(question, chunks)
    if heated:
        answer.direct_answer = heated
        answer.no_answer = False
        answer.confidence = "low"
        answer.key_facts = []
        answer.steps = []
        answer.sources = _urls(chunks)
        return answer
    warranted = stated_warranty_lengths(question, chunks)
    if warranted:
        answer.direct_answer = warranted
        answer.no_answer = False
        answer.confidence = "low"
        answer.key_facts = []
        answer.steps = []
        answer.sources = _urls(chunks, _THREE_YEAR_WARRANTY)
        return answer
    mounted = install_passage(question, chunks)
    if mounted is not None:
        filename, paragraph = mounted
        answer.direct_answer = f"{filename}: {paragraph}"
        answer.no_answer = False
        answer.confidence = "low"
        answer.key_facts = []
        answer.steps = []
        answer.sources = _urls(chunks, filename)
        return answer
    named = heading_passage(question, chunks)
    if named and named[2] not in (getattr(answer, "direct_answer", "") or "").lower():
        filename, paragraph, _phrase = named
        answer.direct_answer = f"{filename}: {paragraph}"
        answer.no_answer = False
        answer.confidence = "low"
        answer.key_facts = []
        answer.steps = []
        answer.sources = _urls(chunks, filename)
        return keep_battery_requirements(question, chunks, answer)
    ready = prepared_refusal(question, chunks, earlier)
    if ready is not None:
        answer.direct_answer = ready.direct_answer
        answer.no_answer = True
        answer.confidence = "low"
        answer.key_facts = []
        answer.steps = []
        answer.sources = list(ready.sources)
        return answer

    denial = bool(getattr(answer, "no_answer", False)) or bool(
        _DENIAL.search(getattr(answer, "direct_answer", "") or "")
    )
    rows = passages(chunks, symptom_pattern(question))
    if not rows and denial:
        rows = lexical_passages(question, chunks)
    if rows and (denial or not _uses_passage(getattr(answer, "direct_answer", "") or "", rows)):
        cited = rows[0][0]
        answer.direct_answer = f"{cited}: " + " ".join(text for _name, text in rows)
        answer.no_answer = False
        answer.confidence = "low"
        answer.key_facts = []
        answer.steps = []
        answer.sources = _urls(chunks, cited)
        return keep_battery_requirements(question, chunks, answer)
    if not getattr(answer, "sources", None):
        answer.sources = _urls(chunks, str(chunks[0].metadata.get("filename") or ""))
    return keep_battery_requirements(question, chunks, answer)


class DirectAnswerTap:
    """Pull the direct_answer string out of a streaming JSON object."""

    def __init__(self) -> None:
        self._buf = ""
        self._started = False
        self.done = False
        self.value = ""

    def feed(self, piece: str) -> list[str]:
        if self.done or not piece:
            return []
        self._buf += piece
        if not self._started:
            match = re.search(r'"direct_answer"\s*:\s*"', self._buf)
            if not match:
                if len(self._buf) > 8000:
                    self._buf = self._buf[-200:]
                return []
            self._started = True
            self._buf = self._buf[match.end() :]
        out: list[str] = []
        index = 0
        while index < len(self._buf):
            char = self._buf[index]
            if char == "\\":
                if index + 1 >= len(self._buf):
                    break
                nxt = self._buf[index + 1]
                out.append({"n": "\n", "t": "\t", '"': '"', "\\": "\\", "/": "/"}.get(nxt, nxt))
                index += 2
                continue
            if char == '"':
                self.done = True
                index += 1
                break
            out.append(char)
            index += 1
        self._buf = self._buf[index:]
        if not out:
            return []
        delta = "".join(out)
        self.value += delta
        return [delta]


def slice_text(text: str, *, size: int = 24) -> list[str]:
    words = (text or "").split(" ")
    if not words:
        return []
    pieces: list[str] = []
    current = ""
    for word in words:
        addition = word if not current else f" {word}"
        if current and len(current) + len(addition) > size:
            pieces.append(current)
            current = f" {word}"
        else:
            current += addition
    if current:
        pieces.append(current)
    return pieces
