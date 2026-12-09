"""Expo API on http://127.0.0.1:8095.

POST /warm uses expo/warmup.py so one showfloor model stays resident.
POST /conversations/{id}/ask answers from the Expo manual index, caches
repeat questions, and files the exchange in the Expo live index only.
Mayhem chat stays on mayhem.api.
"""

from __future__ import annotations

import json
import queue
import sys
import threading
from pathlib import Path

import uvicorn
from fastapi import FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response, StreamingResponse
from pydantic import BaseModel, Field

EXPO_ROOT = Path(__file__).resolve().parent
ROOT = EXPO_ROOT.parent
for _entry in (str(ROOT), str(ROOT / "backend")):
    if _entry not in sys.path:
        sys.path.insert(0, _entry)

from expo.desk import (  # noqa: E402
    DeskError,
    ask_in_conversation,
    create_conversation,
    delete_all_conversations,
    delete_all_tickets,
    delete_conversation,
    delete_ticket,
    get_config,
    get_conversation,
    get_ticket,
    list_conversations,
    list_tickets,
    failure_message,
    live_count,
    open_ticket,
    render_turn_format,
    set_threshold,
    set_ticket_review,
)
from expo import reviewer as reviewer_auth  # noqa: E402
from expo.warmup import WarmError, warm  # noqa: E402
from prism.core.ollama_client import SHOWFLOOR_OLLAMA_HOST, use_ollama_host  # noqa: E402

app = FastAPI(title="Prism Expo", version="0.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://127.0.0.1:5173",
        "http://localhost:5173",
        "http://127.0.0.1:8080",
        "http://localhost:8080",
    ],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def _no_store(request, call_next):
    response = await call_next(request)
    response.headers["Cache-Control"] = "no-store"
    return response


class WarmRequest(BaseModel):
    product: str
    ollama_host: str = Field(default=SHOWFLOOR_OLLAMA_HOST)


class AskRequest(BaseModel):
    message: str
    conversation_id: str | None = None


class TicketRequest(BaseModel):
    conversation_id: str
    turn_id: str | None = None
    manual: bool = False


class FormatRequest(BaseModel):
    format: str


class ThresholdRequest(BaseModel):
    confidence_threshold: str


class ReviewStateRequest(BaseModel):
    state: str


class ReviewerLogin(BaseModel):
    email: str
    password: str


class SpeakRequest(BaseModel):
    text: str
    voice: str | None = None


def _reviewer_or_http(authorization: str | None) -> dict:
    try:
        return reviewer_auth.require_reviewer(authorization)
    except DeskError as exc:
        raise HTTPException(exc.status, exc.message) from exc


def _free_gb(vram_bytes: int) -> float | None:
    if vram_bytes <= 0:
        return None
    return round((16 * 1024**3 - vram_bytes) / (1024**3), 2)


@app.get("/manuals/passage")
def manual_passage(source_url: str, hint: str = ""):
    from expo.support import passage_for_source

    try:
        return passage_for_source(source_url, hint)
    except ValueError as exc:
        raise HTTPException(404, str(exc)) from exc


@app.get("/manuals/file")
def manual_file(source_url: str):
    from expo.support import corpus_file

    try:
        path = corpus_file(source_url)
    except ValueError as exc:
        raise HTTPException(404, str(exc)) from exc
    media = "application/pdf" if path.suffix.lower() == ".pdf" else "text/plain"
    # Inline so the desk can preview the PDF in-app instead of forcing a download.
    return FileResponse(
        path,
        media_type=media,
        filename=path.name,
        content_disposition_type="inline",
    )


@app.get("/health")
def health():
    manifest_path = EXPO_ROOT / "index" / "manifest.json"
    manifest = {}
    if manifest_path.is_file():
        try:
            loaded = json.loads(manifest_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            loaded = None
        if isinstance(loaded, dict):
            manifest = loaded
    config: dict = {}
    try:
        config = get_config()
    except DeskError as exc:
        config = {"error": exc.message}
    return {
        "product": "expo",
        "status": "ok" if manifest else "degraded",
        **manifest,
        "confidence_threshold": config.get("confidence_threshold"),
        "live_conversations": live_count(),
    }


def _desk_error(exc: Exception) -> HTTPException:
    if isinstance(exc, DeskError):
        return HTTPException(exc.status, exc.message)
    if isinstance(exc, WarmError):
        return HTTPException(exc.status, exc.message)
    if isinstance(exc, ValueError):
        return HTTPException(400, str(exc))
    raise exc


@app.get("/config")
def config():
    try:
        return get_config()
    except DeskError as exc:
        raise HTTPException(exc.status, exc.message) from exc


@app.put("/config")
def update_config(body: ThresholdRequest, authorization: str | None = Header(default=None)):
    _reviewer_or_http(authorization)
    try:
        return set_threshold(body.confidence_threshold)
    except DeskError as exc:
        raise HTTPException(exc.status, exc.message) from exc


@app.post("/auth/login")
def reviewer_login(body: ReviewerLogin):
    try:
        return reviewer_auth.login(body.email, body.password)
    except DeskError as exc:
        raise HTTPException(exc.status, exc.message) from exc


@app.get("/auth/me")
def reviewer_me(authorization: str | None = Header(default=None)):
    return _reviewer_or_http(authorization)


@app.post("/auth/logout")
def reviewer_logout(authorization: str | None = Header(default=None)):
    reviewer_auth.logout(authorization)
    return {"ok": True}


@app.get("/conversations")
def conversations():
    return list_conversations()


@app.post("/conversations")
def new_conversation():
    return create_conversation()


@app.get("/conversations/{conversation_id}")
def conversation(conversation_id: str):
    try:
        return get_conversation(conversation_id)
    except DeskError as exc:
        raise HTTPException(exc.status, exc.message) from exc


@app.delete("/conversations")
def remove_all_conversations():
    return delete_all_conversations()


@app.delete("/conversations/{conversation_id}")
def remove_conversation(conversation_id: str):
    try:
        return delete_conversation(conversation_id)
    except DeskError as exc:
        raise HTTPException(exc.status, exc.message) from exc


@app.post("/conversations/{conversation_id}/turns/{turn_id}/format")
def turn_format(conversation_id: str, turn_id: str, body: FormatRequest):
    try:
        return render_turn_format(conversation_id, turn_id, body.format)
    except DeskError as exc:
        raise HTTPException(exc.status, exc.message) from exc


@app.post("/conversations/{conversation_id}/ask")
def conversation_ask(conversation_id: str, body: AskRequest):
    try:
        return ask_in_conversation(conversation_id, body.message)
    except Exception as exc:
        raise _desk_error(exc) from exc


@app.post("/conversations/{conversation_id}/ask/stream")
def conversation_ask_stream(conversation_id: str, body: AskRequest):
    """Stream reply text into the same case. The done event is the saved turn."""
    events: queue.Queue = queue.Queue()

    def on_begin(cached: bool) -> None:
        events.put(("meta", {"cached": bool(cached)}))

    def on_token(delta: str) -> None:
        if delta:
            events.put(("token", delta))

    def on_replace(text: str) -> None:
        events.put(("replace", text))

    def worker() -> None:
        try:
            result = ask_in_conversation(
                conversation_id,
                body.message,
                on_token=on_token,
                on_replace=on_replace,
                on_begin=on_begin,
            )
            events.put(("done", result))
        except Exception as exc:  # noqa: BLE001 — the stream has to report it
            events.put(("error", failure_message(exc)))
        finally:
            events.put(None)

    threading.Thread(target=worker, daemon=True).start()

    def generate():
        while True:
            item = events.get()
            if item is None:
                break
            kind, payload = item
            if kind == "meta":
                data = json.dumps(payload)
            elif kind == "token":
                data = json.dumps({"text": payload})
            elif kind == "replace":
                data = json.dumps({"text": payload})
            elif kind == "done":
                data = json.dumps(payload)
            else:
                data = json.dumps({"message": payload})
            yield f"event: {kind}\ndata: {data}\n\n"

    return StreamingResponse(generate(), media_type="text/event-stream")


@app.get("/tickets")
def ticket_list(authorization: str | None = Header(default=None)):
    _reviewer_or_http(authorization)
    return list_tickets()


@app.delete("/tickets")
def ticket_delete_all(authorization: str | None = Header(default=None)):
    _reviewer_or_http(authorization)
    return delete_all_tickets()


@app.get("/tickets/{ticket_id}")
def ticket_one(ticket_id: str, authorization: str | None = Header(default=None)):
    _reviewer_or_http(authorization)
    try:
        return get_ticket(ticket_id)
    except DeskError as exc:
        raise HTTPException(exc.status, exc.message) from exc


@app.delete("/tickets/{ticket_id}")
def ticket_delete(ticket_id: str, authorization: str | None = Header(default=None)):
    _reviewer_or_http(authorization)
    try:
        return delete_ticket(ticket_id)
    except DeskError as exc:
        raise HTTPException(exc.status, exc.message) from exc


@app.post("/tickets/{ticket_id}/review")
def ticket_review(ticket_id: str, body: ReviewStateRequest, authorization: str | None = Header(default=None)):
    _reviewer_or_http(authorization)
    try:
        return set_ticket_review(ticket_id, body.state)
    except DeskError as exc:
        raise HTTPException(exc.status, exc.message) from exc


@app.post("/tickets")
def tickets(body: TicketRequest):
    try:
        return open_ticket(body.conversation_id, body.turn_id, manual=body.manual)
    except DeskError as exc:
        raise HTTPException(exc.status, exc.message) from exc


@app.post("/warm")
def warm_product(body: WarmRequest):
    host = (body.ollama_host or SHOWFLOOR_OLLAMA_HOST).rstrip("/")
    try:
        report = warm(body.product, host)
    except WarmError as exc:
        raise HTTPException(exc.status, exc.message) from exc
    if body.product == "expo":
        use_ollama_host(host)
    return {**report, "host": host, "vram_free_gb": _free_gb(int(report.get("vram_bytes") or 0))}


@app.get("/tts")
def tts_status():
    from expo.tts import ready

    return ready()


@app.post("/tts")
def tts_speak(body: SpeakRequest):
    """Kokoro on the GPU PC CPU. Leaves dengcao/Qwen3-14B:Q5_K_M on the GPU."""
    from expo.tts import TtsError, synthesize_wav

    try:
        wav = synthesize_wav(body.text, voice=(body.voice or "").strip() or "af_heart")
    except TtsError as exc:
        raise HTTPException(exc.status, exc.message) from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(503, f"TTS failed: {exc}") from exc
    return Response(content=wav, media_type="audio/wav")


@app.post("/ask")
def ask(body: AskRequest):
    """One-shot ask. The desk UI uses /conversations/{id}/ask so the reply stays on that case."""
    try:
        conversation_id = body.conversation_id or create_conversation()["id"]
        result = ask_in_conversation(conversation_id, body.message)
    except Exception as exc:
        raise _desk_error(exc) from exc
    turn = result["turn"]
    return {
        "reply": turn["text"],
        "sources": turn.get("sources") or [],
        "used_manuals": bool(turn.get("used_manuals")),
        "no_answer": bool(turn.get("no_answer")),
        "confidence": turn.get("confidence"),
        "offer_ticket": bool(turn.get("offer_ticket")),
        "cached": bool(turn.get("cached")),
        "conversation_id": conversation_id,
        "model": result.get("model"),
    }


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=8095)
