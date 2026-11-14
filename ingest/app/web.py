"""Scraping simples de uma URL (sem navegação entre páginas por enquanto)."""

from __future__ import annotations

import tempfile
from pathlib import Path

import httpx
import trafilatura

from .documents import convert_document

USER_AGENT = "Mozilla/5.0 (compatible; extract-anything/0.1)"
MAX_SEGMENT_CHARS = 2000


def _split(text: str) -> list[dict]:
    blocks = [b.strip() for b in text.split("\n\n") if b.strip()]
    segments: list[str] = []
    buf = ""
    for block in blocks:
        if buf and len(buf) + len(block) > MAX_SEGMENT_CHARS:
            segments.append(buf)
            buf = ""
        buf = f"{buf}\n\n{block}" if buf else block
    if buf:
        segments.append(buf)
    return [{"loc": f"trecho {i + 1}", "text": s} for i, s in enumerate(segments)]


def scrape(url: str) -> dict:
    with httpx.Client(follow_redirects=True, timeout=30, headers={"User-Agent": USER_AGENT}) as client:
        resp = client.get(url)
        resp.raise_for_status()

    ctype = resp.headers.get("content-type", "").lower()
    final_url = str(resp.url)

    # URL que aponta para um documento (ex.: PDF) é convertida como documento.
    if "application/pdf" in ctype or final_url.lower().endswith(".pdf"):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "download.pdf"
            path.write_bytes(resp.content)
            result = convert_document(path, "download.pdf")
        result["kind"] = "web"
        result["meta"].update({"url": final_url, "content_type": ctype})
        return result

    html = resp.text
    text = None
    try:
        text = trafilatura.extract(
            # Sem links: em páginas como a Wikipédia eles viram ruído e gastam tokens.
            html,
            url=final_url,
            output_format="markdown",
            include_links=False,
            include_tables=True,
            favor_recall=True,
        )
    except Exception:
        text = None
    if not text:
        text = trafilatura.extract(html, url=final_url, include_tables=True, favor_recall=True) or ""
    if not text.strip():
        raise ValueError("Não foi possível extrair texto da página (pode depender de JavaScript).")

    metadata = trafilatura.extract_metadata(html, default_url=final_url)
    return {
        "kind": "web",
        "segments": _split(text),
        "meta": {
            "url": final_url,
            "title": getattr(metadata, "title", None) if metadata else None,
            "content_type": ctype,
        },
    }
