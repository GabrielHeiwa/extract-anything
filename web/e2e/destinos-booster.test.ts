/**
 * Teste ponta a ponta do destino Booster Reports: cria o destino "Vendas com subtotais" pela tela, confere o
 * mapa sugerido (nomes e sinônimos do Booster), decide o escopo de dois conteúdos e baixa um arquivo por escopo.
 * O do escopo público sai com os nomes da lista proibida trocados.
 *
 * Mesma pilha real do smoke; só o LLM é simulado. Dados fictícios. Com E2E_SHOTS_DIR, salva as capturas da tela.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import { startFakeOpenAI, type FakeOpenAI } from "./support/fake-openai";
import { startStack, type Stack } from "./support/stack";

const SCHEMA_VENDAS = {
  title: "Vendas do relatório",
  description: "Vendas citadas no relatório comercial.",
  type: "object",
  properties: {
    vendas: {
      type: "array",
      title: "Vendas",
      description: "Uma linha por venda.",
      items: {
        type: "object",
        properties: {
          vendedor: { type: "string", title: "Vendedor" },
          data: { type: "string", title: "Data", format: "date" },
          cliente: { type: "string", title: "Cliente" },
          produto: { type: "string", title: "Produto" },
          regiao: { type: "string", title: "Região" },
          qtd: { type: "number", title: "Quantidade vendida" },
          valor_total: { type: "number", title: "Valor total" },
        },
      },
    },
  },
};

const NORTE = "RELATÓRIO COMERCIAL NORTE (DEMO)";
const SUL = "RELATÓRIO COMERCIAL SUL (DEMO)";
const venda = (vendedor: string, cliente: string, produto: string, regiao: string, qtd: number, valor_total: number) => ({
  vendedor,
  data: "2026-03-02",
  cliente,
  produto,
  regiao,
  qtd,
  valor_total,
});

const SHOTS = process.env.E2E_SHOTS_DIR;
let llm: FakeOpenAI;
let stack: Stack;
let browser: Browser;
let projectId: string;
let pasta: string;
const fontes: Record<string, string> = {};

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
  return JSON.parse(text) as T;
}

async function novaPagina(viewport: { width: number; height: number }) {
  const page = await browser.newPage({ viewport, acceptDownloads: true });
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

async function baixar(page: Page, rotulo: string) {
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: rotulo }).click()]);
  const caminho = join(pasta, download.suggestedFilename());
  await download.saveAs(caminho);
  return { nome: download.suggestedFilename(), bytes: readFileSync(caminho) };
}

before(async () => {
  pasta = mkdtempSync(join(tmpdir(), "e2e-booster-"));
  const lista = join(pasta, "nomes.txt");
  writeFileSync(lista, "Fulano Demo\nAcme Ltda => o cliente\n");
  llm = await startFakeOpenAI([
    {
      when: NORTE,
      answers: {
        vendas: {
          value: [venda("Ana Exemplo", "Mercado Central", "Café 500 g", "Norte", 12, 215.4), venda("Bruno Modelo", "Padaria Aurora", "Açúcar 1 kg", "Norte", 30, 147)],
          quote: NORTE,
        },
      },
    },
    { when: SUL, answers: { vendas: { value: [venda("Fulano Demo", "Acme Ltda", "Azeite 500 ml", "Sul", 4, 99.9)], quote: SUL } } },
  ]);
  stack = await startStack({ openaiUrl: llm.url, env: { GALILEU_NOMES_PROIBIDOS_FILE: lista } });
  browser = await chromium.launch();

  projectId = (await call("POST", "/api/projects", { name: "E2E Booster", schema: SCHEMA_VENDAS })).id;
  for (const [arquivo, texto] of [
    ["vendas-norte.txt", `${NORTE}\nVendas de março na região norte.`],
    ["vendas-sul.txt", `${SUL}\nVendas de março na região sul.`],
  ]) {
    const form = new FormData();
    form.append("files", new Blob([texto], { type: "text/plain" }), arquivo);
    fontes[arquivo] = (await call("POST", `/api/projects/${projectId}/sources`, form)).created[0].id;
  }
  const deadline = Date.now() + 300_000;
  for (const id of Object.values(fontes)) {
    for (;;) {
      const d = await call("GET", `/api/sources/${id}`);
      if (d.runs[0]?.status === "done") break;
      if (d.source.status === "error" || d.runs[0]?.status === "error" || Date.now() > deadline) assert.fail(JSON.stringify(d));
      await new Promise((r) => setTimeout(r, 500));
    }
  }
});

after(async () => {
  await browser?.close();
  await stack?.stop();
  await llm?.close();
  if (pasta) rmSync(pasta, { recursive: true, force: true });
});

test("computador: cria o destino do Booster, confere o mapa e baixa um arquivo por escopo", async () => {
  const { page, problemas } = await novaPagina({ width: 1440, height: 900 });
  try {
    await page.goto(`${stack.web}/projects/${projectId}/destinations`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Criar destino" }).click();

    const form = page.getByRole("form", { name: "Novo destino" });
    await form.getByLabel("Tipo").selectOption("booster-vendas");
    await form.getByText("com as colunas do modelo “Vendas com subtotais”").waitFor();
    await form.getByLabel("Nome").fill("Vendas demo");
    await form.getByLabel(/Assim que a extração terminar/).check();
    await form.getByRole("button", { name: "Criar destino" }).click();
    await page.getByRole("status").filter({ hasText: "“Vendas demo” criado" }).waitFor();
    await page.getByText("Booster Reports · Vendas com subtotais").waitFor();

    // Sugestão: mesmo nome nas colunas do modelo, sinônimo do Booster para quantidade e valor.
    await page.getByRole("table", { name: "Campos do destino e de onde vêm" }).waitFor();
    assert.equal(await page.getByLabel("Vendedor: vem da resposta").inputValue(), "vendas[].vendedor");
    assert.equal(await page.getByLabel("Quantidade: vem da resposta").inputValue(), "vendas[].qtd");
    assert.equal(await page.getByLabel("Valor: vem da resposta").inputValue(), "vendas[].valor_total");
    await page.getByRole("rowheader", { name: /^Quantidade.*número/ }).waitFor();
    await page.getByRole("button", { name: "Conferir e salvar" }).click();
    await page.getByText("Mapa da versão 1 conferido.").first().waitFor();

    // Sem escopo nada sai; com escopo, o envio vira linha do arquivo daquele escopo.
    const arquivos = page.getByRole("table", { name: "Arquivos por escopo" });
    await page.getByText("Nenhum arquivo ainda.").waitFor();
    await call("POST", `/api/sources/${fontes["vendas-norte.txt"]}`, { action: "scope", escopo: { cliente: "acme", projeto: "demo" } });
    await call("POST", `/api/sources/${fontes["vendas-sul.txt"]}`, { action: "scope", escopo: { projeto: "demo", sigilo: "publico" } });
    await page.getByRole("row").filter({ hasText: "vendas-sul.txt" }).getByText("enviado", { exact: true }).waitFor({ timeout: 30_000 });
    await page.getByRole("row").filter({ hasText: "vendas-norte.txt" }).getByText("enviado", { exact: true }).waitFor({ timeout: 30_000 });
    await arquivos.getByRole("row").filter({ hasText: "cliente=acme, projeto=demo" }).getByText("2 registro(s) de 1 conteúdo(s)").waitFor({ timeout: 15_000 });
    await arquivos.getByRole("row").filter({ hasText: "projeto=demo, sigilo=publico" }).getByText("Público: os nomes da lista saem trocados no arquivo").waitFor();

    const csv = await baixar(page, "Baixar CSV do escopo cliente=acme, projeto=demo");
    // O pedaço do hash do escopo no fim evita dois escopos com o mesmo nome de arquivo.
    assert.equal(csv.nome, "booster-vendas-cliente_acme_projeto_demo-5dcc2765.csv");
    assert.deepEqual([...csv.bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], "o Excel e o Booster leem acentos com o BOM");
    const linhas = csv.bytes.subarray(3).toString("utf8").split("\r\n");
    assert.equal(linhas[0], "Vendedor;Data;Cliente;Produto;Região;Quantidade;Valor;Escopo");
    assert.equal(linhas[1], "Ana Exemplo;02/03/2026;Mercado Central;Café 500 g;Norte;12;215,4;cliente=acme, projeto=demo");

    const json = await baixar(page, "Baixar JSON do escopo projeto=demo, sigilo=publico");
    const publico = JSON.parse(json.bytes.toString("utf8"));
    assert.equal(publico.registros.length, 1);
    assert.equal(publico.registros[0].Cliente, "o cliente");
    assert.doesNotMatch(json.bytes.toString("utf8"), /Fulano Demo|Acme Ltda/);
    assert.equal(publico.registros[0].Escopo, "projeto=demo, sigilo=publico");

    if (SHOTS) await page.screenshot({ path: join(SHOTS, "destinos-booster-computador.png"), fullPage: true });
    assert.deepEqual(problemas, []);
  } finally {
    await page.close();
  }
});

test("celular: arquivos em lista, sem rolagem lateral", async () => {
  const { page, problemas } = await novaPagina({ width: 390, height: 844 });
  try {
    await page.goto(`${stack.web}/projects/${projectId}/destinations`, { waitUntil: "networkidle" });
    const lista = page.getByRole("list", { name: "Arquivos por escopo" });
    await lista.getByRole("listitem").filter({ hasText: "cliente=acme, projeto=demo" }).getByRole("link", { name: /Baixar CSV/ }).waitFor();
    assert.equal(await page.locator("table.grid-table").count(), 0, "no celular a lista substitui a tabela");
    const largura = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(largura <= 390, `a página rola para o lado: ${largura}px`);
    if (SHOTS) await page.screenshot({ path: join(SHOTS, "destinos-booster-celular.png"), fullPage: true });
    assert.deepEqual(problemas, []);
  } finally {
    await page.close();
  }
});

test("nenhum processo registrou erro inesperado", () => {
  const web = stack.procs.find((p) => p.name === "web")!.output();
  assert.doesNotMatch(web, /\b(Error|TypeError|ReferenceError)\b/, web);
  for (const p of stack.procs) assert.equal(p.child.exitCode, null, `${p.name} terminou antes da hora:\n${p.output()}`);
});
