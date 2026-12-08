"""Compatibility re-export. Route handlers live in mayhem.api.routes."""

from __future__ import annotations

import sys
from pathlib import Path


def _add_product_root() -> None:
    here = Path(__file__).resolve()
    for parent in here.parents:
        if (parent / "mayhem" / "api" / "routes.py").is_file():
            entry = str(parent)
            if entry not in sys.path:
                sys.path.insert(0, entry)
            return


_add_product_root()

from mayhem.api.routes import *  # noqa: E402,F403
