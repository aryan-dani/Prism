"""One Expo reviewer.

The customer desk stays open without a sign-in. Listing tickets, deleting
one, choosing queued or handled, and setting the confidence floor require
this role. The same sign-in can open the desk and ask the model.

Sign in as reviewer@prism.local with Prism2026!.
"""

from __future__ import annotations

import hmac
import json
import secrets
from datetime import datetime, timedelta, timezone
from pathlib import Path

from expo.desk import DeskError

REVIEWER_EMAIL = "reviewer@prism.local"
REVIEWER_PASSWORD = "Prism2026!"
REVIEWER_NAME = "Reviewer"
REVIEWER_ROLE = "reviewer"
TOKEN_TTL_DAYS = 7

# Tests point this at a temp file. None uses the desk directory.
SESSIONS_PATH: Path | None = None


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _sessions_path() -> Path:
    if SESSIONS_PATH is not None:
        return SESSIONS_PATH
    from expo.desk import DESK_ROOT

    return DESK_ROOT / "reviewer_sessions.json"


def _read_sessions() -> dict:
    path = _sessions_path()
    if not path.is_file():
        return {"tokens": {}}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return {"tokens": {}}
    if not isinstance(data, dict) or not isinstance(data.get("tokens"), dict):
        return {"tokens": {}}
    return data


def _write_sessions(data: dict) -> None:
    path = _sessions_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


def _password_ok(password: str) -> bool:
    given = password or ""
    if len(given) != len(REVIEWER_PASSWORD):
        return False
    return hmac.compare_digest(given, REVIEWER_PASSWORD)


def _public(record: dict) -> dict:
    return {
        "email": record["email"],
        "name": record["name"],
        "role": record["role"],
    }


def _bearer(authorization: str | None) -> str:
    if not isinstance(authorization, str) or not authorization.strip():
        return ""
    scheme, _, token = authorization.strip().partition(" ")
    if scheme.lower() != "bearer" or not token.strip():
        return ""
    return token.strip()


def _live_record(token: str) -> dict | None:
    data = _read_sessions()
    record = data["tokens"].get(token)
    if not isinstance(record, dict):
        return None
    try:
        expires = datetime.fromisoformat(str(record.get("expires_at") or ""))
    except ValueError:
        return None
    if expires < _now():
        data["tokens"].pop(token, None)
        _write_sessions(data)
        return None
    return record


def login(email: str, password: str) -> dict:
    """Accept only the reviewer. Any other account is rejected."""
    email_n = (email or "").strip().lower()
    if email_n != REVIEWER_EMAIL or not _password_ok(password):
        raise DeskError(401, "Invalid email or password")
    token = secrets.token_urlsafe(32)
    created = _now()
    record = {
        "email": REVIEWER_EMAIL,
        "name": REVIEWER_NAME,
        "role": REVIEWER_ROLE,
        "expires_at": (created + timedelta(days=TOKEN_TTL_DAYS)).isoformat(),
    }
    data = _read_sessions()
    data["tokens"][token] = record
    _write_sessions(data)
    return {"token": token, **_public(record)}


def logout(authorization: str | None) -> None:
    token = _bearer(authorization)
    if not token:
        return
    data = _read_sessions()
    if token in data["tokens"]:
        data["tokens"].pop(token, None)
        _write_sessions(data)


def user_from_authorization(authorization: str | None) -> dict | None:
    token = _bearer(authorization)
    if not token:
        return None
    record = _live_record(token)
    if record is None:
        return None
    return _public(record)


def require_reviewer(authorization: str | None) -> dict:
    user = user_from_authorization(authorization)
    if user is None or user.get("role") != REVIEWER_ROLE:
        raise DeskError(401, "A reviewer sign-in is required")
    return user
