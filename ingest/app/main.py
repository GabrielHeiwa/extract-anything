"""Serviço de ingestão: recebe arquivos/URLs e devolve texto segmentado com localização.

Contrato de saída (para todos os tipos):
    {"kind": "document|audio|video|web",
     "segments": [{"loc": "página 3" | "00:01:00–00:01:30" | "trecho 2", "text": "..."}],
     "meta": {...}}

As conversões rodam em uma fila de um único worker (GPU/Docling são pesados) e o
cliente consulta o resultado por polling em GET /jobs/{id}.
"""

from __future__ import annotations

import logging
import shutil
import tempfile
import time
import traceback
import uuid
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from pydantic import BaseModel

from . import transcribe
from .documents import convert_document
from .web import scrape

logging.basicConfig(level=logging.INFO)
log = logging.getLogger("ingest")

app = FastAPI(title="extract-anything ingest")
executor = ThreadPoolExecutor(max_workers=1)
JOBS: dict[str, dict] = {}
JOB_TTL_SECONDS = 6 * 3600
KINDS = {"document", "audio", "video"}


def _cleanup() -> None:
    now = time.time()
    for job_id in [k for k, v in JOBS.items() if now - v["created"] > JOB_TTL_SECONDS]:
        JOBS.pop(job_id, None)


def _submit(fn: Callable[[], dict], cleanup_dir: str | None = None) -> str:
    _cleanup()
    job_id = uuid.uuid4().hex
    JOBS[job_id] = {"status": "queued", "created": time.time()}

    def run() -> None:
        JOBS[job_id]["status"] = "running"
        started = time.time()
        try:
            result = fn()
            result.setdefault("meta", {})["processing_seconds"] = round(time.time() - started, 1)
            JOBS[job_id].update(status="done", result=result)
        except Exception as exc:
            log.error("job %s falhou: %s", job_id, traceback.format_exc())
            JOBS[job_id].update(status="error", error=f"{type(exc).__name__}: {exc}")
        finally:
            if cleanup_dir:
                shutil.rmtree(cleanup_dir, ignore_errors=True)

    executor.submit(run)
    return job_id


@app.get("/health")
def health() -> dict:
    info: dict = {"ok": True, "whisper": transcribe.model_info()}
    try:
        import torch

        info["cuda"] = torch.cuda.is_available()
        if info["cuda"]:
            info["gpu"] = torch.cuda.get_device_name(0)
    except Exception as exc:
        info["cuda"] = False
        info["cuda_error"] = str(exc)
    return info


@app.post("/jobs/file")
async def create_file_job(file: UploadFile = File(...), kind: str = Form(...)) -> dict:
    if kind not in KINDS:
        raise HTTPException(400, f"kind inválido: {kind}")
    tmpdir = tempfile.mkdtemp(prefix="ingest-")
    filename = Path(file.filename or "upload.bin").name
    path = Path(tmpdir) / filename
    with path.open("wb") as fh:
        shutil.copyfileobj(file.file, fh)

    if kind == "document":
        fn = lambda: convert_document(path, filename)  # noqa: E731
    else:
        fn = lambda: transcribe.transcribe(path, kind)  # noqa: E731
    return {"id": _submit(fn, cleanup_dir=tmpdir)}


class UrlJob(BaseModel):
    url: str


@app.post("/jobs/url")
def create_url_job(body: UrlJob) -> dict:
    if not body.url.startswith(("http://", "https://")):
        raise HTTPException(400, "URL precisa começar com http:// ou https://")
    return {"id": _submit(lambda: scrape(body.url))}


@app.get("/jobs/{job_id}")
def get_job(job_id: str) -> dict:
    job = JOBS.get(job_id)
    if job is None:
        raise HTTPException(404, "job não encontrado (o serviço pode ter reiniciado)")
    out = {k: v for k, v in job.items() if k != "created"}
    if job["status"] in ("done", "error"):
        JOBS.pop(job_id, None)  # entregue uma única vez
    return out
