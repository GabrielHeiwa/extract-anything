"""Testes ponta a ponta do serviço de ingestão: cada tipo de conteúdo passa pelo conversor real."""

from __future__ import annotations

from fastapi.testclient import TestClient

from . import fixtures
from .conftest import wait_job


def _upload(client: TestClient, name: str, data: bytes, kind: str) -> dict:
    res = client.post("/jobs/file", data={"kind": kind}, files={"file": (name, data)})
    assert res.status_code == 200, res.text
    return wait_job(client, res.json()["id"])


def _assert_contract(result: dict, kind: str) -> None:
    """Contrato consumido pelo web (lib/ingest.ts): {kind, segments: [{loc, text}], meta}."""
    assert result["kind"] == kind
    assert isinstance(result["segments"], list)
    for seg in result["segments"]:
        assert set(seg) == {"loc", "text"}
        assert isinstance(seg["loc"], str) and seg["loc"]
        assert isinstance(seg["text"], str)
    assert isinstance(result["meta"], dict)
    assert isinstance(result["meta"]["processing_seconds"], float | int)


def _text(result: dict) -> str:
    return "\n".join(s["text"] for s in result["segments"])


def test_health(client: TestClient) -> None:
    res = client.get("/health")
    assert res.status_code == 200
    body = res.json()
    assert body["ok"] is True
    assert isinstance(body["cuda"], bool)


def test_texto_simples(client: TestClient) -> None:
    job = _upload(client, "notas.txt", b"Linha um\nValor: 42", "document")
    assert job["status"] == "done", job
    _assert_contract(job["result"], "document")
    assert job["result"]["segments"] == [{"loc": "documento", "text": "Linha um\nValor: 42"}]


def test_pdf_com_docling(client: TestClient) -> None:
    job = _upload(client, "contrato.pdf", fixtures.pdf_bytes(fixtures.PDF_TEXT), "document")
    assert job["status"] == "done", job
    result = job["result"]
    _assert_contract(result, "document")
    assert result["meta"]["converter"] == "docling"
    assert result["meta"]["pages"] == 1
    assert result["segments"][0]["loc"] == "página 1"
    assert "12.500,00" in _text(result)


def test_docx_com_docling(client: TestClient) -> None:
    data = fixtures.docx_bytes(["Ata da reunião", "Ficou decidido contratar a empresa Alfa por 24 meses."])
    job = _upload(client, "ata.docx", data, "document")
    assert job["status"] == "done", job
    _assert_contract(job["result"], "document")
    assert "empresa Alfa" in _text(job["result"])


def test_audio_com_whisper(client: TestClient) -> None:
    job = _upload(client, "tom.wav", fixtures.wav_bytes(), "audio")
    assert job["status"] == "done", job
    result = job["result"]
    _assert_contract(result, "audio")
    assert result["meta"]["duration_seconds"] == 2.0
    assert result["meta"]["model"] == "tiny"


def test_video_com_whisper(client: TestClient) -> None:
    job = _upload(client, "clipe.mp4", fixtures.mp4_bytes(), "video")
    assert job["status"] == "done", job
    result = job["result"]
    _assert_contract(result, "video")
    assert 1.5 <= result["meta"]["duration_seconds"] <= 2.5


def test_site_html(client: TestClient, site: str) -> None:
    res = client.post("/jobs/url", json={"url": f"{site}/artigo.html"})
    assert res.status_code == 200, res.text
    job = wait_job(client, res.json()["id"])
    assert job["status"] == "done", job
    result = job["result"]
    _assert_contract(result, "web")
    assert result["segments"][0]["loc"] == "trecho 1"
    assert "R$ 3,2 milhões" in _text(result)
    assert "Início" not in _text(result), "menu de navegação não deveria entrar no texto"
    assert result["meta"]["title"] == "Relatório anual da Empresa Exemplo"


def test_site_que_aponta_para_pdf(client: TestClient, site: str) -> None:
    res = client.post("/jobs/url", json={"url": f"{site}/relatorio.pdf"})
    job = wait_job(client, res.json()["id"])
    assert job["status"] == "done", job
    _assert_contract(job["result"], "web")
    assert "12.500,00" in _text(job["result"])


def test_site_sem_texto_vira_erro(client: TestClient, site: str) -> None:
    res = client.post("/jobs/url", json={"url": f"{site}/vazia.html"})
    job = wait_job(client, res.json()["id"])
    assert job["status"] == "error"
    assert "ValueError" in job["error"]


def test_arquivo_corrompido_vira_erro_e_nao_derruba_o_servico(client: TestClient) -> None:
    job = _upload(client, "quebrado.pdf", b"isto nao e um pdf", "document")
    assert job["status"] == "error"
    assert client.get("/health").status_code == 200


def test_validacoes(client: TestClient) -> None:
    res = client.post("/jobs/file", data={"kind": "planilha"}, files={"file": ("a.txt", b"x")})
    assert res.status_code == 400
    assert client.post("/jobs/url", json={"url": "ftp://exemplo.com"}).status_code == 400
    assert client.get("/jobs/nao-existe").status_code == 404


def test_resultado_e_entregue_uma_unica_vez(client: TestClient) -> None:
    res = client.post("/jobs/file", data={"kind": "document"}, files={"file": ("a.txt", b"oi")})
    job_id = res.json()["id"]
    assert wait_job(client, job_id)["status"] == "done"
    assert client.get(f"/jobs/{job_id}").status_code == 404
