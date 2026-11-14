"""Configuração dos testes do serviço de ingestão.

Os testes rodam o serviço de verdade (Docling, trafilatura, faster-whisper), sem mocks,
mas com o menor modelo do Whisper em CPU para caber em qualquer máquina de CI.
As variáveis precisam ser definidas antes de importar `app`, que as lê na importação.
"""

from __future__ import annotations

import functools
import http.server
import os
import threading
import time
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from . import fixtures

os.environ.setdefault("WHISPER_MODEL", "tiny")
os.environ.setdefault("WHISPER_DEVICE", "cpu")
os.environ.setdefault("WHISPER_COMPUTE", "int8")


@pytest.fixture(scope="session")
def client() -> Iterator[TestClient]:
    from app.main import app  # depois das variáveis acima

    with TestClient(app) as c:
        yield c


def wait_job(client: TestClient, job_id: str, timeout: float = 600) -> dict:
    """Consulta o job até terminar (o serviço processa em uma thread separada)."""
    deadline = time.time() + timeout
    while time.time() < deadline:
        res = client.get(f"/jobs/{job_id}")
        assert res.status_code == 200, res.text
        job = res.json()
        if job["status"] in ("done", "error"):
            return job
        time.sleep(0.2)
    raise AssertionError(f"job {job_id} não terminou em {timeout}s")


@pytest.fixture(scope="session")
def site(tmp_path_factory: pytest.TempPathFactory) -> Iterator[str]:
    """Servidor HTTP local com uma página HTML e um PDF, para testar o scraping sem internet."""
    root = tmp_path_factory.mktemp("site")
    (root / "artigo.html").write_text(fixtures.HTML_PAGE, encoding="utf-8")
    (root / "relatorio.pdf").write_bytes(fixtures.pdf_bytes(fixtures.PDF_TEXT))
    (root / "vazia.html").write_text("<html><body></body></html>", encoding="utf-8")
    handler = functools.partial(_QuietHandler, directory=str(root))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{server.server_address[1]}"
    server.shutdown()


class _QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format: str, *args: object) -> None:
        pass


@pytest.fixture
def tmp_file(tmp_path: Path):
    def make(name: str, data: bytes) -> Path:
        path = tmp_path / name
        path.write_bytes(data)
        return path

    return make
