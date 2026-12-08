"""One ticket delivery adapter.

Nothing in this repo accepts a Kohler support ticket (no case API, no
mailbox sender). ``post_to_kohler`` is the function a real endpoint replaces.
The default appends the local outbox and does not send email.
"""

from __future__ import annotations

import json
from pathlib import Path

CHANNEL = "local_outbox"
NOT_SENT = (
    "Held in the local outbox. No Kohler endpoint is configured, and no email was sent."
)
LEGACY_NOTE = (
    "Filed on the desk before a delivery adapter ran. It was not sent, and no email was sent."
)


class DeliveryError(Exception):
    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


def _outbox_path() -> Path:
    from expo.desk import OUTBOX_PATH

    return OUTBOX_PATH


def _legacy_path() -> Path:
    from expo.desk import TICKETS_PATH

    return TICKETS_PATH


def _lock():
    from expo.desk import LOCK

    return LOCK


def _read(path: Path) -> list[dict]:
    if not path.is_file():
        return []
    rows: list[dict] = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        try:
            item = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(item, dict) and item.get("id"):
            rows.append(item)
    return rows


def _write(path: Path, rows: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    body = "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(body, encoding="utf-8")
    tmp.replace(path)


def _legacy_row(row: dict) -> dict:
    if isinstance(row.get("delivery"), dict) and isinstance(row.get("summary"), dict):
        return row
    question = str(row.get("question") or "").strip()
    summary = row.get("summary") if isinstance(row.get("summary"), dict) else None
    if not summary:
        failed = question or "Not stated"
        summary = {
            "product": "Not stated",
            "failed": failed,
            "tried": "Not stated",
            "wants": "Not stated",
            "text": (
                "Product: Not stated\n"
                f"What failed: {failed}\n"
                "Already tried: Not stated\n"
                "Customer wants: Not stated"
            ),
        }
    delivery = row.get("delivery") if isinstance(row.get("delivery"), dict) else None
    if not delivery:
        delivery = {
            "state": "not_delivered",
            "channel": "none",
            "sent": False,
            "emailed": False,
            "detail": LEGACY_NOTE,
        }
    carried = dict(row)
    carried["summary"] = summary
    carried["transcript"] = row.get("transcript") if isinstance(row.get("transcript"), list) else []
    carried["delivery"] = delivery
    return carried


def _merged() -> list[dict]:
    rows = _read(_outbox_path())
    seen = {str(row.get("id")) for row in rows}
    for row in _read(_legacy_path()):
        if str(row.get("id")) in seen:
            continue
        rows.append(_legacy_row(row))
    return rows


def _brief(row: dict) -> dict:
    summary = row.get("summary") if isinstance(row.get("summary"), dict) else {}
    return {
        "id": row.get("id"),
        "conversation_id": row.get("conversation_id"),
        "turn_id": row.get("turn_id"),
        "created_at": row.get("created_at"),
        "summary": summary,
        "delivery": row.get("delivery"),
        "preview": summary.get("failed") or summary.get("product") or "",
    }


def post_to_kohler(ticket: dict) -> dict:
    """Replace this function with a real Kohler endpoint.

    The stand-in stores the ticket, including the summary the team would
    receive, in the local outbox. It does not open a socket and it does not
    send email.
    """
    delivery = {
        "state": "queued",
        "channel": CHANNEL,
        "sent": False,
        "emailed": False,
        "detail": NOT_SENT,
    }
    record = dict(ticket)
    record["delivery"] = delivery
    with _lock():
        path = _outbox_path()
        rows = _read(path)
        rows.append(record)
        _write(path, rows)
    return delivery


def deliver(ticket: dict) -> dict:
    """Hand one summarized ticket to the Kohler adapter."""
    if not isinstance(ticket, dict) or not ticket.get("id"):
        raise DeliveryError("Ticket is missing an id")
    summary = ticket.get("summary")
    if not isinstance(summary, dict) or not str(summary.get("text") or "").strip():
        raise DeliveryError("Ticket is missing the summary the Kohler team receives")
    result = post_to_kohler(ticket)
    if not isinstance(result, dict) or not result.get("state"):
        raise DeliveryError("Kohler delivery did not return a state")
    result.setdefault("sent", False)
    result.setdefault("emailed", False)
    return result


def list_review() -> dict:
    with _lock():
        rows = _merged()
    rows.sort(key=lambda row: str(row.get("created_at") or ""), reverse=True)
    return {"tickets": [_brief(row) for row in rows]}


def get_review(ticket_id: str) -> dict | None:
    with _lock():
        for row in _merged():
            if str(row.get("id")) == ticket_id:
                return row
    return None
