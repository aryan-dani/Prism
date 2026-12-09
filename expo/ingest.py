"""Copy the support uploads into expo/corpus and index them there.

Dense embeddings are not built. This Ollama was started without
``--embeddings``, and Prism's embed cache must stay untouched. Chunking
and tokenization still call Prism. The index is BM25 under expo/index.
"""

from __future__ import annotations

import json
import os
import pickle
import shutil
import sys
from hashlib import sha256
from pathlib import Path

EXPO_ROOT = Path(__file__).resolve().parent
BACKEND = EXPO_ROOT.parent / "backend"
UPLOADS = Path(
    r"C:\Users\dania\AppData\Local\Cursor\AgentStores\cursor_agent_stores"
    r"\bc-7274f01a-a624-40ca-8c58-fcb1e2501ab2\files\uploads"
)
CORPUS = EXPO_ROOT / "corpus"
PUBLIC = CORPUS / "public"
INDEX = EXPO_ROOT / "index"
PRISM_CHROMA = BACKEND / "data" / "chroma"
PUBLIC_SUFFIXES = {".pdf", ".docx", ".md", ".txt", ".html"}

FILES = (
    "SFCQuickStartGuide.pdf",
    "SFCUserGuide.pdf",
    "BladeHomeownerGuide (1).pdf",
    "BladeInstallationInstructions.pdf",
    "data_dictionary.json",
    "kohler_customer_service_conversations.csv",
    "kohler_customer_service_conversations.jsonl",
    "Numi User-manual.pdf",
    "README.md",
    "Sensate Technical Reference Manual.docx",
    "SFCInstallationInstructions.pdf",
)


def _boot() -> None:
    os.environ.setdefault("OLLAMA_HOST", "http://100.111.110.89:11434")
    os.environ.setdefault("PRISM_GEN_MODEL", "gemma4:e2b")
    sys.path.insert(0, str(BACKEND))
    if INDEX.resolve() == PRISM_CHROMA.resolve():
        raise SystemExit("refusing to index into Prism's chroma directory")


def _public_catalog() -> dict[str, dict]:
    manifest = PUBLIC / "manifest.json"
    if not manifest.is_file():
        return {}
    data = json.loads(manifest.read_text(encoding="utf-8"))
    return {item["filename"]: item for item in data.get("files", []) if item.get("filename")}


def copy_corpus() -> list[Path]:
    """Keep the original manuals, and index public files already in the corpus.

    The Windows upload folder is optional. When a listed manual is already in
    expo/corpus, a missing upload does not abort the rebuild.
    """
    CORPUS.mkdir(parents=True, exist_ok=True)
    copied = []
    for name in FILES:
        dest = CORPUS / name
        src = UPLOADS / name
        if src.is_file():
            shutil.copy2(src, dest)
            if dest.stat().st_size != src.stat().st_size:
                raise SystemExit(f"copy size mismatch: {name}")
        if not dest.is_file():
            raise SystemExit(f"missing corpus file: {dest}")
        copied.append(dest)
    catalog = _public_catalog()
    if PUBLIC.is_dir():
        for path in sorted(PUBLIC.iterdir()):
            if not path.is_file() or path.suffix.lower() not in PUBLIC_SUFFIXES:
                continue
            item = catalog.get(path.name, {})
            if item.get("index") is False:
                print(f"[expo] skip index: {path.name}", flush=True)
                continue
            copied.append(path)
    return copied


def _meta(path: Path) -> dict:
    suffix = path.suffix.lower()
    item = _public_catalog().get(path.name, {})
    manual = suffix in {".pdf", ".docx"}
    if "source_priority" in item:
        priority = int(item["source_priority"])
    else:
        priority = 100 if manual else 20
    if path.parent == PUBLIC:
        source_url = f"expo://corpus/public/{path.name}"
    else:
        source_url = f"expo://corpus/{path.name}"
    meta = {
        "title": item.get("title") or path.stem,
        "source_url": source_url,
        "filename": path.name,
        "domain": "customer_support",
        "source_kind": suffix.lstrip(".") or "text",
        "source_priority": priority,
        "is_synthetic": bool(item["is_synthetic"]) if "is_synthetic" in item else not manual,
    }
    origin = str(item.get("source_url") or "").strip()
    if origin:
        meta["origin_url"] = origin
    return meta


def build_records(paths: list[Path]) -> list[dict]:
    from prism.ingest.chunk import chunk_markdown, split_if_too_long
    from prism.ingest.extract import extract_plain_text

    records = []
    for path in paths:
        text = extract_plain_text(path).strip()
        if not text:
            print(f"[expo] no text: {path.name}", flush=True)
            continue
        pieces: list[str] = []
        if path.suffix.lower() in {".md", ".markdown"}:
            for chunk in chunk_markdown(text):
                pieces.extend(split_if_too_long(chunk.text))
        else:
            pieces = split_if_too_long(text)
        meta = _meta(path)
        kept = 0
        for piece in pieces:
            body = piece.strip()
            if not body:
                continue
            prefixed = f"[{path.name}]\n{body}"
            digest = sha256(prefixed.encode("utf-8")).hexdigest()[:16]
            records.append(
                {
                    "id": f"expo_{digest}",
                    "text": prefixed,
                    **meta,
                }
            )
            kept += 1
        print(f"[expo] {path.name}: {kept} chunks", flush=True)
    return records


def write_index(records: list[dict]) -> None:
    from rank_bm25 import BM25Okapi

    from prism.core.store import tokenize

    INDEX.mkdir(parents=True, exist_ok=True)
    if INDEX.resolve() == PRISM_CHROMA.resolve():
        raise SystemExit("refusing to write Prism's chroma")
    ids = [r["id"] for r in records]
    texts = [r["text"] for r in records]
    metas = [{k: v for k, v in r.items() if k != "text"} for r in records]
    tokenized = [tokenize(text) or ["empty"] for text in texts]
    bm25 = BM25Okapi(tokenized)
    jsonl = INDEX / "chunks.jsonl"
    with jsonl.open("w", encoding="utf-8") as handle:
        for record in records:
            handle.write(json.dumps(record, ensure_ascii=False) + "\n")
    with (INDEX / "bm25.pkl").open("wb") as handle:
        pickle.dump({"ids": ids, "docs": texts, "metadatas": metas, "bm25": bm25}, handle)
    manuals = sum(1 for m in metas if m["source_priority"] >= 100)
    manifest = {
        "chunks": len(records),
        "manual_chunks": manuals,
        "files": sorted({m["filename"] for m in metas}),
        "embed": "skipped: Ollama on this host does not serve embeddings",
        "index": "bm25",
        "store": str(INDEX),
    }
    (INDEX / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print(f"[expo] indexed {len(records)} chunks ({manuals} from manuals)", flush=True)


def main() -> None:
    _boot()
    paths = copy_corpus()
    records = build_records(paths)
    if not records:
        raise SystemExit("no chunks produced")
    write_index(records)


if __name__ == "__main__":
    main()
