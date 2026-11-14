"""Conversão de documentos (PDF, Office, HTML, imagens, texto) via Docling."""

from __future__ import annotations

import threading
from pathlib import Path

_converter = None
_lock = threading.Lock()

PLAIN_TEXT = {".txt", ".text", ".log", ".json", ".xml", ".yaml", ".yml"}


def _get_converter():
    global _converter
    with _lock:
        if _converter is None:
            from docling.document_converter import DocumentConverter

            _converter = DocumentConverter()
        return _converter


def convert_document(path: Path, filename: str) -> dict:
    ext = Path(filename).suffix.lower()
    if ext in PLAIN_TEXT:
        text = path.read_text(encoding="utf-8", errors="replace")
        return {
            "kind": "document",
            "segments": [{"loc": "documento", "text": text}],
            "meta": {"converter": "plain-text", "chars": len(text)},
        }

    result = _get_converter().convert(str(path))
    doc = result.document
    page_numbers = sorted(doc.pages.keys()) if getattr(doc, "pages", None) else []

    segments: list[dict] = []
    if page_numbers:
        for page in page_numbers:
            md = doc.export_to_markdown(page_no=page)
            if md.strip():
                segments.append({"loc": f"página {page}", "text": md})
    if not segments:
        md = doc.export_to_markdown()
        segments.append({"loc": "documento", "text": md})

    return {
        "kind": "document",
        "segments": segments,
        "meta": {
            "converter": "docling",
            "pages": len(page_numbers),
            "title": getattr(doc, "name", None),
        },
    }
