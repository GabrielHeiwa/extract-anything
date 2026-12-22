/**
 * Teste ponta a ponta dos destinos: cria um destino Galileu pela tela, confere o mapa de/para sugerido,
 * salva, e acompanha o registro de envios. O conteúdo enviado à mão nasce sem escopo e não sai; depois que o
 * escopo é decidido, o envio entra na fila e o worker tenta gravar. Aqui não há banco do Galileu configurado,
 * então o envio fica "bloqueado" com o motivo (a gravação real é testada à parte, contra um banco descartável).
 *
 * Mesma pilha real do smoke; só o LLM é simulado. Dados fictícios.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium, type Browser } from "playwright";
import { startFakeOpenAI, type FakeOpenAI } from "./support/fake-openai";
import { startStack, type Stack } from "./support/stack";

const SCHEMA_CARTOES = {
  title: "Cartões de conhecimento",
  description: "Aprendizados de relatórios de incidente.",
  type: "object",
  properties: {
    cartoes: {
      type: "array",
      title: "Cartões",
      description: "Liste os aprendizados do relatório, um por cartão.",
      items: {
        type: "object",
        properties: {
          tipo: { type: "string", title: "Tipo", enum: ["erro", "decisao", "regra-de-negocio", "aprendizado", "padrao"] },
          titulo: { type: "string", title: "Título" },
          problema: { type: "string", title: "Problema" },
          causa: { type: "string", title: "Causa" },
          correcao: { type: "string", title: "Correção" },
          resumo_publico: { type: "string", title: "Resumo público" },
          tecnologias: { type: "array", title: "Tecnologias", items: { type: "string" } },
        },
      },
    },
  },
};

const RELATORIO = [
  "RELATÓRIO DE INCIDENTE (DEMO)",
  "A tela de pedidos mostrava dados velhos porque o cache não era limpo depois da gravação.",
  "Corrigido limpando o cache no evento de gravação. Revisado por Fulano Demo.",
].join("\n");

const CARTAO = {
  tipo: "erro",
  titulo: "Cache de pedidos não era limpo",
  problema: "A tela de pedidos mostrava dados velhos.",
  causa: "O cache não era limpo depois da gravação.",
  correcao: "Limpar o cache no evento de gravação.",
  resumo_publico: "Uma tela mostrava dados antigos porque um cache não era limpo; Fulano Demo achou a causa.",
  tecnologias: ["redis", "next.js"],
};

let llm: FakeOpenAI;
let stack: Stack;
let browser: Browser;
let projectId: string;
let sourceId: string;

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

before(async () => {
  llm = await startFakeOpenAI([{ when: "RELATÓRIO DE INCIDENTE (DEMO)", answers: { cartoes: { value: [CARTAO], quote: "RELATÓRIO DE INCIDENTE (DEMO)" } } }]);
  // Sem banco do Galileu, mesmo que a máquina tenha um configurado.
  stack = await startStack({ openaiUrl: llm.url, env: { GALILEU_URL: "" } });
  browser = await chromium.launch();

  projectId = (await call("POST", "/api/projects", { name: "E2E destinos", schema: SCHEMA_CARTOES })).id;
  const form = new FormData();
  form.append("files", new Blob([RELATORIO], { type: "text/plain" }), "relatorio-demo.txt");
  sourceId = (await call("POST", `/api/projects/${projectId}/sources`, form)).created[0].id;
  const deadline = Date.now() + 300_000;
  for (;;) {
    const d = await call("GET", `/api/sources/${sourceId}`);
    if (d.runs[0]?.status === "done") break;
    if (d.source.status === "error" || d.runs[0]?.status === "error" || Date.now() > deadline) assert.fail(JSON.stringify(d));
    await new Promise((r) => setTimeout(r, 500));
  }
});

after(async () => {
  await browser?.close();
  await stack?.stop();
  await llm?.close();
});

test("computador: cria o destino, confere o mapa sugerido e acompanha o envio", async () => {
  const { page, problemas } = await novaPagina({ width: 1440, height: 900 });
  try {
    await page.goto(`${stack.web}/projects/${projectId}/destinations`, { waitUntil: "networkidle" });
    assert.equal(await page.getByRole("link", { name: "Destinos" }).getAttribute("aria-current"), "page");
    await page.getByText("Nenhum destino").waitFor();
    await page.getByRole("button", { name: "Criar destino" }).click();

    const form = page.getByRole("form", { name: "Novo destino" });
    await form.getByLabel("Nome").fill("Cartões demo");
    await form.getByLabel(/Assim que a extração terminar/).check();
    await form.getByRole("button", { name: "Criar destino" }).click();
    await page.getByRole("status").filter({ hasText: "“Cartões demo” criado" }).waitFor();

    // Sugestão: mesmo nome, e o conteúdo junta problema, causa e correção (sinônimos).
    const mapa = page.getByRole("table", { name: "Campos do destino e de onde vêm" });
    await mapa.waitFor();
    assert.equal(await page.getByLabel("Título: vem da resposta").inputValue(), "cartoes[].titulo");
    assert.equal(await page.getByLabel("Tipo do cartão: vem da resposta").inputValue(), "cartoes[].tipo");
    const juntados = page.getByRole("list", { name: "Campos juntados em Conteúdo" }).getByRole("listitem");
    assert.deepEqual(
      (await juntados.allTextContents()).map((t) => t.replace(/Tirar$/, "")),
      ["Cartões › Problema", "Cartões › Causa", "Cartões › Correção"],
    );
    await mapa.getByRole("row").filter({ has: page.getByRole("rowheader", { name: /^Domínio/ }) }).getByText("do escopo", { exact: true }).last().waitFor(); // a última é a da coluna Situação

    // Campo obrigatório sem par: a tela avisa e não deixa salvar.
    const salvar = page.getByRole("button", { name: "Conferir e salvar" });
    await page.getByLabel("Resumo público: vem da resposta").selectOption("");
    await page.getByText("\"Resumo público\" é obrigatório: escolha um campo ou um valor fixo.").waitFor();
    assert.equal(await salvar.isDisabled(), true);
    await page.getByLabel("Resumo público: vem da resposta").selectOption("cartoes[].resumo_publico");
    assert.equal(await salvar.isDisabled(), false);

    await salvar.click();
    await page.getByText("Mapa da versão 1 conferido.").first().waitFor();
    assert.equal(await page.getByRole("button", { name: "Salvar mudanças" }).isDisabled(), true);

    // A extração que já existia entra no registro: sem escopo, não sai.
    const linha = page.getByRole("row").filter({ hasText: "relatorio-demo.txt" });
    await linha.getByText("sem escopo").waitFor();

    // Escopo decidido: entra na fila; sem banco configurado, o worker bloqueia e diz por quê.
    await call("POST", `/api/sources/${sourceId}`, { action: "scope", escopo: { sigilo: "kaisen", dominio: "demo" } });
    await linha.getByText("bloqueado").waitFor({ timeout: 30_000 });
    await linha.getByText("configure GALILEU_URL no .env").waitFor();
    assert.deepEqual(problemas, []);
  } finally {
    await page.close();
  }
});

test("celular: mapa e envios em lista, sem rolagem lateral", async () => {
  const { page, problemas } = await novaPagina({ width: 390, height: 844 });
  try {
    await page.goto(`${stack.web}/projects/${projectId}/destinations`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Cartões demo" }).waitFor();
    await page.getByText("conferido", { exact: true }).waitFor();
    assert.equal(await page.getByRole("columnheader", { name: "Vem da resposta" }).isVisible(), false);
    await page.getByLabel("Título: vem da resposta").waitFor();
    await page.getByRole("listitem").filter({ hasText: "relatorio-demo.txt" }).getByText("bloqueado").waitFor();
    assert.equal(await page.locator("table.grid-table").count(), 0, "no celular a lista substitui a tabela");
    const largura = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(largura <= 390, `a página rola para o lado: ${largura}px`);
    assert.deepEqual(problemas, []);
  } finally {
    await page.close();
  }
});

test("pausar e mudar quando enviar pela tela", async () => {
  const { page, problemas } = await novaPagina({ width: 1440, height: 900 });
  try {
    await page.goto(`${stack.web}/projects/${projectId}/destinations`, { waitUntil: "networkidle" });
    await page.getByLabel("Quando enviar para Cartões demo").selectOption("revisado");
    await page.getByRole("status").filter({ hasText: "depois da revisão" }).waitFor();
    await page.getByRole("button", { name: "Pausar" }).click();
    await page.getByText("pausado", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Retomar" }).click();
    await page.getByRole("status").filter({ hasText: "retomado" }).waitFor();
    const [d] = await call<any[]>("GET", `/api/projects/${projectId}/destinations`);
    assert.equal(d.enviar_quando, "revisado");
    assert.equal(d.pausado, false);
    assert.equal(d.mapa_conferido, true);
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
