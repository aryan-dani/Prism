"""Prism Mayhem — the universal RAG agent.

Retrieval, generation, and the Ollama client stay in the prism engine.
This package is the product entrypoint (HTTP API, sessions, five domains).
The chat UI lives in frontend/src/mayhem.
"""

from __future__ import annotations

import sys
from pathlib import Path

_ROOT = Path(__file__).resolve().parent.parent
_BACKEND = _ROOT / "backend"
if _BACKEND.is_dir():
    backend_s = str(_BACKEND)
    if backend_s not in sys.path:
        sys.path.insert(0, backend_s)
root_s = str(_ROOT)
if root_s not in sys.path:
    sys.path.insert(0, root_s)

__version__ = "0.1.0"
