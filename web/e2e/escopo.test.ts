/**
 * Teste ponta a ponta do escopo: um conteúdo enviado à mão nasce sem escopo, fica fora do CSV,
 * aparece em "Precisam de escopo" e só entra na exportação depois que uma pessoa decide o escopo
 * na tela. Roda no computador (tabela) e no celular (lista).
 *
 * Mesma pilha real do smoke (Next.js de produção, worker e ingestão); só o LLM é simulado.
 * Dados fictícios: "cliente=acme", "projeto=demo".
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import { startFakeOpenAI, type FakeOpenAI } from "./support/fake-openai";
import { startStack, type Stack } from "./support/stack";

const NOTA = ["CONTRATO DE PRESTAÇÃO DE SERVIÇOS", "Contratada: Acme Demonstração Ltda.", "Valor total do contrato: R$ 900,00."].join("\n");
const RECIBO = ["RECIBO DE DEMONSTRAÇÃO", "Recebemos da Demo Comércio Ltda. o valor de R$ 50,00."].join("\n");

let llm: FakeOpenAI;
let stack: Stack;
let browser: Browser;
let projectId: string;
const fontes: Record<"nota" | "recibo", string> = { nota: "", recibo: "" };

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

/** O CSV do projeto (sem BOM, em linhas) e quantos itens ficaram fora por falta de escopo. */
async function exportar() {
  const res = await fetch(`${stack.web}/api/projects/${projectId}/export`);
  assert.equal(res.status, 200);
  const linhas = (await res.text()).replace(/^\uFEFF/, "").split("\r\n");
  return { linhas, fora: Number(res.headers.get("x-fora-sem-escopo")) };
}

async function esperarPronto(sourceId: string, timeoutMs = 300_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const d = await call("GET", `/api/sources/${sourceId}`);
    if (d.source.status === "error") assert.fail(`normalização falhou: ${d.source.error}`);
    if (d.runs[0]?.status === "error") assert.fail(`execução falhou: ${d.runs[0].error}`);
    if (d.runs[0]?.status === "done") return;
    await new Promise((r) => setTimeout(r, 500));
  }
  assert.fail(`tempo esgotado esperando ${sourceId}`);
}

/** Abre uma página que registra erros de JavaScript, do console e respostas 5xx. */
async function novaPagina(viewport: { width: number; height: number }) {
  const page = await browser.newPage({ viewport });
  const problemas: string[] = [];
  page.on("pageerror", (err) => problemas.push(`pageerror: ${err.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error") problemas.push(`console: ${msg.text()}`);
  });
  page.on("response", (res) => {
    if (res.status() >= 500) problemas.push(`${res.status()} em ${res.url()}`);
  });
  return { page, problemas };
}

/** Decide o escopo de um item pela tela: recusa um texto inválido e aplica um válido. */
async function decidirNaTela(page: Page, titulo: string) {
  const secao = page.locator("#precisam-de-escopo");
  const form = secao.getByRole("form", { name: `Decidir o escopo de ${titulo}` });
  const campo = form.getByLabel(`Escopo de ${titulo}`);
  const botao = form.getByRole("button", { name: "Aplicar escopo" });

  await campo.fill("acme");
  assert.equal(await campo.getAttribute("aria-invalid"), "true", "texto sem chave=valor deveria ser recusado");
  assert.equal(await botao.isDisabled(), true);

  await campo.fill("cliente=acme, projeto=demo");
  assert.equal(await campo.getAttribute("aria-invalid"), "false");
  await botao.click();
  await secao.getByRole("status").filter({ hasText: `Escopo aplicado a “${titulo}”` }).waitFor();
  await form.waitFor({ state: "detached" });
}

before(async () => {
  llm = await startFakeOpenAI([
    { when: "Acme Demonstração", answers: { tipo_documento: { value: "contrato", quote: "CONTRATO DE PRESTAÇÃO DE SERVIÇOS" } } },
    { when: "RECIBO DE DEMONSTRAÇÃO", answers: { tipo_documento: { value: "outro", quote: "RECIBO DE DEMONSTRAÇÃO" } } },
  ]);
  stack = await startStack({ openaiUrl: llm.url });
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  await stack?.stop();
  await llm?.close();
});

test("conteúdo enviado à mão nasce sem escopo, fica fora do CSV e aparece nos pendentes", async () => {
  const project = await call("POST", "/api/projects", { name: "E2E escopo", template: "contratos" });
  projectId = project.id;
  const form = new FormData();
  form.append("files", new Blob([NOTA], { type: "text/plain" }), "nota-demo.txt");
  form.append("files", new Blob([RECIBO], { type: "text/plain" }), "recibo-demo.txt");
  const res = await call("POST", `/api/projects/${projectId}/sources`, form);
  fontes.nota = res.created.find((s: any) => s.name === "nota-demo.txt").id;
  fontes.recibo = res.created.find((s: any) => s.name === "recibo-demo.txt").id;
  await esperarPronto(fontes.nota);
  await esperarPronto(fontes.recibo);

  const { linhas, fora } = await exportar();
  assert.deepEqual(linhas.slice(1), [], "nada sem escopo deveria sair no CSV");
  assert.match(linhas[0], /^conteudo;tipo;escopo;/);
  assert.equal(fora, 2);

  const pendentes = await call<any[]>("GET", `/api/projects/${projectId}/pending-scope`);
  assert.deepEqual(pendentes.map((p) => [p.titulo, p.enviado_a_mao]).sort(), [
    ["nota-demo.txt", true],
    ["recibo-demo.txt", true],
  ]);
  assert.ok(pendentes.every((p) => /enviado à mão/.test(p.motivo)), JSON.stringify(pendentes));
});

test("computador: o aviso do painel leva aos pendentes e a decisão manual libera o item", async () => {
  const { page, problemas } = await novaPagina({ width: 1440, height: 900 });
  try {
    await page.goto(`${stack.web}/projects/${projectId}/dashboard`, { waitUntil: "networkidle" });
    const aviso = page.locator("#aviso-sem-escopo");
    await aviso.getByText("2 conteúdos sem escopo ficam fora").waitFor();
    await aviso.getByRole("link", { name: "Decidir o escopo" }).click();
    await page.waitForURL(/\/connections#precisam-de-escopo$/);

    const secao = page.locator("#precisam-de-escopo");
    await secao.getByRole("table").waitFor();
    const linha = secao.getByRole("row").filter({ hasText: "nota-demo.txt" });
    await linha.getByText("enviado à mão").first().waitFor();
    assert.equal(await secao.getByRole("columnheader", { name: "Recebido" }).count(), 1);

    await decidirNaTela(page, "nota-demo.txt");
    assert.equal(await secao.getByRole("row").filter({ hasText: "recibo-demo.txt" }).count(), 1, "o outro item continua pendente");
    assert.deepEqual(problemas, []);
  } finally {
    await page.close();
  }

  const { linhas, fora } = await exportar();
  assert.equal(fora, 1);
  assert.equal(linhas.length, 2, linhas.join("\n"));
  assert.ok(linhas[1].startsWith("nota-demo.txt;document;cliente=acme, projeto=demo;"), linhas[1]);
  // A decisão vale uma vez: o item já resolvido não aceita outra.
  await call("POST", `/api/sources/${fontes.nota}`, { action: "scope", escopo: { cliente: "outro" } }, [409]);
});

test("celular: o item restante é decidido na lista e a seção fica vazia", async () => {
  const { page, problemas } = await novaPagina({ width: 390, height: 844 });
  try {
    await page.goto(`${stack.web}/projects/${projectId}/connections#precisam-de-escopo`, { waitUntil: "networkidle" });
    const secao = page.locator("#precisam-de-escopo");
    const item = secao.getByRole("listitem").filter({ hasText: "recibo-demo.txt" });
    await item.getByText(/enviado à mão · recebido/).waitFor();
    assert.equal(await secao.getByRole("table").count(), 0, "no celular a lista substitui a tabela");

    await decidirNaTela(page, "recibo-demo.txt");
    await secao.getByText("Nenhum item esperando escopo.").waitFor();
    assert.deepEqual(problemas, []);
  } finally {
    await page.close();
  }

  const { linhas, fora } = await exportar();
  assert.equal(fora, 0);
  assert.equal(linhas.length, 3, linhas.join("\n"));
  assert.deepEqual(await call("GET", `/api/projects/${projectId}/pending-scope`), []);
});

test("nenhum processo registrou erro inesperado", () => {
  const web = stack.procs.find((p) => p.name === "web")!.output();
  assert.doesNotMatch(web, /\b(Error|TypeError|ReferenceError)\b/, web);
  for (const p of stack.procs) assert.equal(p.child.exitCode, null, `${p.name} terminou antes da hora:\n${p.output()}`);
});
