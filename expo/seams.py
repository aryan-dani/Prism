"""Retrieval, generation, and delivery stay separate.

Only ``generate`` calls the model. Summary and delivery work with the model
unplugged. Plug a model into ``summarize`` later by replacing that function;
leave ``deliver`` as the Kohler handoff.
"""

from __future__ import annotations


def retrieve(question: str, *, top_k: int = 6, earlier: list[str] | None = None) -> list:
    """Manual index only. Does not call a model."""
    from expo.workflow import retrieve_manuals

    return retrieve_manuals(question, top_k=top_k, earlier=earlier)


def generate(question: str, chunks: list, model: str, on_token=None, on_replace=None, history=None):
    """Answer plug-in. This is the model call."""
    from expo.workflow import _answer

    return _answer(question, chunks, model, on_token=on_token, on_replace=on_replace, history=history)


def summarize(turns: list[dict]) -> dict:
    """Kohler-facing summary. Extractive until a model is plugged in here."""
    from expo.summary import extract_summary

    return extract_summary(turns)


def deliver(ticket: dict) -> dict:
    """Ticket handoff. Does not call a model."""
    from expo.delivery import deliver as handoff

    return handoff(ticket)
