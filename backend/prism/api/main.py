"""Compatibility entrypoint.

Mayhem, the universal RAG agent, lives in the mayhem package.
`uvicorn prism.api.main:app` keeps importing this module.
"""

from __future__ import annotations

import sys
from pathlib import Path


def _add_product_root() -> None:
    here = Path(__file__).resolve()
    for parent in here.parents:
        if (parent / "mayhem" / "api" / "main.py").is_file():
            entry = str(parent)
            if entry not in sys.path:
                sys.path.insert(0, entry)
            return


_add_product_root()

from mayhem.api.main import app  # noqa: E402

__all__ = ["app"]
