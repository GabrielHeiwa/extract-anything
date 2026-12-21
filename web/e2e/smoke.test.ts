/**
 * Teste ponta a ponta: sobe a aplicação de verdade (build de produção do Next.js, worker e serviço
 * de ingestão em Python) e percorre o fluxo principal pela API e pelo navegador.
 *
 * Só o LLM é simulado (e2e/support/fake-openai.ts), para o resultado ser sempre o mesmo.
 * Pré-requisitos: `npm run build`, dependências do ingest (`uv sync`) e Chromium do Playwright.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { startFakeOpenAI, type FakeOpenAI, type Script } from "./support/fake-openai";
import { startSite, startStack, type Stack } from "./support/stack";

const CONTRATO = [
  "CONTRATO DE PRESTAÇÃO DE SERVIÇOS",
  "Contratada: Alfa Serviços Ltda.",
  "Data de assinatura: 01/03/2024.",
  "Valor total do contrato: R$ 12.500,00.",
  "Vigência: 24 meses.",
  "Em caso de rescisão antecipada, aplica-se multa de 20% sobre o saldo remanescente.",
].join("\n");

const PROPOSTA_PDF_TEXT = "Proposta comercial da Beta Tecnologia. Valor total: R$ 3.000,00.";

const SITE_HTML = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Relatório anual da Empresa Exemplo</title></head>
<body><nav><a href="/">Início</a></nav><article><h1>Relatório anual da Empresa Exemplo</h1>
<p>A Empresa Exemplo encerrou o ano com faturamento de R$ 3,2 milhões, alta de 18% sobre o ano anterior.
O crescimento veio principalmente dos contratos de manutenção, que passaram a representar metade da receita.</p>
<p>Para o próximo ano, a diretoria prevê abrir duas filiais no Nordeste e contratar quarenta pessoas.</p>
</article></body></html>`;

const SCRIPTS: Script[] = [
  {
    when: "CONTRATO DE PRESTAÇÃO",
    answers: {
      tipo_documento: { value: "contrato", quote: "CONTRATO DE PRESTAÇÃO DE SERVIÇOS" },
      empresa: { value: "Alfa Serviços Ltda.", quote: "Contratada: Alfa Serviços Ltda." },
      data_documento: { value: "2024-03-01", quote: "Data de assinatura: 01/03/2024." },
      valor_total: { value: 12500, quote: "Valor total do contrato: R$ 12.500,00." },
      vigencia_meses: { value: 24, quote: "Vigência: 24 meses." },
      tem_multa: { value: true, quote: "multa de 20% sobre o saldo remanescente" },
      multa: { value: { percentual: 20, base_calculo: "saldo remanescente" }, quote: "multa de 20% sobre o saldo remanescente" },
    },
  },
  {
    when: "Beta Tecnologia",
    answers: {
      tipo_documento: { value: "proposta", quote: "Proposta comercial da Beta Tecnologia" },
      empresa: { value: "Beta Tecnologia", quote: "Proposta comercial da Beta Tecnologia" },
      valor_total: { value: 3000, quote: "Valor total: R$ 3.000,00" },
    },
  },
  {
    when: "Empresa Exemplo",
    answers: {
      tipo_documento: { value: "outro", quote: "Relatório anual da Empresa Exemplo" },
      empresa: { value: "Empresa Exemplo", quote: "A Empresa Exemplo encerrou o ano" },
    },
  },
];

/** PDF mínimo válido com uma linha de texto (gerado aqui para não versionar binários). */
function pdf(text: string): Buffer {
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((obj, i) => {
    offsets.push(Buffer.byteLength(out, "latin1"));
    out += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

let llm: FakeOpenAI;
let site: Awaited<ReturnType<typeof startSite>>;
let stack: Stack;
let projectId: string;
const sources: Record<"contrato" | "proposta" | "site", string> = { contrato: "", proposta: "", site: "" };

async function call<T = any>(method: string, path: string, body?: unknown, expected = [200, 201]): Promise<T> {
  const init: RequestInit = { method };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { "content-type": "application/json" };
  }
  const res = await fetch(`${stack.web}${path}`, init);
  const text = await res.text();
  assert.ok(expected.includes(res.status), `${method} ${path} → ${res.status}: ${text}`);
  const type = res.headers.get("content-type") ?? "";
  return (type.includes("json") ? JSON.parse(text) : text) as T;
}

/** Espera o conteúdo ficar pronto e a execução mais recente terminar (ou falha com o erro dela). */
async function waitDone(sourceId: string, previousRuns = 0, timeoutMs = 300_000) {
  const deadline = Date.now() + timeoutMs;
  let last: any;
  while (Date.now() < deadline) {
    last = await call("GET", `/api/sources/${sourceId}`);
    if (last.source.status === "error") assert.fail(`normalização falhou: ${last.source.error}`);
    const run = last.runs[0];
    if (last.runs.length > previousRuns && run?.status === "error") assert.fail(`execução falhou: ${run.error}`);
    if (last.runs.length > previousRuns && run?.status === "done") {
      return call("GET", `/api/sources/${sourceId}?runId=${run.id}`);
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  assert.fail(`tempo esgotado esperando ${sourceId}: ${JSON.stringify(last?.source)} ${JSON.stringify(last?.runs?.[0])}`);
}

const byKey = (detail: any) => Object.fromEntries(detail.answers.map((a: any) => [a.question_key, a]));

before(async () => {
  llm = await startFakeOpenAI(SCRIPTS);
  site = await startSite({ "/relatorio.html": { type: "text/html; charset=utf-8", body: SITE_HTML } });
  stack = await startStack({ openaiUrl: llm.url });
});

after(async () => {
  await stack?.stop();
  await site?.close();
  await llm?.close();
});

test("health: ingestão no ar e OpenAI configurada", async () => {
  const health = await call("GET", "/api/health");
  assert.equal(health.ingest.ok, true, JSON.stringify(health.ingest));
  assert.equal(health.openai.configured, true);
});

test("cria projeto a partir do modelo com condicionais", async () => {
  const templates = await call<any[]>("GET", "/api/templates");
  assert.ok(templates.some((t) => t.id === "contratos"));
  const project = await call("POST", "/api/projects", { name: "E2E contratos", template: "contratos" });
  projectId = project.id;
  assert.ok(project.active_version_id, "projeto deveria nascer com a versão 1 ativa");
  const list = await call<any[]>("GET", "/api/projects");
  assert.ok(list.some((p) => p.id === projectId));
});

test("validações da API respondem 4xx em vez de quebrar", async () => {
  await call("POST", "/api/projects", { name: "" }, [400]);
  await call("GET", "/api/projects/nao-existe", undefined, [404]);
  await call("POST", `/api/projects/${projectId}/versions`, { schema: { type: "object", properties: {} } }, [400]);
  const form = new FormData();
  form.append("files", new Blob(["x"]), "planilha.xyz");
  const res = await call("POST", `/api/projects/${projectId}/sources`, form, [400]);
  assert.equal(res.rejected[0].reason, "formato não suportado");
});

test("envia arquivos (texto e PDF) e um site", async () => {
  const form = new FormData();
  form.append("files", new Blob([CONTRATO], { type: "text/plain" }), "contrato.txt");
  form.append("files", new Blob([new Uint8Array(pdf(PROPOSTA_PDF_TEXT))], { type: "application/pdf" }), "proposta.pdf");
  const files = await call("POST", `/api/projects/${projectId}/sources`, form);
  assert.equal(files.created.length, 2);
  sources.contrato = files.created.find((s: any) => s.name === "contrato.txt").id;
  sources.proposta = files.created.find((s: any) => s.name === "proposta.pdf").id;

  const urls = await call("POST", `/api/projects/${projectId}/sources`, { urls: [`${site.url}/relatorio.html`] });
  assert.equal(urls.created.length, 1);
  sources.site = urls.created[0].id;
});

test("contrato: normaliza, extrai em camadas e responde todas as perguntas", async () => {
  const detail = await waitDone(sources.contrato);
  assert.equal(detail.source.status, "ready");
  assert.equal(detail.normalization.segments[0].text, CONTRATO);
  const a = byKey(detail);
  for (const key of ["tipo_documento", "empresa", "data_documento", "valor_total", "vigencia_meses", "tem_multa", "multa"]) {
    assert.equal(a[key]?.status, "answered", `${key}: ${JSON.stringify(a[key])}`);
    assert.ok(["high", "medium", "low"].includes(a[key].confidence), `${key} sem confiança`);
    assert.equal(a[key].evidence[0]?.match, "exact", `${key}: evidência deveria ser encontrada no texto`);
  }
  assert.equal(a.valor_total.value, 12500);
  assert.deepEqual(a.multa.value, { percentual: 20, base_calculo: "saldo remanescente" });
  assert.equal(detail.run.stats.reused, 0);
  assert.equal(detail.run.stats.skipped, 0);
});

test("proposta (PDF via Docling): condições pulam as perguntas de contrato", async () => {
  const detail = await waitDone(sources.proposta);
  assert.match(detail.normalization.segments.map((s: any) => s.text).join("\n"), /Beta Tecnologia/);
  const a = byKey(detail);
  assert.equal(a.tipo_documento.value, "proposta");
  assert.equal(a.valor_total.value, 3000);
  assert.equal(a.data_documento.status, "not_found");
  for (const key of ["tem_multa", "vigencia_meses", "multa"]) assert.equal(a[key].status, "skipped", key);
});

test("site (trafilatura): página raspada e classificada como 'outro'", async () => {
  const detail = await waitDone(sources.site);
  assert.equal(detail.source.name, "Relatório anual da Empresa Exemplo");
  assert.doesNotMatch(detail.normalization.segments[0].text, /Início/);
  const a = byKey(detail);
  assert.equal(a.tipo_documento.value, "outro");
  for (const key of ["valor_total", "tem_multa", "vigencia_meses", "multa"]) assert.equal(a[key].status, "skipped", key);
});

test("dashboard e exportação CSV refletem as três fontes", async () => {
  const dash = await call("GET", `/api/projects/${projectId}/dashboard`);
  assert.ok(dash.totals, "dashboard sem totais");

  // Conteúdo enviado à mão nasce sem escopo: fica fora do CSV até uma pessoa decidir.
  const ids = [sources.contrato, sources.proposta, sources.site].sort();
  const semEscopo = await fetch(`${stack.web}/api/projects/${projectId}/export`);
  assert.equal(semEscopo.status, 200);
  assert.equal(semEscopo.headers.get("x-fora-sem-escopo"), "3");
  const soCabecalho = (await semEscopo.text()).replace(/^\uFEFF/, "").split("\r\n");
  assert.equal(soCabecalho.length, 1, soCabecalho.join("\n"));
  assert.match(soCabecalho[0], /^conteudo;tipo;escopo;/);
  const pendentes = await call<any[]>("GET", `/api/projects/${projectId}/pending-scope`);
  assert.deepEqual(pendentes.map((p) => p.source_id).sort(), ids);

  for (const id of ids) await call("POST", `/api/sources/${id}`, { action: "scope", escopo: { projeto: "demo" } }, [200]);
  await call("POST", `/api/sources/${sources.contrato}`, { action: "scope", escopo: { projeto: "outro" } }, [409]);

  const csv = await call<string>("GET", `/api/projects/${projectId}/export`);
  const lines = csv.replace(/^﻿/, "").split("\r\n");
  assert.equal(lines.length, 4, csv);
  assert.match(lines[0], /^conteudo;tipo;/);
  assert.ok(lines.some((l) => l.startsWith("contrato.txt;document;") && l.includes("12500")), csv);
  assert.deepEqual(lines.slice(1).map((l) => l.split(";")[2]), ["projeto=demo", "projeto=demo", "projeto=demo"], csv);
});

test("revisão humana sobrevive a uma nova versão; só a pergunta alterada vai ao LLM", async () => {
  const before = await waitDone(sources.contrato);
  await call("PUT", `/api/runs/${before.run.id}/answers`, { values: { vigencia_meses: 36 } });
  await call("PUT", `/api/runs/${before.run.id}/answers`, { values: { nao_existe: 1 } }, [400]);

  const versions = await call<any[]>("GET", `/api/projects/${projectId}/versions`);
  const schema = structuredClone(versions[0].schema);
  schema.properties.empresa.description = "Qual é a razão social da empresa contratada?";
  const diff = await call("POST", `/api/projects/${projectId}/versions/diff`, { schema });
  assert.ok(diff.diff.some((d: any) => d.key === "empresa" && d.kind === "changed"), JSON.stringify(diff));

  const created = await call("POST", `/api/projects/${projectId}/versions`, { schema, notes: "e2e", activate: true });
  const estimate = await call("GET", `/api/projects/${projectId}/reprocess?versionId=${created.version.id}&mode=incremental`);
  assert.equal(estimate.sources, 3);

  const callsBefore = llm.calls.length;
  const res = await call("POST", `/api/projects/${projectId}/reprocess`, { versionId: created.version.id, mode: "incremental" });
  assert.equal(res.scheduled, 3);

  const detail = await waitDone(sources.contrato, before.runs.length);
  assert.equal(detail.version.id, created.version.id);
  const a = byKey(detail);
  assert.equal(a.vigencia_meses.value, 36, "a revisão humana deveria ser reaproveitada");
  assert.equal(a.vigencia_meses.reviewed, true);
  assert.equal(detail.run.stats.asked, 1, JSON.stringify(detail.run.stats));
  assert.equal(detail.run.stats.reused, 6, JSON.stringify(detail.run.stats));

  await waitDone(sources.proposta, 1);
  await waitDone(sources.site, 1);
  const askedKeys = llm.calls.slice(callsBefore).flatMap((c) => c.keys);
  assert.deepEqual([...new Set(askedKeys)], ["empresa"], "só a pergunta alterada deveria ir ao LLM");
});

test("telas carregam no navegador sem erros", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const problems: string[] = [];
    page.on("pageerror", (err) => problems.push(`pageerror: ${err.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") problems.push(`console: ${msg.text()}`);
    });
    page.on("response", (res) => {
      if (res.status() >= 500) problems.push(`${res.status()} em ${res.url()}`);
    });

    const pages = [
      "/",
      `/projects/${projectId}`,
      `/projects/${projectId}/questionnaire`,
      `/projects/${projectId}/dashboard`,
      `/projects/${projectId}/sources/${sources.contrato}`,
      `/projects/${projectId}/sources/${sources.site}`,
    ];
    for (const path of pages) {
      const res = await page.goto(`${stack.web}${path}`, { waitUntil: "networkidle" });
      assert.equal(res?.status(), 200, path);
      await page.waitForFunction(() => !document.body.innerText.includes("Carregando"), null, { timeout: 15_000 });
      // O Next.js tem o próprio role=alert (anúncio de rota para leitores de tela): fica de fora.
      const alerts = await page.locator('[role="alert"]:not(#__next-route-announcer__)').allInnerTexts();
      assert.deepEqual(alerts, [], `${path} mostrou erro na tela`);
    }
    assert.deepEqual(problems, []);

    // A tela do conteúdo mostra as respostas extraídas.
    await page.goto(`${stack.web}/projects/${projectId}/sources/${sources.contrato}`, { waitUntil: "networkidle" });
    await page.getByText("Alfa Serviços Ltda.").first().waitFor();
  } finally {
    await browser.close();
  }
});

test("exclusões limpam conteúdo e projeto", async () => {
  await call("DELETE", `/api/sources/${sources.site}`);
  await call("GET", `/api/sources/${sources.site}`, undefined, [404]);
  await call("DELETE", `/api/projects/${projectId}`);
  await call("GET", `/api/projects/${projectId}`, undefined, [404]);
});

test("nenhum processo registrou erro inesperado", () => {
  const worker = stack.procs.find((p) => p.name === "worker")!.output();
  assert.doesNotMatch(worker, /falhou/, worker);
  const web = stack.procs.find((p) => p.name === "web")!.output();
  assert.doesNotMatch(web, /\b(Error|TypeError|ReferenceError)\b/, web);
  for (const p of stack.procs) assert.equal(p.child.exitCode, null, `${p.name} terminou antes da hora:\n${p.output()}`);
});
