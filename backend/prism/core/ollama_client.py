"""Shared Ollama client + keep-alive helpers.

One client instance; every chat/embeddings call passes `keep_alive` so the
7B gen model (and embed model) stay resident between turns instead of
cold-loading on an 8GB card.

The client also carries an explicit request timeout. Without one, a stalled
Ollama call (GPU contention, VRAM swap, a genuinely hung model) blocks the
FastAPI request forever with nothing to catch it -- the caller (browser or
harness) eventually gives up, but the server keeps holding the request open.
Bounding it here means a stall becomes a clear, fast exception that callers
(see agent.py's _safe_generate_answer) can turn into an honest "try again"
answer instead of a silent hang.
"""

from __future__ import annotations

import ollama

from prism.core.config import (
    OLLAMA_KEEP_ALIVE,
    OLLAMA_TITLE_KEEP_ALIVE,
    TITLE_MODEL,
)

_client: ollama.Client | None = None
_client_host: str | None = None

# Showfloor GPU. Product select warms one model here and keeps 3–4 GB free.
SHOWFLOOR_OLLAMA_HOST = "http://100.111.110.89:11434"
VRAM_TOTAL_BYTES = 16 * 1024**3
VRAM_FREE_MIN_BYTES = 3 * 1024**3


def get_ollama_client() -> ollama.Client:
    global _client, _client_host
    from prism.core import config

    host = config.OLLAMA_HOST
    if _client is None or _client_host != host:
        _client = ollama.Client(host=host, timeout=config.OLLAMA_REQUEST_TIMEOUT_S)
        _client_host = host
    return _client


def use_ollama_host(host: str) -> str:
    """Point later engine calls (embed, generate) at `host` and drop the cached client."""
    from prism.core import config

    host = host.rstrip("/")
    config.OLLAMA_HOST = host
    global _client, _client_host
    _client = None
    _client_host = None
    return host


def _parse_keep_alive(raw: str) -> str | int:
    """Ollama accepts duration strings ('25m') or -1 (forever) / 0 (unload)."""
    raw = (raw or "25m").strip()
    if raw in {"-1", "0"}:
        return int(raw)
    return raw


def keep_alive_value() -> str | int:
    return _parse_keep_alive(OLLAMA_KEEP_ALIVE)


def title_keep_alive_value() -> str | int:
    """Short keep-alive for TITLE_MODEL -- see config.OLLAMA_TITLE_KEEP_ALIVE
    for why this model gets evicted fast instead of staying resident like
    GEN_MODEL/EMBED_MODEL."""
    return _parse_keep_alive(OLLAMA_TITLE_KEEP_ALIVE)


def keep_alive_for(model: str) -> str | int:
    """Pick the right keep-alive policy for whichever model is being called."""
    return title_keep_alive_value() if model == TITLE_MODEL else keep_alive_value()


def warm_models(models: list[str]) -> None:
    """Best-effort ping so models are loaded before the first user turn."""
    client = get_ollama_client()
    for name in models:
        ka = keep_alive_for(name)
        try:
            client.chat(
                model=name,
                messages=[{"role": "user", "content": "ok"}],
                options={"temperature": 0, "num_predict": 1},
                keep_alive=ka,
            )
        except Exception:
            # Embed-only models won't accept chat; try embeddings.
            try:
                client.embeddings(model=name, prompt="ok", keep_alive=ka)
            except Exception:
                pass


def _same_model(left: str, right: str) -> bool:
    def base(name: str) -> str:
        name = (name or "").strip()
        return name[:-7] if name.endswith(":latest") else name

    return base(left) == base(right)


def warm_product_model(model: str, *, host: str, keep_alive: str = "25m") -> dict:
    """Load one model on `host` and unload every other resident model.

    The showfloor card has 16 GB. This refuses to leave a model resident when
    that would leave under 3 GB free. A smaller model simply leaves more free;
    a second model is not loaded to fill the gap.
    """
    import httpx

    host = host.rstrip("/")
    loaded_name = model
    with httpx.Client(base_url=host, timeout=httpx.Timeout(50.0, connect=5.0)) as http:
        try:
            running = http.get("/api/ps").json().get("models") or []
        except Exception as exc:
            raise RuntimeError(f"Ollama at {host} did not answer: {exc}") from exc

        for item in running:
            name = item.get("name") or item.get("model") or ""
            if name and not _same_model(name, model):
                http.post("/api/generate", json={"model": name, "keep_alive": 0, "prompt": " "})

        gen = http.post(
            "/api/generate",
            json={
                "model": model,
                "prompt": "ok",
                "stream": False,
                "keep_alive": keep_alive,
                "options": {"temperature": 0, "num_predict": 1, "num_ctx": 4096},
            },
        )
        if gen.status_code >= 400:
            detail = gen.text.strip()[:300]
            raise RuntimeError(detail or f"Ollama refused to load {model} ({gen.status_code})")

        ps = http.get("/api/ps").json().get("models") or []

    resident = []
    vram = 0
    for item in ps:
        name = item.get("name") or item.get("model") or ""
        size = int(item.get("size_vram") or 0)
        resident.append({"name": name, "size_vram": size})
        vram += size
        if _same_model(name, model):
            loaded_name = name

    free = VRAM_TOTAL_BYTES - vram if vram else None
    if free is not None and free < VRAM_FREE_MIN_BYTES:
        with httpx.Client(base_url=host, timeout=20.0) as http:
            http.post("/api/generate", json={"model": loaded_name, "keep_alive": 0, "prompt": " "})
        free_gb = free / (1024**3)
        raise RuntimeError(
            f"{model} left only {free_gb:.1f} GB free on the 16 GB card. "
            "Need at least 3 GB free, so it was unloaded."
        )

    return {
        "model": loaded_name,
        "host": host,
        "resident": resident,
        "vram_bytes": vram,
        "vram_free_bytes": free,
        "vram_free_gb": None if free is None else round(free / (1024**3), 2),
        "headroom_ok": free is None or free >= VRAM_FREE_MIN_BYTES,
    }
