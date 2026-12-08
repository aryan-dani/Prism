"""Warm one Ollama model for Mayhem or Expo.

The Prism frontend posts ``{"product": "mayhem"|"expo", "ollama_host": "..."}``
to this process. Only one model stays resident. Weights that would leave
under 3 GB free on a 16 GB card are never loaded, and nothing is downloaded.
"""

from __future__ import annotations

import json
import urllib.error
import urllib.request
from pathlib import Path

EXPO_ROOT = Path(__file__).resolve().parent

# RTX 5080, 16 GB. Leave 3–4 GB free, so weights must fit under 12 GB
# before KV cache and the runner.
VRAM_TOTAL_BYTES = 16 * 1024**3
VRAM_RESERVE_BYTES = 4 * 1024**3
MAX_WEIGHT_BYTES = VRAM_TOTAL_BYTES - VRAM_RESERVE_BYTES
# A loaded runner may use a little more than the weight file. Still keep
# at least 3 GB of the 16 GB card free.
MAX_RESIDENT_BYTES = VRAM_TOTAL_BYTES - (3 * 1024**3)

# Until expo/bench/choice.json names something else that is already
# installed and fits. Prism Mayhem's configured generator
# (qwen2.5:7b-instruct) is not on this host. qwen3.8:27b is installed
# and does not fit.
FALLBACK_MODEL = "gemma4:e2b"
MAYHEM_PREFERRED = "qwen2.5:7b-instruct"

WARM_OPTIONS = {"temperature": 0, "num_predict": 1, "num_ctx": 4096}
KEEP_ALIVE = "25m"


class WarmError(Exception):
    def __init__(self, status: int, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.message = message


def _request(host: str, path: str, payload: dict | None, timeout: float) -> dict:
    url = host.rstrip("/") + path
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        headers={"Content-Type": "application/json"} if data is not None else {},
        method="POST" if data is not None else "GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            raw = res.read().decode("utf-8")
    except urllib.error.HTTPError as exc:
        detail = exc.read().decode("utf-8", errors="replace")[:240]
        raise WarmError(502, f"Ollama {path} failed ({exc.code}): {detail}") from exc
    except urllib.error.URLError as exc:
        raise WarmError(502, f"Ollama at {host} did not answer: {exc.reason}") from exc
    if not raw.strip():
        return {}
    return json.loads(raw)


def installed_models(host: str) -> dict[str, int]:
    body = _request(host, "/api/tags", None, timeout=10)
    found: dict[str, int] = {}
    for item in body.get("models") or []:
        name = item.get("name") or item.get("model")
        if name:
            found[str(name)] = int(item.get("size") or 0)
    return found


def loaded_models(host: str) -> list[dict]:
    body = _request(host, "/api/ps", None, timeout=10)
    rows = []
    for item in body.get("models") or []:
        name = str(item.get("name") or item.get("model") or "")
        rows.append(
            {
                "name": name,
                "vram_bytes": int(item.get("size_vram") or 0),
                "size_bytes": int(item.get("size") or 0),
                "context_length": int(item.get("context_length") or 0),
            }
        )
    return rows


def _choice_for(product: str) -> str | None:
    path = EXPO_ROOT / "bench" / "choice.json"
    if not path.is_file():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    if isinstance(data, str):
        return data.strip() or None
    if not isinstance(data, dict):
        return None
    per = data.get(product)
    if isinstance(per, str) and per.strip():
        return per.strip()
    if isinstance(per, dict):
        for key in ("model", "gen_model", "name"):
            val = per.get(key)
            if isinstance(val, str) and val.strip():
                return val.strip()
    if product == "expo":
        winner = data.get("winner")
        if isinstance(winner, dict):
            val = winner.get("model")
            if isinstance(val, str) and val.strip():
                return val.strip()
        for key in ("model", "gen_model", "name", "choice"):
            val = data.get(key)
            if isinstance(val, str) and val.strip():
                return val.strip()
    return None


def model_for(product: str, host: str) -> str:
    installed = installed_models(host)
    requested = _choice_for(product)
    if product == "mayhem" and not requested:
        requested = MAYHEM_PREFERRED
    if (
        requested
        and requested in installed
        and 0 < installed[requested] <= MAX_WEIGHT_BYTES
    ):
        return requested
    if FALLBACK_MODEL not in installed:
        raise WarmError(
            503,
            f"{FALLBACK_MODEL} is not installed on Ollama. Refusing to download a model.",
        )
    if installed[FALLBACK_MODEL] > MAX_WEIGHT_BYTES:
        raise WarmError(503, f"{FALLBACK_MODEL} would not leave 3-4 GB VRAM free.")
    return FALLBACK_MODEL


def _unload(host: str, name: str) -> None:
    _request(
        host,
        "/api/generate",
        {
            "model": name,
            "prompt": "ok",
            "stream": False,
            "keep_alive": 0,
            "options": {"temperature": 0, "num_predict": 1, "num_ctx": 512},
        },
        timeout=40,
    )


def _chat_warm(host: str, model: str) -> None:
    payload = {
        "model": model,
        "messages": [{"role": "user", "content": "ok"}],
        "stream": False,
        "think": False,
        "keep_alive": KEEP_ALIVE,
        "options": WARM_OPTIONS,
    }
    try:
        _request(host, "/api/chat", payload, timeout=55)
    except WarmError as exc:
        if "think" not in exc.message.lower():
            raise
        payload.pop("think")
        _request(host, "/api/chat", payload, timeout=55)


def _resident_vram(rows: list[dict], model: str) -> int:
    return sum(row["vram_bytes"] for row in rows if row["name"] == model)


def warm(product: str, host: str) -> dict:
    if product not in {"mayhem", "expo"}:
        raise WarmError(400, 'product must be "mayhem" or "expo"')
    host = (host or "").strip().rstrip("/")
    if not host.startswith("http://") and not host.startswith("https://"):
        raise WarmError(400, "ollama_host must be an http URL")

    model = model_for(product, host)
    others = [row for row in loaded_models(host) if row["name"] and row["name"] != model]
    for row in others:
        _unload(host, row["name"])

    loaded = [row for row in loaded_models(host) if row["name"]]
    mine = [row for row in loaded if row["name"] == model]
    strangers = [row for row in loaded if row["name"] != model]
    for row in strangers:
        _unload(host, row["name"])
    vram = _resident_vram(mine, model)
    # This runner reports a few hundred MB for a live gemma4. Treat the
    # target as warm when it is the only resident model, already on the
    # capped context, and still under the 3 GB reserve.
    already = (
        len(mine) == 1
        and not strangers
        and vram <= MAX_RESIDENT_BYTES
        and mine[0]["context_length"] >= WARM_OPTIONS["num_ctx"]
    )
    if not already:
        _chat_warm(host, model)

    loaded = loaded_models(host)
    for row in loaded:
        if row["name"] and row["name"] != model:
            _unload(host, row["name"])
    loaded = [row for row in loaded_models(host) if row["name"]]
    strangers = [row["name"] for row in loaded if row["name"] != model]
    if strangers:
        raise WarmError(503, "another model stayed loaded: " + ", ".join(strangers))
    vram = _resident_vram(loaded, model)
    if vram > MAX_RESIDENT_BYTES:
        _unload(host, model)
        raise WarmError(
            503,
            f"{model} used {vram} VRAM bytes, under the 3 GB reserve. Unloaded it.",
        )
    return {
        "model": model,
        "product": product,
        "ollama_host": host,
        "vram_bytes": vram,
        "resident": [row["name"] for row in loaded] or [model],
    }
