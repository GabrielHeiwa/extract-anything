"""Transcrição de áudio e vídeo com faster-whisper (GPU quando disponível).

O áudio de arquivos de vídeo é decodificado diretamente pelo PyAV (que já traz as
bibliotecas do FFmpeg), então não é preciso ter o binário `ffmpeg` instalado.
"""

from __future__ import annotations

import logging
import os
import threading
from pathlib import Path

from . import cuda_libs

log = logging.getLogger(__name__)

WHISPER_MODEL = os.getenv("WHISPER_MODEL", "large-v3-turbo")
WHISPER_DEVICE = os.getenv("WHISPER_DEVICE", "cuda")
WHISPER_COMPUTE = os.getenv("WHISPER_COMPUTE", "float16")
WHISPER_LANGUAGE = os.getenv("WHISPER_LANGUAGE") or None
SEGMENT_SECONDS = float(os.getenv("TRANSCRIPT_SEGMENT_SECONDS", "30"))

_model = None
_model_info: dict = {}
_lock = threading.Lock()


def _load_model():
    global _model, _model_info
    with _lock:
        if _model is not None:
            return _model
        cuda_libs.preload()
        from faster_whisper import WhisperModel

        try:
            _model = WhisperModel(WHISPER_MODEL, device=WHISPER_DEVICE, compute_type=WHISPER_COMPUTE)
            _model_info = {"model": WHISPER_MODEL, "device": WHISPER_DEVICE, "compute_type": WHISPER_COMPUTE}
        except Exception as exc:  # GPU indisponível ou biblioteca CUDA faltando
            log.warning("Whisper na GPU falhou (%s); usando CPU int8", exc)
            _model = WhisperModel(WHISPER_MODEL, device="cpu", compute_type="int8")
            _model_info = {"model": WHISPER_MODEL, "device": "cpu", "compute_type": "int8", "gpu_error": str(exc)}
        return _model


def model_info() -> dict:
    return dict(_model_info) or {"model": WHISPER_MODEL, "loaded": False}


def _fmt(seconds: float) -> str:
    s = int(seconds)
    return f"{s // 3600:02d}:{(s % 3600) // 60:02d}:{s % 60:02d}"


def transcribe(path: Path, kind: str) -> dict:
    model = _load_model()
    segments_iter, info = model.transcribe(
        str(path),
        language=WHISPER_LANGUAGE,
        vad_filter=True,
        beam_size=5,
    )

    segments: list[dict] = []
    window_start: float | None = None
    window_end = 0.0
    buf: list[str] = []
    for seg in segments_iter:
        if window_start is None:
            window_start = seg.start
        buf.append(seg.text.strip())
        window_end = seg.end
        if seg.end - window_start >= SEGMENT_SECONDS:
            segments.append({"loc": f"{_fmt(window_start)}–{_fmt(window_end)}", "text": " ".join(buf)})
            buf, window_start = [], None
    if buf and window_start is not None:
        segments.append({"loc": f"{_fmt(window_start)}–{_fmt(window_end)}", "text": " ".join(buf)})

    return {
        "kind": kind,
        "segments": segments,
        "meta": {
            "duration_seconds": round(info.duration, 1),
            "language": info.language,
            "language_probability": round(info.language_probability, 3),
            **model_info(),
        },
    }
