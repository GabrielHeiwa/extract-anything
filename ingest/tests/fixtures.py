"""Gera arquivos de teste em tempo de execução (nada binário versionado no git)."""

from __future__ import annotations

import io
import math
import struct
import wave
from typing import cast

PDF_TEXT = "Contrato de prestacao de servicos. Valor total: R$ 12.500,00."

HTML_PAGE = """<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><title>Relatório anual da Empresa Exemplo</title></head>
<body>
<nav><a href="/">Início</a> <a href="/sobre">Sobre</a></nav>
<article>
<h1>Relatório anual da Empresa Exemplo</h1>
<p>A Empresa Exemplo encerrou o ano com faturamento de R$ 3,2 milhões, alta de 18% sobre o ano anterior.
O crescimento veio principalmente dos contratos de manutenção, que passaram a representar metade da receita.</p>
<p>Para o próximo ano, a diretoria prevê abrir duas filiais no Nordeste e contratar quarenta pessoas.
O plano de investimentos soma R$ 800 mil, financiados com caixa próprio.</p>
<p>Os riscos apontados no relatório incluem a concentração de clientes e a variação do preço dos insumos,
que subiu acima da inflação nos últimos dois trimestres.</p>
</article>
<footer>© Empresa Exemplo</footer>
</body></html>
"""


def pdf_bytes(text: str) -> bytes:
    """PDF mínimo válido (uma página, uma linha de texto em Helvetica), com xref correto."""
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R "
        b"/Resources << /Font << /F1 5 0 R >> >> >>",
        None,  # conteúdo, preenchido abaixo
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    stream = f"BT /F1 12 Tf 72 720 Td ({text}) Tj ET".encode("latin-1")
    objects[3] = b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream"

    out = io.BytesIO()
    out.write(b"%PDF-1.4\n")
    offsets = []
    for i, obj in enumerate(objects, start=1):
        offsets.append(out.tell())
        out.write(b"%d 0 obj\n" % i + obj + b"\nendobj\n")
    xref = out.tell()
    out.write(b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1))
    for off in offsets:
        out.write(b"%010d 00000 n \n" % off)
    out.write(b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objects) + 1, xref))
    return out.getvalue()


def docx_bytes(paragraphs: list[str]) -> bytes:
    from docx import Document  # python-docx, dependência do Docling

    doc = Document()
    for p in paragraphs:
        doc.add_paragraph(p)
    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


def wav_bytes(seconds: float = 2.0, rate: int = 16000) -> bytes:
    """Tom de 440 Hz. Não tem fala: o objetivo é exercitar decodificação e modelo, não o texto."""
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        frames = (
            struct.pack("<h", int(8000 * math.sin(2 * math.pi * 440 * i / rate))) for i in range(int(seconds * rate))
        )
        w.writeframes(b"".join(frames))
    return buf.getvalue()


def mp4_bytes(seconds: float = 2.0) -> bytes:
    """Vídeo MP4 curto (H.264 + AAC) gerado com PyAV, para testar a extração de áudio de vídeo."""
    import av
    import numpy as np
    from av.audio.stream import AudioStream
    from av.video.stream import VideoStream

    buf = io.BytesIO()
    with av.open(buf, mode="w", format="mp4") as container:
        vstream = cast(VideoStream, container.add_stream("libx264", rate=10))
        vstream.width, vstream.height, vstream.pix_fmt = 64, 64, "yuv420p"
        astream = cast(AudioStream, container.add_stream("aac", rate=16000))
        astream.layout = "mono"

        for i in range(int(seconds * 10)):
            img = np.full((64, 64, 3), (i * 10) % 255, dtype=np.uint8)
            for packet in vstream.encode(av.VideoFrame.from_ndarray(img, format="rgb24")):
                container.mux(packet)
        for packet in vstream.encode():
            container.mux(packet)

        rate, samples_per_frame = 16000, 1024
        total = int(seconds * rate)
        for start in range(0, total, samples_per_frame):
            n = min(samples_per_frame, total - start)
            t = (np.arange(start, start + n) / rate).astype(np.float32)
            data = (0.3 * np.sin(2 * np.pi * 440 * t)).astype(np.float32).reshape(1, -1)
            frame = av.AudioFrame.from_ndarray(data, format="fltp", layout="mono")
            frame.sample_rate = rate
            frame.pts = start
            for packet in astream.encode(frame):
                container.mux(packet)
        for packet in astream.encode():
            container.mux(packet)
    return buf.getvalue()
