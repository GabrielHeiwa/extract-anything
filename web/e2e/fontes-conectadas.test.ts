/**
 * Teste ponta a ponta da tela de fontes conectadas com o coletor `pasta` e o `github-prs`: o formulário recusa
 * caminhos ruins com a mesma regra do servidor, a coleta pela tela traz os arquivos da pasta liberada, um
 * arquivo ilegível e um vídeo viram aviso (sem o caminho do disco) sem travar os outros, a edição não troca o
 * tipo, a fonte de pull requests recusa sigilo=publico e, sem token, mostra o erro sem segredo. Roda no
 * computador e no celular.
 *
 * Mesma pilha real do smoke (Next.js de produção, worker e ingestão); só o LLM é simulado e o GitHub nem é
 * chamado (sem token). Pastas e arquivos fictícios, numa pasta temporária.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import { startFakeOpenAI, type FakeOpenAI } from "./support/fake-openai";
import { startStack, type Stack } from "./support/stack";

let llm: FakeOpenAI;
let stack: Stack;
let browser: Browser;
let projectId: string;

const raiz = fs.mkdtempSync(path.join(os.tmpdir(), "ea-e2e-raiz-"));
const arquivos: Record<string, string> = {
  "atas/reuniao-demo.md": "# Reunião de demonstração\n\nA fila passa a rodar de hora em hora.",
  "atas/2026/nota-demo.txt": "Nota de demonstração.",
  "atas/trancado-demo.md": "# Sem permissão de leitura",
  "atas/gravacao-demo.mp4": "vídeo de demonstração",
  "atas/.oculta/segredo-demo.md": "# Pasta oculta",
  "fora-da-fonte.md": "# Fora",
};
for (const [rel, texto] of Object.entries(arquivos)) {
  fs.mkdirSync(path.dirname(path.join(raiz, rel)), { recursive: true });
  fs.writeFileSync(path.join(raiz, rel), texto);
}
const TRANCADO = path.join(raiz, "atas/trancado-demo.md");
const AVISO_TRANCADO = "Arquivo trancado-demo.md pulado: sem permissão de leitura.";
const AVISO_VIDEO = "Arquivo gravacao-demo.mp4 pulado: vídeo não é lido pela pasta (só textos e documentos).";
// Quem roda como root lê qualquer arquivo: aí o passo do arquivo ilegível não tem como acontecer.
const comoRoot = process.getuid?.() === 0;

interface Coleta {
  fim: string | null;
  ok: boolean | null;
  novos: number;
  erro: string | null;
  avisos: string[];
}
interface Fonte {
  id: string;
  tipo: string;
  config: Record<string, unknown>;
  ultima_coleta: Coleta | null;
  itens_total: number;
}

async function call(method: string, p: string, body?: unknown) {
  const res = await fetch(`${stack.web}${p}`, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: body === undefined ? undefined : { "content-type": "application/json" },
  });
  const text = await res.text();
  let json: any = text;
  try {
    json = JSON.parse(text);
  } catch {
    /* corpo sem JSON */
  }
  return { status: res.status, json };
}

const fontes = async () => (await call("GET", `/api/projects/${projectId}/connections`)).json as Fonte[];

/** Espera uma coleta da fonte terminar (outra que não a terminada em `depoisDe`) e devolve o resultado. */
async function esperarColeta(tipo: string, depoisDe: string | null = null, timeoutMs = 30_000): Promise<Coleta> {
  const fim = Date.now() + timeoutMs;
  while (Date.now() < fim) {
    const u = (await fontes()).find((f) => f.tipo === tipo)?.ultima_coleta;
    if (u?.fim && u.fim !== depoisDe) return u;
    await new Promise((r) => setTimeout(r, 300));
  }
  assert.fail(`a coleta da fonte ${tipo} não terminou em ${timeoutMs / 1000} s`);
}

async function novaPagina(viewport: { width: number; height: number }) {
  const page = await browser.newPage({ viewport });
  page.setDefaultTimeout(15_000);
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

const semRolagemLateral = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

before(async () => {
  llm = await startFakeOpenAI([]);
  stack = await startStack({ openaiUrl: llm.url, env: { COLETOR_PASTA_RAIZ: raiz, GITHUB_TOKEN: "" } });
  browser = await chromium.launch();
  projectId = (await call("POST", "/api/projects", { name: "E2E fontes conectadas", template: "contratos" })).json.id;
});

after(async () => {
  await browser?.close();
  await stack?.stop();
  await llm?.close();
  fs.chmodSync(TRANCADO, 0o644);
  fs.rmSync(raiz, { recursive: true, force: true });
});

test("computador: cria, coleta e edita uma fonte de pasta pela tela", async () => {
  const { page, problemas } = await novaPagina({ width: 1280, height: 900 });
  try {
    await page.goto(`${stack.web}/projects/${projectId}/connections`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Conectar fonte" }).click();
    const form = page.getByRole("form", { name: "Nova fonte" });
    const tipo = form.getByLabel("Tipo de fonte");
    assert.deepEqual(await tipo.locator("option").allTextContents(), ["GitHub Issues", "GitHub Pull requests", "Pasta do servidor"]);
    await tipo.selectOption("pasta");
    await form.getByLabel("Nome", { exact: true }).fill("Atas demo");

    // A tela recusa com a mesma regra do servidor: nada sai da raiz, nem por letra de disco ou pasta oculta.
    const campo = form.getByLabel("Pasta", { exact: true });
    const botao = form.getByRole("button", { name: "Conectar fonte" });
    const ruins = ["../fora", "/etc", "atas\\..\\fora", "atas/../..", "C:/fora", "D:\\dados", "./atas", "atas/.", ".git", "atas/.oculta"];
    for (const ruim of ruins) {
      await campo.fill(ruim);
      assert.equal(await campo.getAttribute("aria-invalid"), "true", `${JSON.stringify(ruim)} deveria ser recusado na tela`);
      assert.equal(await botao.isDisabled(), true, `botão ligado com ${JSON.stringify(ruim)}`);
    }
    await form.getByText(/sem pasta oculta/).waitFor();
    for (const bom of [".", "atas", "atas/2026"]) {
      await campo.fill(bom);
      assert.equal(await campo.getAttribute("aria-invalid"), "false", `${JSON.stringify(bom)} deveria ser aceito`);
    }

    // A fonte nova entra na agenda na hora: o arquivo fica ilegível antes de ela existir.
    if (!comoRoot) fs.chmodSync(TRANCADO, 0o000);
    await campo.fill("atas");
    await botao.click();
    await page.getByText("Pasta · atas · com subpastas").first().waitFor();

    // A primeira coleta sai sozinha pela agenda; a seguinte é pedida pelo botão.
    const coleta = await esperarColeta("pasta");
    assert.equal(coleta.ok, true, JSON.stringify(coleta));
    assert.equal(coleta.erro, null);
    if (comoRoot) {
      assert.equal(coleta.novos, 3);
      assert.deepEqual(coleta.avisos, [AVISO_VIDEO]);
    } else {
      assert.equal(coleta.novos, 2, "o arquivo ilegível e o vídeo não travam os outros");
      assert.deepEqual(coleta.avisos, [AVISO_VIDEO, AVISO_TRANCADO]);
      // Os avisos aparecem na tela, sem o caminho do disco.
      const resumo = page.getByText("2 avisos na coleta").first();
      await resumo.waitFor();
      await resumo.click();
      await page.getByText(AVISO_TRANCADO).first().waitFor();
      await page.getByText(AVISO_VIDEO).first().waitFor();
      assert.ok(!(await page.content()).includes(raiz), "o caminho do disco não aparece na tela");
    }

    const conteudos = (await call("GET", `/api/projects/${projectId}/sources`)).json;
    const lista: { name: string; origin: string }[] = Array.isArray(conteudos) ? conteudos : conteudos.sources;
    const nomes = lista.map((s) => `${s.name} (${s.origin})`).sort();
    assert.deepEqual(
      nomes,
      [
        "2026/nota-demo.txt (pasta:atas/2026/nota-demo.txt)",
        "reuniao-demo.md (pasta:atas/reuniao-demo.md)",
        ...(comoRoot ? ["trancado-demo.md (pasta:atas/trancado-demo.md)"] : []),
      ],
      "nem pasta oculta nem arquivo de fora da fonte entram",
    );
    assert.ok(!JSON.stringify(lista).includes(raiz), "o caminho do disco não vai para o conteúdo");

    // Coletar agora, com a permissão de volta: o arquivo entra e o aviso dele some; o vídeo segue de fora.
    fs.chmodSync(TRANCADO, 0o644);
    await page.getByRole("button", { name: "Coletar agora" }).first().click();
    const segunda = await esperarColeta("pasta", coleta.fim);
    assert.equal(segunda.novos, comoRoot ? 0 : 1);
    assert.deepEqual(segunda.avisos, [AVISO_VIDEO]);
    await page.getByText("2 avisos na coleta").waitFor({ state: "detached" });
    await page.getByText("1 aviso na coleta").first().waitFor();

    // Edição: o tipo não muda; o caminho vem preenchido e pode virar a raiz inteira, sem subpastas.
    await page.getByRole("button", { name: "Editar" }).first().click();
    const ed = page.getByRole("form", { name: "Editar fonte" });
    assert.equal(await ed.getByLabel("Tipo de fonte").count(), 0);
    assert.equal(await ed.getByLabel("Pasta", { exact: true }).inputValue(), "atas");
    await ed.getByLabel("Pasta", { exact: true }).fill(".");
    await ed.getByLabel("Ler também as subpastas").uncheck();
    await ed.getByRole("button", { name: "Salvar alterações" }).click();
    await page.getByText("Pasta · pasta liberada inteira · sem subpastas").first().waitFor();

    // Pull requests sem token: a fonte nasce, e a coleta mostra o erro sem segredo.
    await page.getByRole("button", { name: "Nova fonte" }).click();
    const f = page.getByRole("form", { name: "Nova fonte" });
    await f.getByLabel("Tipo de fonte").selectOption("github-prs");
    await f.getByLabel("Nome", { exact: true }).fill("PRs demo");
    await f.getByLabel("Repositório do GitHub").fill("dono/repo");
    // Pull request nunca sai como público: a tela recusa antes de mandar, com a mesma regra do servidor.
    const escopo = f.getByLabel(/^Escopo padrão/);
    await escopo.fill("sigilo=publico, dominio=dev");
    assert.equal(await escopo.getAttribute("aria-invalid"), "true");
    await f.getByText("Escopo padrão: conteúdo de pull request não pode ter sigilo=publico").first().waitFor();
    await f.getByRole("button", { name: "Conectar fonte" }).click();
    await f.getByText("Confira o escopo antes de salvar.").waitFor();
    assert.equal((await fontes()).filter((x) => x.tipo === "github-prs").length, 0);
    await escopo.fill("");
    assert.equal(await escopo.getAttribute("aria-invalid"), "false");
    await f.getByRole("button", { name: "Conectar fonte" }).click();
    await page.getByText("GitHub Pull requests · dono/repo · abertos").first().waitFor();
    const prs = (await fontes()).find((x) => x.tipo === "github-prs")!;
    // A agenda pode já estar coletando a fonte nova (409); as duas formas terminam na mesma coleta.
    assert.ok([202, 409].includes((await call("POST", `/api/connections/${prs.id}/collect`)).status));
    const erro = await esperarColeta("github-prs");
    assert.equal(erro.ok, false);
    assert.match(erro.erro ?? "", /^Falta GITHUB_TOKEN no web\/\.env\./);
    await page.getByText(/Falta GITHUB_TOKEN no web\/\.env\./).first().waitFor();

    assert.deepEqual(problemas, []);
  } finally {
    await page.close();
  }
});

test("a API recusa troca de tipo, caminho fora da raiz, pasta oculta e pull request público", async () => {
  const pasta = (await fontes()).find((f) => f.tipo === "pasta")!;
  assert.equal((await call("PATCH", `/api/connections/${pasta.id}`, { tipo: "github-prs", config: { repo: "dono/repo" } })).status, 400);
  assert.equal((await call("PATCH", `/api/connections/${pasta.id}`, { config: { caminho: "../.." } })).status, 400);
  for (const caminho of ["/etc", "C:/fora", "atas/.oculta"]) {
    const r = await call("POST", `/api/projects/${projectId}/connections`, { tipo: "pasta", nome: "x", config: { caminho } });
    assert.equal(r.status, 400, caminho);
    assert.match(JSON.stringify(r.json), /config\.caminho: caminho dentro da raiz liberada/, caminho);
  }
  const publico = await call("POST", `/api/projects/${projectId}/connections`, {
    tipo: "github-prs",
    nome: "x",
    config: { repo: "dono/repo" },
    regras_escopo: [{ label: "doc", escopo: { sigilo: "publico" } }],
  });
  assert.equal(publico.status, 400);
  assert.deepEqual(publico.json.problems, ["regras_escopo[1] (doc): conteúdo de pull request não pode ter sigilo=publico"]);
});

test("celular: lista e formulário de pasta sem rolagem lateral", async () => {
  const { page, problemas } = await novaPagina({ width: 390, height: 844 });
  try {
    await page.goto(`${stack.web}/projects/${projectId}/connections`, { waitUntil: "networkidle" });
    await page.getByText("GitHub Pull requests · dono/repo · abertos").first().waitFor();
    assert.ok(await semRolagemLateral(page), "lista com rolagem lateral");
    await page.getByRole("button", { name: "Nova fonte" }).click();
    const form = page.getByRole("form", { name: "Nova fonte" });
    await form.getByLabel("Tipo de fonte").selectOption("pasta");
    await form.getByLabel("Pasta", { exact: true }).fill("C:/fora");
    await form.getByText(/sem letra de disco/).waitFor();
    assert.ok(await semRolagemLateral(page), "formulário com rolagem lateral");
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
