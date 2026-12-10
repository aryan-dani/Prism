"""Expo desk: cases, frequent-question cache, and the confidence floor.

The floor lives only in expo/desk_config.json. Answers below it are replaced
with a ticket offer, so the model's guessed facts never reach the desk.

New exchanges are written under expo/index/live. The manual BM25 file
expo/index/bm25.pkl is left untouched because the training worker reads it.
Nothing here writes expo/runs or expo/bench.
"""

from __future__ import annotations

import copy
import json
import pickle
import re
import threading
import uuid
from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path

EXPO_ROOT = Path(__file__).resolve().parent
CONFIG_PATH = EXPO_ROOT / "desk_config.json"
INDEX_ROOT = EXPO_ROOT / "index"
DESK_ROOT = INDEX_ROOT / "desk"
LIVE_ROOT = INDEX_ROOT / "live"
CONVERSATIONS_PATH = DESK_ROOT / "conversations.json"
CACHE_PATH = DESK_ROOT / "question_cache.json"
TICKETS_PATH = DESK_ROOT / "tickets.jsonl"
OUTBOX_PATH = DESK_ROOT / "outbox.jsonl"
LIVE_CHUNKS = LIVE_ROOT / "chunks.jsonl"
LIVE_BM25 = LIVE_ROOT / "bm25.pkl"
MANUAL_BM25 = INDEX_ROOT / "bm25.pkl"

_WORD = re.compile(r"[a-z0-9]+")
LOCK = threading.RLock()
IN_FLIGHT: set[str] = set()
# Bump when a cached reply would hide a retrieval or grounding fix.
ANSWER_REVISION = 12


class DeskError(Exception):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _new_id() -> str:
    return uuid.uuid4().hex[:12]


def hear_fixture_words(text: str) -> str:
    """Store the fixture word the recognizer missed.

    “noomi” is Numi, “blaid” is Blade, and “wound” is the spray wand.
    """
    replacements = (
        (r"\bnoomies\b", "Numis"),
        (r"\bnoomie\b", "Numi"),
        (r"\bnoomi\b", "Numi"),
        (r"\bnumie\b", "Numi"),
        (r"\bnuumi\b", "Numi"),
        (r"\bnewme\b", "Numi"),
        (r"\bblaydes\b", "Blades"),
        (r"\bblayde\b", "Blade"),
        (r"\bblaid\b", "Blade"),
        (r"\bwounds\b", "wands"),
        (r"\bwound\b", "wand"),
    )
    heard = text or ""
    for pattern, word in replacements:
        heard = re.sub(pattern, word, heard, flags=re.IGNORECASE)
    heard = re.sub(
        r"\bzx[\s-]*(\d{3,5})\b",
        lambda match: f"ZX-{match.group(1)}",
        heard,
        flags=re.IGNORECASE,
    )
    return heard


def normalize_question(question: str) -> str:
    return " ".join(_WORD.findall(hear_fixture_words(question).lower()))


def get_config() -> dict:
    try:
        data = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    except FileNotFoundError as exc:
        raise DeskError(500, "expo/desk_config.json is missing") from exc
    except json.JSONDecodeError as exc:
        raise DeskError(500, "expo/desk_config.json is not valid JSON") from exc
    threshold = str(data.get("confidence_threshold") or "")
    ranks = data.get("confidence_rank")
    if not isinstance(ranks, dict) or threshold not in ranks:
        raise DeskError(500, "confidence_threshold must be a key in confidence_rank")
    clean_ranks = {str(key): int(value) for key, value in ranks.items()}
    return {
        "confidence_threshold": threshold,
        "confidence_rank": clean_ranks,
        "source": "expo/desk_config.json",
    }


def _below_floor(confidence: str, config: dict) -> bool:
    ranks = config["confidence_rank"]
    rank = int(ranks.get(str(confidence or "none"), 0))
    floor = int(ranks.get(str(config["confidence_threshold"]), 0))
    return rank < floor


def apply_threshold(raw: dict, config: dict) -> dict:
    """Ticket only when the model's confidence is below the configured floor.

    A low answer clears a floor of none. no_answer does not by itself hide
    the reply, and a cached refusal from an older floor must not be replayed
    as if this floor had rejected it.
    """
    threshold = str(config["confidence_threshold"])
    confidence = str(raw.get("confidence") or "none")
    reply = str(raw.get("reply") or "").strip()
    if raw.get("clarification"):
        return {
            "reply": reply,
            "sources": [],
            "confidence": confidence or "medium",
            "no_answer": False,
            "offer_ticket": False,
            "used_manuals": False,
            "clarification": True,
            "canonical": raw.get("canonical"),
        }
    if _below_floor(confidence, config):
        return {
            "reply": (
                f"This sits below the {threshold} confidence floor, so I will not state a repair fact. "
                "I can raise a ticket and a specialist will follow up."
            ),
            "sources": [],
            "confidence": confidence,
            "no_answer": True,
            "offer_ticket": True,
            "used_manuals": False,
            "canonical": raw.get("canonical"),
        }
    cited = bool(raw.get("used_manuals")) and not bool(raw.get("no_answer"))
    return {
        "reply": reply,
        "sources": list(raw.get("sources") or []),
        "confidence": confidence,
        "no_answer": bool(raw.get("no_answer")),
        "offer_ticket": not cited,
        "used_manuals": bool(raw.get("used_manuals")),
        "canonical": raw.get("canonical"),
    }


def _read_json(path: Path, fallback: dict) -> dict:
    if not path.is_file():
        return copy.deepcopy(fallback)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return copy.deepcopy(fallback)
    if not isinstance(data, dict):
        return copy.deepcopy(fallback)
    return data


def _write_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


def _load_state() -> dict:
    data = _read_json(CONVERSATIONS_PATH, {"conversations": {}})
    if not isinstance(data.get("conversations"), dict):
        data["conversations"] = {}
    return data


def _store_state(data: dict) -> None:
    _write_json(CONVERSATIONS_PATH, data)


def _touch_stale(conv: dict) -> None:
    if not conv.get("pending") or conv["id"] in IN_FLIGHT:
        return
    updated = conv.get("updated_at") or ""
    try:
        stamp = datetime.fromisoformat(updated)
    except ValueError:
        stamp = None
    if stamp is None:
        return
    if stamp.tzinfo is None:
        stamp = stamp.replace(tzinfo=timezone.utc)
    age = (datetime.now(timezone.utc) - stamp).total_seconds()
    if age > 30:
        conv["pending"] = False
        conv["pending_count"] = 0


def _status(conv: dict) -> str:
    if conv.get("pending"):
        return "thinking"
    turns = conv.get("turns") or []
    if any(turn.get("ticket_id") for turn in turns):
        return "ticket"
    support = [turn for turn in turns if turn.get("role") == "support"]
    if not support:
        return "open"
    if support[-1].get("error"):
        return "open"
    if support[-1].get("offer_ticket"):
        return "offer"
    return "answered"


def _preview(conv: dict) -> str:
    turns = conv.get("turns") or []
    if not turns:
        return "Waiting for the first question"
    text = str(turns[-1].get("text") or "").replace("\n", " ").strip()
    if len(text) > 88:
        return text[:87].rstrip() + "…"
    return text or "Waiting for the first question"


def _public(conv: dict, *, include_turns: bool) -> dict:
    payload = {
        "id": conv["id"],
        "title": conv.get("title") or "New case",
        "created_at": conv.get("created_at"),
        "updated_at": conv.get("updated_at"),
        "pending": bool(conv.get("pending")),
        "revision": int(conv.get("revision") or 0),
        "status": _status(conv),
        "preview": _preview(conv),
    }
    if include_turns:
        payload["turns"] = copy.deepcopy(conv.get("turns") or [])
    return payload


def _require(state: dict, conversation_id: str) -> dict:
    conv = state["conversations"].get(conversation_id)
    if not isinstance(conv, dict):
        raise DeskError(404, "That case is not on this desk")
    _touch_stale(conv)
    return conv


def list_conversations() -> dict:
    with LOCK:
        state = _load_state()
        changed = False
        for conv in state["conversations"].values():
            before = bool(conv.get("pending"))
            _touch_stale(conv)
            changed = changed or before != bool(conv.get("pending"))
        if changed:
            _store_state(state)
        rows = [_public(conv, include_turns=False) for conv in state["conversations"].values()]
    rows.sort(key=lambda row: row.get("updated_at") or "", reverse=True)
    return {"conversations": rows}


def create_conversation() -> dict:
    now = _now()
    conv = {
        "id": _new_id(),
        "title": "New case",
        "created_at": now,
        "updated_at": now,
        "pending": False,
        "pending_count": 0,
        "revision": 1,
        "turns": [],
    }
    with LOCK:
        state = _load_state()
        state["conversations"][conv["id"]] = conv
        _store_state(state)
    return _public(conv, include_turns=True)


def delete_conversation(conversation_id: str) -> dict:
    """Remove one case. A later answer for that id must not recreate it."""
    with LOCK:
        state = _load_state()
        if conversation_id not in state["conversations"]:
            raise DeskError(404, "That case is not on this desk")
        del state["conversations"][conversation_id]
        _store_state(state)
    IN_FLIGHT.discard(conversation_id)
    return {"deleted": conversation_id}


def delete_all_conversations() -> dict:
    """Clear every case on the desk. Later asks start from a new case."""
    with LOCK:
        state = _load_state()
        count = len(state.get("conversations") or {})
        state["conversations"] = {}
        _store_state(state)
    IN_FLIGHT.clear()
    return {"deleted": "all", "count": count}


def get_conversation(conversation_id: str) -> dict:
    with LOCK:
        state = _load_state()
        conv = _require(state, conversation_id)
        _store_state(state)
        return _public(conv, include_turns=True)


def _cache_key(question: str, config: dict) -> tuple[str, str]:
    normalized = normalize_question(question)
    return f"{config['confidence_threshold']}:{normalized}", normalized


def _close_question(left: str, right: str) -> bool:
    left_tokens = set(left.split())
    right_tokens = set(right.split())
    if len(left_tokens) < 4 or len(right_tokens) < 4:
        return False
    shorter = min(len(left_tokens), len(right_tokens))
    longer = max(len(left_tokens), len(right_tokens))
    if shorter / longer < 0.8:
        return False
    return len(left_tokens & right_tokens) / shorter >= 0.9


def _load_cache() -> dict:
    data = _read_json(CACHE_PATH, {"entries": {}})
    if not isinstance(data.get("entries"), dict):
        data["entries"] = {}
    return data


def lookup_cache(question: str, config: dict) -> dict | None:
    key, normalized = _cache_key(question, config)
    if not normalized:
        return None
    with LOCK:
        cache = _load_cache()
        entries: dict = cache["entries"]
        found_key = key if key in entries else None
        if found_key is None:
            for candidate, entry in entries.items():
                if entry.get("threshold") != config["confidence_threshold"]:
                    continue
                if _close_question(normalized, str(entry.get("normalized") or "")):
                    found_key = candidate
                    break
        if found_key is None:
            return None
        entry = entries[found_key]
        if int(entry.get("revision") or 0) != ANSWER_REVISION:
            return None
        # A ticket stored while no_answer was treated as below the floor is not
        # a decision about this floor. Ignore it so the answer can be served.
        if entry.get("offer_ticket") and not _below_floor(str(entry.get("confidence") or "none"), config):
            return None
        entry["hits"] = int(entry.get("hits") or 1) + 1
        _write_json(CACHE_PATH, cache)
        return {
            "reply": entry.get("reply") or "",
            "sources": list(entry.get("sources") or []),
            "confidence": entry.get("confidence") or "none",
            "no_answer": bool(entry.get("no_answer")),
            "offer_ticket": bool(entry.get("offer_ticket")),
            "used_manuals": bool(entry.get("used_manuals")),
            "canonical": entry.get("canonical"),
            "cached": True,
            "cache_hits": entry["hits"],
        }


def store_cache(question: str, decided: dict, config: dict) -> None:
    key, normalized = _cache_key(question, config)
    if not normalized:
        return
    with LOCK:
        cache = _load_cache()
        previous = cache["entries"].get(key) or {}
        cache["entries"][key] = {
            "revision": ANSWER_REVISION,
            "normalized": normalized,
            "threshold": config["confidence_threshold"],
            "hits": int(previous.get("hits") or 1),
            "reply": decided.get("reply") or "",
            "sources": list(decided.get("sources") or []),
            "confidence": decided.get("confidence") or "none",
            "no_answer": bool(decided.get("no_answer")),
            "offer_ticket": bool(decided.get("offer_ticket")),
            "used_manuals": bool(decided.get("used_manuals")),
            "canonical": decided.get("canonical"),
            "updated_at": _now(),
        }
        _write_json(CACHE_PATH, cache)


def _manual_index_guard(path: Path) -> None:
    if path.resolve() == MANUAL_BM25.resolve():
        raise DeskError(500, "Refusing to write the manual Expo index")


def ingest_exchange(conversation_id: str, turn_id: str, question: str, decided: dict) -> None:
    """Append one desk exchange to the Expo live index and nowhere else."""
    _manual_index_guard(LIVE_BM25)
    _manual_index_guard(LIVE_CHUNKS)
    body = (
        f"[Expo conversation {conversation_id}]\n"
        f"Customer: {question.strip()}\n"
        f"Desk: {str(decided.get('reply') or '').strip()}\n"
    )
    digest = sha256(f"{conversation_id}:{turn_id}".encode("utf-8")).hexdigest()[:16]
    record = {
        "id": f"expo_live_{digest}",
        "text": body[:4000],
        "title": "Expo conversation",
        "source_url": f"expo://conversations/{conversation_id}",
        "filename": f"{conversation_id}.json",
        "domain": "customer_support",
        "source_kind": "expo_conversation",
        "source_priority": 40,
        "is_synthetic": False,
        "conversation_id": conversation_id,
        "turn_id": turn_id,
        "confidence": decided.get("confidence"),
        "no_answer": bool(decided.get("no_answer")),
    }
    with LOCK:
        LIVE_ROOT.mkdir(parents=True, exist_ok=True)
        existing: list[dict] = []
        if LIVE_CHUNKS.is_file():
            for line in LIVE_CHUNKS.read_text(encoding="utf-8").splitlines():
                if not line.strip():
                    continue
                try:
                    item = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if isinstance(item, dict) and item.get("id") != record["id"]:
                    existing.append(item)
        existing.append(record)
        tmp = LIVE_CHUNKS.with_suffix(".jsonl.tmp")
        tmp.write_text("".join(json.dumps(item, ensure_ascii=False) + "\n" for item in existing), encoding="utf-8")
        tmp.replace(LIVE_CHUNKS)
        _rebuild_live_bm25(existing)


def _ensure_prism_path() -> None:
    import sys

    root = str(EXPO_ROOT.parent)
    backend = str(EXPO_ROOT.parent / "backend")
    for entry in (root, backend):
        if entry not in sys.path:
            sys.path.insert(0, entry)


def _rebuild_live_bm25(records: list[dict]) -> None:
    _manual_index_guard(LIVE_BM25)
    _ensure_prism_path()
    from rank_bm25 import BM25Okapi

    from prism.core.store import tokenize

    tokenized = [tokenize(str(item.get("text") or "")) or ["empty"] for item in records]
    bm25 = BM25Okapi(tokenized)
    payload = {
        "ids": [item["id"] for item in records],
        "docs": [item.get("text") or "" for item in records],
        "metadatas": [{key: value for key, value in item.items() if key != "text"} for item in records],
        "bm25": bm25,
    }
    tmp = LIVE_BM25.with_suffix(".pkl.tmp")
    with tmp.open("wb") as handle:
        pickle.dump(payload, handle)
    tmp.replace(LIVE_BM25)


def live_count() -> int:
    if not LIVE_CHUNKS.is_file():
        return 0
    return sum(1 for line in LIVE_CHUNKS.read_text(encoding="utf-8").splitlines() if line.strip())


def _model_name() -> str:
    _ensure_prism_path()
    from expo.warmup import model_for
    from prism.core.ollama_client import SHOWFLOOR_OLLAMA_HOST, use_ollama_host

    host = SHOWFLOOR_OLLAMA_HOST
    use_ollama_host(host)
    return model_for("expo", host)


def failure_message(exc: BaseException) -> str:
    """One sentence for the thread. A FastAPI body must not be shown raw."""
    raw = getattr(exc, "message", None) or str(exc) or ""
    text = " ".join(str(raw).split())
    if text[:1] in "{[":
        detail = ""
        try:
            data = json.loads(text)
        except json.JSONDecodeError:
            data = None
        if isinstance(data, dict):
            item = data.get("detail", data.get("message"))
            if isinstance(item, str):
                detail = item
        if not detail:
            match = re.search(r'"(?:detail|message)"\s*:\s*"((?:\\.|[^"\\])*)"', text)
            if match:
                try:
                    detail = json.loads(f'"{match.group(1)}"')
                except json.JSONDecodeError:
                    detail = match.group(1)
        text = " ".join(str(detail).split()) if isinstance(detail, str) else ""
    if not text:
        return "The desk could not finish that question. Please try again."
    if len(text) > 240:
        return text[:239].rstrip() + "…"
    return text


def _fail_open(conversation_id: str, exc: BaseException) -> None:
    """Keep the question on the case and leave a visible error in the thread."""
    text = failure_message(exc)
    with LOCK:
        state = _load_state()
        conv = state["conversations"].get(conversation_id)
        if not isinstance(conv, dict):
            return
        conv["turns"].append(
            {
                "id": _new_id(),
                "role": "support",
                "text": text,
                "at": _now(),
                "sources": [],
                "confidence": "none",
                "no_answer": True,
                "offer_ticket": False,
                "used_manuals": False,
                "error": True,
            }
        )
        conv["pending_count"] = max(0, int(conv.get("pending_count") or 1) - 1)
        conv["pending"] = conv["pending_count"] > 0
        conv["revision"] = int(conv.get("revision") or 0) + 1
        conv["updated_at"] = _now()
        _store_state(state)


def _emit_reply(on_token, text: str) -> None:
    if not on_token or not text:
        return
    from expo.manuals import slice_text

    for piece in slice_text(text):
        on_token(piece)


def ask_in_conversation(conversation_id: str, message: str, on_token=None, on_replace=None, on_begin=None) -> dict:
    from expo.support import answer_question

    question = hear_fixture_words((message or "").strip())
    if not question:
        raise DeskError(400, "Question is empty")
    if len(question) > 4000:
        raise DeskError(400, "Question is too long")

    config = get_config()
    user_turn = {
        "id": _new_id(),
        "role": "user",
        "text": question,
        "at": _now(),
    }
    with LOCK:
        if conversation_id in IN_FLIGHT:
            raise DeskError(409, "This case is already answering. Wait for that reply.")
        state = _load_state()
        conv = _require(state, conversation_id)
        conv["turns"].append(user_turn)
        if conv.get("title") in (None, "", "New case"):
            conv["title"] = question[:72]
        conv["pending_count"] = int(conv.get("pending_count") or 0) + 1
        conv["pending"] = True
        conv["revision"] = int(conv.get("revision") or 0) + 1
        conv["updated_at"] = _now()
        _store_state(state)
        # Claim the case before releasing the lock. A second ask that
        # arrives in the gap would otherwise store another user turn.
        IN_FLIGHT.add(conversation_id)

    model = None
    settled = False
    try:
        with LOCK:
            prior_conv = _require(_load_state(), conversation_id)
            prior = list(prior_conv.get("turns") or [])[:-1]
        had_support = any(turn.get("role") == "support" for turn in prior)
        cached = None if had_support else lookup_cache(question, config)
        if on_begin:
            on_begin(cached is not None)
        if cached:
            decided = cached
            _emit_reply(on_token, str(decided.get("reply") or ""))
        else:
            model = _model_name()
            decided = apply_threshold(
                answer_question(
                    question,
                    model=model,
                    on_token=on_token,
                    on_replace=on_replace,
                    history=prior,
                ),
                config,
            )
            decided["cached"] = False
            if not had_support:
                store_cache(question, decided, config)
        support_id = _new_id()
        try:
            ingest_exchange(conversation_id, support_id, question, decided)
            ingested = True
        except Exception:
            ingested = False
        support_turn = {
            "id": support_id,
            "role": "support",
            "text": decided["reply"],
            "at": _now(),
            "sources": decided.get("sources") or [],
            "confidence": decided.get("confidence"),
            "no_answer": bool(decided.get("no_answer")),
            "offer_ticket": bool(decided.get("offer_ticket")),
            "used_manuals": bool(decided.get("used_manuals")),
            "cached": bool(decided.get("cached")),
            "cache_hits": decided.get("cache_hits"),
            "ingested": ingested,
            "ticket_id": None,
            "canonical": decided.get("canonical"),
        }
        with LOCK:
            state = _load_state()
            conv = _require(state, conversation_id)
            conv["turns"].append(support_turn)
            conv["pending_count"] = max(0, int(conv.get("pending_count") or 1) - 1)
            conv["pending"] = conv["pending_count"] > 0
            conv["revision"] = int(conv.get("revision") or 0) + 1
            conv["updated_at"] = _now()
            _store_state(state)
            settled = True
            public = _public(conv, include_turns=True)
    except Exception as exc:
        if not settled:
            _fail_open(conversation_id, exc)
        raise
    finally:
        IN_FLIGHT.discard(conversation_id)

    return {
        "conversation": public,
        "turn": support_turn,
        "model": model,
        "confidence_threshold": config["confidence_threshold"],
    }


def _offer_target(conv: dict, turn_id: str | None) -> dict:
    target = None
    if turn_id:
        target = next((turn for turn in conv["turns"] if turn.get("id") == turn_id), None)
    if target is None:
        target = next(
            (
                turn
                for turn in reversed(conv["turns"])
                if turn.get("role") == "support" and turn.get("offer_ticket")
            ),
            None,
        )
    if target is None or target.get("role") != "support":
        raise DeskError(400, "This case has no reply waiting on a ticket")
    if not target.get("offer_ticket") and not target.get("ticket_id"):
        raise DeskError(400, "This reply is confident enough that it does not need a ticket")
    return target


def _question_before(conv: dict, target: dict) -> str:
    seen_target = False
    for turn in reversed(conv["turns"]):
        if turn.get("id") == target.get("id"):
            seen_target = True
            continue
        if seen_target and turn.get("role") == "user":
            return str(turn.get("text") or "")
    return ""


def open_ticket(conversation_id: str, turn_id: str | None = None, *, manual: bool = False) -> dict:
    """Summarize the case and hand that summary to the one delivery adapter."""
    from expo.delivery import get_review
    from expo.seams import deliver, summarize

    with LOCK:
        state = _load_state()
        conv = _require(state, conversation_id)
        if manual:
            target = None
            if turn_id:
                target = next((turn for turn in conv["turns"] if turn.get("id") == turn_id), None)
            if target is None:
                target = next(
                    (turn for turn in reversed(conv["turns"]) if turn.get("role") == "support"),
                    None,
                )
            if target is None:
                target = {"id": None, "role": "support", "text": ""}
        else:
            target = _offer_target(conv, turn_id)
        if target.get("ticket_id"):
            existing = get_review(str(target["ticket_id"])) or {}
            return {
                "ticket_id": target["ticket_id"],
                "summary": existing.get("summary") or target.get("ticket_summary"),
                "delivery": existing.get("delivery") or target.get("ticket_delivery"),
                "conversation": _public(conv, include_turns=True),
            }
        ticket_id = "tkt_" + uuid.uuid4().hex[:8]
        summary = summarize(conv.get("turns") or [])
        transcript = [
            {
                "role": turn.get("role"),
                "text": str(turn.get("text") or ""),
                "at": turn.get("at"),
            }
            for turn in conv.get("turns") or []
            if turn.get("role") in ("user", "support")
        ]
        payload = {
            "id": ticket_id,
            "conversation_id": conversation_id,
            "turn_id": target.get("id"),
            "question": _question_before(conv, target),
            "created_at": _now(),
            "status": "open",
            "summary": summary,
            "transcript": transcript,
        }
        try:
            delivery = deliver(payload)
        except Exception as exc:
            raise DeskError(502, "The ticket stayed on the desk. Delivery did not accept it.") from exc
        if any(turn is target for turn in conv.get("turns") or []):
            target["ticket_id"] = ticket_id
            target["ticket_summary"] = summary
            target["ticket_delivery"] = delivery
        else:
            conv["ticket_id"] = ticket_id
            conv["ticket_summary"] = summary
            conv["ticket_delivery"] = delivery
        conv["revision"] = int(conv.get("revision") or 0) + 1
        conv["updated_at"] = _now()
        _store_state(state)
        return {
            "ticket_id": ticket_id,
            "summary": summary,
            "delivery": delivery,
            "conversation": _public(conv, include_turns=True),
        }


def render_turn_format(conversation_id: str, turn_id: str, fmt: str) -> dict:
    """Re-render the stored canonical answer. No retrieval and no model call."""
    import base64

    from prism.core.answer import CanonicalAnswer
    from prism.core.renderers import render
    from prism.core.renderers.excel import can_render
    from prism.core.renderers.excel import render as render_excel

    name = (fmt or "").strip().lower()
    if name not in {"prose", "json", "xml", "excel", "email"}:
        raise DeskError(400, "format must be prose, json, xml, excel, or email")
    with LOCK:
        conv = _require(_load_state(), conversation_id)
        turn = next((item for item in conv.get("turns") or [] if item.get("id") == turn_id), None)
    if turn is None or turn.get("role") != "support":
        raise DeskError(404, "That reply is not on this case")
    raw = turn.get("canonical")
    if not isinstance(raw, dict):
        raise DeskError(400, "This reply has no canonical answer")
    from expo.support import hide_internal_paths

    answer = hide_internal_paths(CanonicalAnswer.model_validate(raw))
    if name == "excel":
        data = render_excel(answer) if can_render(answer) else _excel_fallback(answer)
        return {
            "format": "excel",
            "content": base64.b64encode(data).decode("ascii"),
            "mime": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "filename": "prism_answer.xlsx",
            "binary": True,
        }
    rendered = render(answer, name, polish=False) if name == "email" else render(answer, name)
    return {
        "format": name,
        "content": rendered.content,
        "mime": rendered.mime_type,
        "filename": None,
        "binary": False,
    }


def _excel_fallback(answer) -> bytes:
    """Spreadsheet of the fields already on the canonical object."""
    from io import BytesIO

    from openpyxl import Workbook

    book = Workbook()
    sheet = book.active
    sheet.title = "Prism Answer"
    sheet.append(["Field", "Value"])
    sheet.append(["Query", answer.query])
    sheet.append(["Answer", answer.direct_answer])
    sheet.append(["Confidence", answer.confidence])
    for source in answer.sources or []:
        sheet.append(["Source", source])
    buf = BytesIO()
    book.save(buf)
    return buf.getvalue()


def set_threshold(threshold: str) -> dict:
    """Persist a confidence floor that already exists in confidence_rank."""
    choice = str(threshold or "").strip().lower()
    with LOCK:
        try:
            raw = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
        except FileNotFoundError as exc:
            raise DeskError(500, "expo/desk_config.json is missing") from exc
        except json.JSONDecodeError as exc:
            raise DeskError(500, "expo/desk_config.json is not valid JSON") from exc
        if not isinstance(raw, dict):
            raise DeskError(500, "expo/desk_config.json is not valid JSON")
        ranks = raw.get("confidence_rank")
        if not isinstance(ranks, dict):
            raise DeskError(500, "confidence_threshold must be a key in confidence_rank")
        canonical = next((str(key) for key in ranks if str(key).lower() == choice), "")
        if not canonical:
            raise DeskError(400, "confidence_threshold must be a key in confidence_rank")
        raw["confidence_threshold"] = canonical
        _write_json(CONFIG_PATH, raw)
    return get_config()


def _clear_ticket_link(ticket_id: str) -> None:
    with LOCK:
        state = _load_state()
        changed = False
        for conv in state.get("conversations", {}).values():
            touched = False
            if conv.get("ticket_id") == ticket_id:
                conv["ticket_id"] = None
                conv.pop("ticket_summary", None)
                conv.pop("ticket_delivery", None)
                touched = True
            for turn in conv.get("turns") or []:
                if turn.get("ticket_id") != ticket_id:
                    continue
                turn["ticket_id"] = None
                turn.pop("ticket_summary", None)
                turn.pop("ticket_delivery", None)
                touched = True
            if touched:
                conv["revision"] = int(conv.get("revision") or 0) + 1
                conv["updated_at"] = _now()
                changed = True
        if changed:
            _store_state(state)


def delete_ticket(ticket_id: str) -> dict:
    from expo.delivery import DeliveryError, delete_review

    try:
        result = delete_review(ticket_id)
    except DeliveryError as exc:
        raise DeskError(404, exc.message) from exc
    _clear_ticket_link(ticket_id)
    return result


def delete_all_tickets() -> dict:
    from expo.delivery import delete_all_reviews

    result = delete_all_reviews()
    with LOCK:
        state = _load_state()
        changed = False
        for conv in state.get("conversations", {}).values():
            touched = False
            if conv.get("ticket_id"):
                conv["ticket_id"] = None
                conv.pop("ticket_summary", None)
                conv.pop("ticket_delivery", None)
                touched = True
            for turn in conv.get("turns") or []:
                if not turn.get("ticket_id"):
                    continue
                turn["ticket_id"] = None
                turn.pop("ticket_summary", None)
                turn.pop("ticket_delivery", None)
                touched = True
            if touched:
                conv["revision"] = int(conv.get("revision") or 0) + 1
                conv["updated_at"] = _now()
                changed = True
        if changed:
            _store_state(state)
    return result


def set_ticket_review(ticket_id: str, state: str) -> dict:
    from expo.delivery import DeliveryError, set_review_state

    try:
        return set_review_state(ticket_id, state)
    except DeliveryError as exc:
        status = 400 if "must be queued" in exc.message else 404
        raise DeskError(status, exc.message) from exc


def list_tickets() -> dict:
    from expo.delivery import list_review

    return list_review()


def get_ticket(ticket_id: str) -> dict:
    from expo.delivery import get_review

    found = get_review(ticket_id)
    if found is None:
        raise DeskError(404, "That ticket is not on the desk")
    return found
