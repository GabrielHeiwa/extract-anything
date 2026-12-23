import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { montarCartoes } from "../destinos/galileu";
import { lerListaDeNomes } from "../destinos/nomes";
import type { Coletores } from "./collectors";
import type { RegraDeEscopo } from "./escopo";
import { githubFalso, pr } from "./github-fake";
import { coletorPasta, type ConfigPasta } from "./pasta";
import type { Coletor, ItemColetado } from "./types";

// Banco temporário: DATA_DIR precisa existir antes de lib/config ser carregado. Repositório, pastas, pessoas e
// escopos fictícios.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ea-coletores-"));
const { db } = await import("../db");
const repo = await import("../repo");
const { csvDoProjeto } = await import("../export");
const { coletar, PEDACO } = await import("./collect");
const { UPLOAD_DIR } = await import("../config");
const conns = await import("./repo");

type Escopo = { escopo_padrao?: Record<string, string>; regras_escopo?: RegraDeEscopo[] };

function fonteDePrs(escopo: Escopo = {}) {
  const p = repo.createProject(`Projeto ${Math.random()}`);
  const c = conns.createConnection(p.id, {
    tipo: "github-prs",
    nome: "Pull requests",
    config: { repo: "dono/repo", labels: [], estado: "all" },
    agenda_min: 60,
    ...escopo,
  });
  return { projectId: p.id, connectionId: c.id };
}

function raizFalsa(arquivos: Record<string, string>) {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), "ea-raiz-"));
  for (const [rel, texto] of Object.entries(arquivos)) escrever(raiz, rel, texto);
  return { raiz, env: { COLETOR_PASTA_RAIZ: raiz } };
}
function escrever(raiz: string, rel: string, texto: string) {
  fs.mkdirSync(path.dirname(path.join(raiz, rel)), { recursive: true });
  fs.writeFileSync(path.join(raiz, rel), texto);
}

function fonteDePasta(caminho: string, escopo: Escopo = {}) {
  const p = repo.createProject(`Projeto ${Math.random()}`);
  const c = conns.createConnection(p.id, { tipo: "pasta", nome: "Pasta de atas", config: { caminho }, agenda_min: 60, ...escopo });
  return { projectId: p.id, connectionId: c.id };
}

const env = { GITHUB_TOKEN: "token-de-teste-123" };
const jobsDeNormalizar = () => (db().prepare("SELECT COUNT(*) AS n FROM jobs WHERE type = 'normalize'").get() as { n: number }).n;
const contagem = (r: Awaited<ReturnType<typeof coletar>>) => ({ novos: r!.novos, atualizados: r!.atualizados, iguais: r!.iguais, erro: r!.erro });
const fonte = (projectId: string, nome: string) => repo.listSources(projectId).find((s) => s.name === nome)!;

/** Versão com uma pergunta e uma execução concluída por conteúdo, sem chamar o modelo. */
function extracaoConcluida(projectId: string) {
  const v = repo.createVersion(projectId, {
    type: "object",
    properties: { assunto: { type: "string", title: "Assunto", description: "Qual é o assunto?" } },
  });
  const q = repo.loadQuestionnaire(v).questions[0];
  for (const s of repo.listSources(projectId)) {
    const run = repo.createRun(s.id, v.id, "full");
    repo.updateRun(run.id, { status: "done" });
    repo.insertAnswer({
      run_id: run.id,
      source_id: s.id,
      version_id: v.id,
      question_key: q.key,
      definition_hash: q.definitionHash,
      status: "answered",
      value: JSON.stringify(`assunto de ${s.name}`),
      original_value: null,
      evidence: "[]",
      confidence: "high",
      confidence_reasons: "[]",
      reused_from: null,
      reviewed: 0,
    });
  }
  return v.id;
}

// ---------- github-prs ----------

test("github-prs: cada pull request vira um conteúdo .md com a origem no link do PR", async () => {
  const { projectId, connectionId } = fonteDePrs({ escopo_padrao: { projeto: "demo" } });
  const p = pr(1, { body: "Descrição fictícia." });
  const antes = jobsDeNormalizar();
  const r = await coletar(connectionId, { fetch: githubFalso([p.issue], {}, { 1: p.falso }).fetch, env });
  assert.deepEqual(contagem(r), { novos: 1, atualizados: 0, iguais: 0, erro: null });
  const s = fonte(projectId, "dono/repo#1 PR 1");
  assert.equal(s.kind, "document");
  assert.equal(s.origin, "https://github.com/dono/repo/pull/1");
  assert.ok(s.file_path!.endsWith(".md"));
  assert.match(fs.readFileSync(s.file_path!, "utf8"), /Descrição fictícia\.[\s\S]*## Arquivos alterados \(1\)/);
  assert.equal(jobsDeNormalizar() - antes, 1);
});

test("github-prs idempotência: coletar de novo não duplica; revisão nova vira nova versão", async () => {
  const { projectId, connectionId } = fonteDePrs({ escopo_padrao: { projeto: "demo" } });
  const p1 = pr(1);
  const p2 = pr(2);
  const gh = githubFalso([p1.issue, p2.issue], {}, { 1: p1.falso, 2: p2.falso });
  await coletar(connectionId, { fetch: gh.fetch, env });
  const jobs = jobsDeNormalizar();

  // Mesmo conteúdo, mesmo com a data de atualização nova (ex.: alguém só olhou o PR): nada reprocessa.
  p1.issue.updated_at = p2.issue.updated_at = "2026-12-05T12:00:00Z";
  assert.deepEqual(contagem(await coletar(connectionId, { fetch: gh.fetch, env })), { novos: 0, atualizados: 0, iguais: 2, erro: null });
  assert.equal(repo.listSources(projectId).length, 2);
  assert.equal(jobsDeNormalizar(), jobs, "nada novo na fila");

  p1.falso.revisoes.push({ id: 1, user: { login: "revisora-teste" }, body: "Pode mesclar.", state: "APPROVED", submitted_at: "2026-12-06T10:00:00Z" });
  p1.issue.updated_at = "2026-12-06T12:00:00Z";
  // O cursor (data e número) já passou do PR 2: ele não volta, mesmo com o since do GitHub incluindo a data dele.
  assert.deepEqual(contagem(await coletar(connectionId, { fetch: gh.fetch, env })), { novos: 0, atualizados: 1, iguais: 0, erro: null });
  const nomes = repo.listSources(projectId).map((s) => s.name).sort();
  assert.deepEqual(nomes, ["dono/repo#1 PR 1 (v2)", "dono/repo#2 PR 2"], "a versão anterior sai das listas do projeto");
  assert.equal(jobsDeNormalizar() - jobs, 1);
});

test("github-prs escopo: regra de label resolve; sem regra que valha e sem padrão, fica fora da exportação", async () => {
  const regras: RegraDeEscopo[] = [{ label: "cliente:demo", escopo: { cliente: "demo" } }];
  const { projectId, connectionId } = fonteDePrs({ regras_escopo: regras });
  const comLabel = pr(1, {}, { labels: [{ name: "Cliente:Demo" }] });
  const semLabel = pr(2);
  await coletar(connectionId, { fetch: githubFalso([comLabel.issue, semLabel.issue], {}, { 1: comLabel.falso, 2: semLabel.falso }).fetch, env });

  const resolvida = fonte(projectId, "dono/repo#1 PR 1");
  assert.equal(resolvida.scope_status, "resolved");
  assert.deepEqual(repo.scopeOf(resolvida), { cliente: "demo" });
  const pendente = fonte(projectId, "dono/repo#2 PR 2");
  assert.equal(pendente.scope_status, "needs_scope");
  assert.equal(repo.scopeOf(pendente), null);

  const csv = csvDoProjeto(projectId, extracaoConcluida(projectId));
  assert.equal(csv.exportados, 1);
  assert.equal(csv.foraSemEscopo, 1);
  assert.ok(csv.csv.includes("dono/repo#1 PR 1;document;cliente=demo;"));
  assert.ok(!csv.csv.includes("PR 2"), "sem escopo não sai");
});

test("github-prs sem token: a coleta falha com a mensagem para a tela e não cria nada", async () => {
  const { projectId, connectionId } = fonteDePrs();
  const p = pr(1);
  const gh = githubFalso([p.issue], {}, { 1: p.falso });
  const r = await coletar(connectionId, { fetch: gh.fetch, env: {} });
  assert.match(r!.erro!, /Falta GITHUB_TOKEN no web\/.env/);
  assert.equal(gh.chamadas.length, 0);
  assert.equal(repo.listSources(projectId).length, 0);
});

// ---------- pasta ----------

test("pasta idempotência: decide pelo hash, não pela data do arquivo", async () => {
  const { raiz, env: envPasta } = raizFalsa({ "atas/a.md": "# A", "atas/b.txt": "B", "atas/2026/c.md": "# C" });
  const { projectId, connectionId } = fonteDePasta("atas", { escopo_padrao: { projeto: "demo" } });
  assert.deepEqual(contagem(await coletar(connectionId, { env: envPasta })), { novos: 3, atualizados: 0, iguais: 0, erro: null });
  const s = fonte(projectId, "2026/c.md");
  assert.equal(s.origin, "pasta:atas/2026/c.md");
  assert.equal(s.kind, "document");
  assert.equal(fs.readFileSync(s.file_path!, "utf8"), "# C");
  assert.ok(!s.file_path!.startsWith(raiz), "a coleta guarda uma cópia, não aponta para a pasta");
  const jobs = jobsDeNormalizar();

  // Segunda coleta sem mudança, e arquivo só com a data mexida: nada novo.
  const agora = new Date();
  fs.utimesSync(path.join(raiz, "atas/a.md"), agora, agora);
  assert.deepEqual(contagem(await coletar(connectionId, { env: envPasta })), { novos: 0, atualizados: 0, iguais: 3, erro: null });
  assert.equal(repo.listSources(projectId).length, 3);
  assert.equal(jobsDeNormalizar(), jobs, "nada novo na fila");

  // Arquivo alterado vira nova versão; arquivo novo com data antiga (copiado de outro lugar) também entra.
  escrever(raiz, "atas/b.txt", "B revisado");
  escrever(raiz, "atas/antigo.md", "# Antigo");
  const antiga = new Date("2001-01-01T00:00:00Z");
  fs.utimesSync(path.join(raiz, "atas/antigo.md"), antiga, antiga);
  assert.deepEqual(contagem(await coletar(connectionId, { env: envPasta })), { novos: 1, atualizados: 1, iguais: 2, erro: null });
  assert.deepEqual(repo.listSources(projectId).map((x) => x.name).sort(), ["2026/c.md", "a.md", "antigo.md", "b.txt (v2)"]);
  assert.equal(jobsDeNormalizar() - jobs, 2);
});

test("pasta escopo: regra pela subpasta resolve; sem regra que valha e sem padrão, fica fora da exportação", async () => {
  const { env: envPasta } = raizFalsa({ "docs/contratos/x.md": "# X", "docs/y.md": "# Y" });
  const { projectId, connectionId } = fonteDePasta("docs", { regras_escopo: [{ label: "contratos", escopo: { area: "juridico" } }] });
  await coletar(connectionId, { env: envPasta });

  const resolvida = fonte(projectId, "contratos/x.md");
  assert.equal(resolvida.scope_status, "resolved");
  assert.deepEqual(repo.scopeOf(resolvida), { area: "juridico" });
  const pendente = fonte(projectId, "y.md");
  assert.equal(pendente.scope_status, "needs_scope");
  assert.match(pendente.scope_note!, /não tem escopo padrão/);

  const csv = csvDoProjeto(projectId, extracaoConcluida(projectId));
  assert.equal(csv.exportados, 1);
  assert.equal(csv.foraSemEscopo, 1);
  assert.ok(csv.csv.includes("contratos/x.md;document;area=juridico;"));
  assert.ok(!csv.csv.includes("y.md"), "sem escopo não sai");
});

test("pasta: pasta que sai da raiz por link falha sem criar nada e sem mostrar o caminho do disco", async () => {
  const { raiz, env: envPasta } = raizFalsa({ "dentro.md": "ok" });
  const fora = fs.mkdtempSync(path.join(os.tmpdir(), "ea-fora-"));
  fs.writeFileSync(path.join(fora, "segredo.md"), "fora da raiz");
  fs.symlinkSync(fora, path.join(raiz, "atalho"));
  const { projectId, connectionId } = fonteDePasta("atalho", { escopo_padrao: { projeto: "demo" } });
  const r = await coletar(connectionId, { env: envPasta });
  assert.match(r!.erro!, /sai da raiz liberada/);
  assert.ok(!r!.erro!.includes(raiz) && !r!.erro!.includes(fora));
  assert.equal(repo.listSources(projectId).length, 0);
  assert.equal(conns.toConexao(conns.getConnectionRow(connectionId)!).estado, "erro");
});

/** Coletor pasta com um gancho entre a listagem e a gravação (o momento de uma troca no disco). */
function pastaComGancho(depoisDeListar: (itens: ItemColetado[]) => void, aberturas = { n: 0 }): Coletores {
  return {
    pasta: {
      ...(coletorPasta as Coletor<unknown>),
      async listarNovos(config, cursor, ctx) {
        const lista = await coletorPasta.listarNovos(config as ConfigPasta, cursor, ctx);
        for (const i of lista.itens) {
          const abrir = i.arquivo!.abrir;
          i.arquivo!.abrir = () => (aberturas.n++, abrir());
        }
        depoisDeListar(lista.itens);
        return lista;
      },
    },
  };
}
const provisorios = () => (fs.existsSync(UPLOAD_DIR) ? fs.readdirSync(UPLOAD_DIR).filter((n) => n.startsWith(".coleta-")) : []);
const comoRoot = process.getuid?.() === 0;

test("pasta: arquivo trocado por atalho entre listar e ler não grava conteúdo de fora; os outros entram", async () => {
  const { raiz, env: envPasta } = raizFalsa({ "atas/a.md": "# A", "atas/b.md": "# B", "atas/sub/c.md": "# C" });
  const fora = fs.mkdtempSync(path.join(os.tmpdir(), "ea-fora-"));
  fs.writeFileSync(path.join(fora, "b.md"), "SEGREDO DE FORA");
  fs.writeFileSync(path.join(fora, "c.md"), "SEGREDO DE FORA");
  const { projectId, connectionId } = fonteDePasta("atas", { escopo_padrao: { projeto: "demo" } });
  const coletores = pastaComGancho(() => {
    fs.rmSync(path.join(raiz, "atas/b.md"));
    fs.symlinkSync(path.join(fora, "b.md"), path.join(raiz, "atas/b.md"));
    fs.rmSync(path.join(raiz, "atas/sub"), { recursive: true });
    fs.symlinkSync(fora, path.join(raiz, "atas/sub"));
  });
  const r = await coletar(connectionId, { env: envPasta, coletores });

  assert.deepEqual(contagem(r), { novos: 1, atualizados: 0, iguais: 0, erro: null });
  assert.deepEqual(r!.avisos, [
    "Arquivo b.md pulado: virou um atalho (link).",
    "Arquivo sub/c.md pulado: saiu da pasta liberada (trocado por um atalho).",
  ]);
  assert.deepEqual(repo.listSources(projectId).map((s) => s.name), ["a.md"]);
  for (const s of repo.listSources(projectId)) assert.ok(!fs.readFileSync(s.file_path!, "utf8").includes("SEGREDO"));
  assert.notEqual(conns.toConexao(conns.getConnectionRow(connectionId)!).estado, "erro");
  assert.deepEqual(provisorios(), []);
});

test("pasta: arquivo sem permissão vira aviso sem o caminho do disco, e os seguintes entram", { skip: comoRoot && "root lê tudo" }, async () => {
  const { raiz, env: envPasta } = raizFalsa({ "atas/a.md": "# A", "atas/b.md": "# B", "atas/c.md": "# C" });
  const { projectId, connectionId } = fonteDePasta("atas", { escopo_padrao: { projeto: "demo" } });
  fs.chmodSync(path.join(raiz, "atas/b.md"), 0o000);
  try {
    const r = await coletar(connectionId, { env: envPasta });
    assert.deepEqual(contagem(r), { novos: 2, atualizados: 0, iguais: 0, erro: null });
    assert.deepEqual(r!.avisos, ["Arquivo b.md pulado: sem permissão de leitura."]);
    const coleta = conns.toConexao(conns.getConnectionRow(connectionId)!).ultima_coleta!;
    assert.ok(!JSON.stringify(coleta).includes(raiz), "nada do caminho do disco na coleta");
    assert.deepEqual(repo.listSources(projectId).map((s) => s.name).sort(), ["a.md", "c.md"]);
  } finally {
    fs.chmodSync(path.join(raiz, "atas/b.md"), 0o644);
  }
  // Com a permissão de volta, ele entra na próxima coleta.
  assert.deepEqual(contagem(await coletar(connectionId, { env: envPasta })), { novos: 1, atualizados: 0, iguais: 2, erro: null });
});

test("pasta: vídeo é pulado com aviso guardado na coleta, e a ata entra", async () => {
  const { env: envPasta } = raizFalsa({ "atas/a.md": "# A", "atas/gravacao.mp4": "vídeo-falso", "atas/b.pdf": "%PDF-falso" });
  const { projectId, connectionId } = fonteDePasta("atas", { escopo_padrao: { projeto: "demo" } });
  const r = await coletar(connectionId, { env: envPasta });
  assert.deepEqual(contagem(r), { novos: 2, atualizados: 0, iguais: 0, erro: null });
  const aviso = "Arquivo gravacao.mp4 pulado: vídeo não é lido pela pasta (só textos e documentos).";
  assert.deepEqual(r!.avisos, [aviso]);
  assert.deepEqual(conns.toConexao(conns.getConnectionRow(connectionId)!).ultima_coleta!.avisos, [aviso]);
  assert.deepEqual(repo.listSources(projectId).map((s) => s.name).sort(), ["a.md", "b.pdf"]);
  // Na próxima coleta o vídeo segue de fora e o aviso volta.
  const deNovo = await coletar(connectionId, { env: envPasta });
  assert.deepEqual(contagem(deNovo), { novos: 0, atualizados: 0, iguais: 2, erro: null });
  assert.deepEqual(deNovo!.avisos, [aviso]);
});

test("pasta: lê em pedaços e não abre de novo o arquivo que não mudou", async () => {
  const grande = Buffer.alloc(PEDACO * 2 + 123);
  for (let i = 0; i < grande.length; i++) grande[i] = 32 + (i % 90);
  const { raiz, env: envPasta } = raizFalsa({ "atas/b.md": "# B" });
  fs.writeFileSync(path.join(raiz, "atas/grande.txt"), grande);
  const { projectId, connectionId } = fonteDePasta("atas", { escopo_padrao: { projeto: "demo" } });
  const aberturas = { n: 0 };
  const coletores = pastaComGancho(() => {}, aberturas);

  assert.deepEqual(contagem(await coletar(connectionId, { env: envPasta, coletores })), { novos: 2, atualizados: 0, iguais: 0, erro: null });
  assert.equal(aberturas.n, 2);
  const s = fonte(projectId, "grande.txt");
  assert.ok(fs.readFileSync(s.file_path!).equals(grande), "cópia completa, pedaço por pedaço");
  assert.equal(s.size, grande.length);
  assert.equal(s.sha256, createHash("sha256").update(grande).digest("hex"));

  // Nada mudou: tamanho e datas iguais, a coleta nem abre os arquivos.
  aberturas.n = 0;
  assert.deepEqual(contagem(await coletar(connectionId, { env: envPasta, coletores })), { novos: 0, atualizados: 0, iguais: 2, erro: null });
  assert.equal(aberturas.n, 0);
  // Só a data mudou: abre e compara pelo hash (igual); na seguinte, já não abre.
  const agora = new Date(Date.now() + 5000);
  fs.utimesSync(path.join(raiz, "atas/b.md"), agora, agora);
  assert.deepEqual(contagem(await coletar(connectionId, { env: envPasta, coletores })), { novos: 0, atualizados: 0, iguais: 2, erro: null });
  assert.equal(aberturas.n, 1);
  aberturas.n = 0;
  await coletar(connectionId, { env: envPasta, coletores });
  assert.equal(aberturas.n, 0);
  assert.deepEqual(provisorios(), []);
});

test("pasta: arquivo que cresce além do teto durante a coleta é pulado com aviso, sem deixar cópia", async () => {
  const { raiz, env: envPasta } = raizFalsa({ "atas/a.md": "# A", "atas/cresce.txt": "pequeno" });
  const { projectId, connectionId } = fonteDePasta("atas", { escopo_padrao: { projeto: "demo" } });
  const coletores = pastaComGancho(() => fs.appendFileSync(path.join(raiz, "atas/cresce.txt"), Buffer.alloc(PEDACO + 10, "x")));
  const r = await coletar(connectionId, { env: { ...envPasta, COLETOR_PASTA_MAX_MB: "1" }, coletores });
  assert.deepEqual(contagem(r), { novos: 1, atualizados: 0, iguais: 0, erro: null });
  assert.deepEqual(r!.avisos, ["Arquivo cresce.txt pulado: passou do teto de 1 MB."]);
  assert.deepEqual(repo.listSources(projectId).map((s) => s.name), ["a.md"]);
  assert.deepEqual(provisorios(), []);
});

test("pasta: subpasta trocada por atalho para uma pasta oculta da própria raiz não é lida", async () => {
  const { raiz, env: envPasta } = raizFalsa({ "atas/a.md": "# A", "atas/sub/c.md": "# C", ".oculta/c.md": "SEGREDO OCULTO" });
  const { projectId, connectionId } = fonteDePasta("atas", { escopo_padrao: { projeto: "demo" } });
  const coletores = pastaComGancho(() => {
    fs.rmSync(path.join(raiz, "atas/sub"), { recursive: true });
    fs.symlinkSync(path.join(raiz, ".oculta"), path.join(raiz, "atas/sub"));
  });
  const r = await coletar(connectionId, { env: envPasta, coletores });
  assert.deepEqual(contagem(r), { novos: 1, atualizados: 0, iguais: 0, erro: null });
  assert.deepEqual(r!.avisos, ["Arquivo sub/c.md pulado: saiu da pasta liberada (trocado por um atalho)."]);
  assert.deepEqual(repo.listSources(projectId).map((s) => s.name), ["a.md"]);
  for (const s of repo.listSources(projectId)) assert.ok(!fs.readFileSync(s.file_path!, "utf8").includes("SEGREDO"));
});

test("pasta: arquivo trocado por algo que não abre vira aviso com o código do erro, sem o caminho do disco", async () => {
  const { raiz, env: envPasta } = raizFalsa({ "atas/a.md": "# A", "atas/b.md": "# B" });
  const { projectId, connectionId } = fonteDePasta("atas", { escopo_padrao: { projeto: "demo" } });
  // Um socket no lugar do arquivo: abrir falha com ENXIO, um erro sem tradução própria.
  const servidor = net.createServer();
  const coletores = pastaComGancho(() => {
    fs.rmSync(path.join(raiz, "atas/b.md"));
    servidor.listen(path.join(raiz, "atas/b.md"));
  });
  try {
    const r =await coletar(connectionId, { env: envPasta, coletores });
    assert.deepEqual(contagem(r), { novos: 1, atualizados: 0, iguais: 0, erro: null });
    assert.deepEqual(r!.avisos, ["Arquivo b.md pulado: erro ENXIO."]);
    assert.deepEqual(repo.listSources(projectId).map((s) => s.name), ["a.md"]);
  } finally {
    servidor.close();
  }
});

test("pasta: mudança que só troca a data de mudança de atributos (ctime) faz o arquivo ser lido de novo", async () => {
  const { raiz, env: envPasta } = raizFalsa({ "atas/a.md": "# A1" });
  const arquivo = path.join(raiz, "atas/a.md");
  const fixa = 1_700_000_000; // mesma data de modificação antes e depois
  fs.utimesSync(arquivo, fixa, fixa);
  const { connectionId } = fonteDePasta("atas", { escopo_padrao: { projeto: "demo" } });
  assert.deepEqual(contagem(await coletar(connectionId, { env: envPasta })), { novos: 1, atualizados: 0, iguais: 0, erro: null });
  const antes = fs.statSync(arquivo);
  await new Promise((ok) => setTimeout(ok, 20));
  // Mesmo tamanho, mesmo inode e mesma data de modificação: só o ctime denuncia a troca.
  fs.writeFileSync(arquivo, "# A2");
  fs.utimesSync(arquivo, fixa, fixa);
  const depois = fs.statSync(arquivo);
  assert.deepEqual([depois.size, depois.mtimeMs, depois.ino], [antes.size, antes.mtimeMs, antes.ino]);
  assert.notEqual(depois.ctimeMs, antes.ctimeMs);
  assert.deepEqual(contagem(await coletar(connectionId, { env: envPasta })), { novos: 0, atualizados: 1, iguais: 0, erro: null });
});

test("pasta: aviso de arquivo pulado passa pelo filtro de segredos antes de ser gravado", async () => {
  const segredo = "segredo-de-teste-456";
  const { raiz, env: envPasta } = raizFalsa({ "atas/a.md": "# A", [`atas/${segredo}.md`]: "# B" });
  const fora = fs.mkdtempSync(path.join(os.tmpdir(), "ea-fora-"));
  fs.writeFileSync(path.join(fora, "b.md"), "de fora");
  const { connectionId } = fonteDePasta("atas", { escopo_padrao: { projeto: "demo" } });
  const coletores = pastaComGancho(() => {
    fs.rmSync(path.join(raiz, `atas/${segredo}.md`));
    fs.symlinkSync(path.join(fora, "b.md"), path.join(raiz, `atas/${segredo}.md`));
  });
  const r = await coletar(connectionId, { env: { ...envPasta, GITHUB_TOKEN: segredo }, coletores });
  assert.deepEqual(r!.avisos, ["Arquivo ***.md pulado: virou um atalho (link)."]);
  assert.ok(!JSON.stringify(conns.toConexao(conns.getConnectionRow(connectionId)!).ultima_coleta).includes(segredo));
});

test("pasta: erro de verdade ao gravar um item para a coleta, em vez de virar só aviso", async () => {
  const { env: envPasta } = raizFalsa({ "atas/a.md": "# A", "atas/b.md": "# B", "atas/c.md": "# C" });
  const { connectionId } = fonteDePasta("atas", { escopo_padrao: { projeto: "demo" } });
  const coletores = pastaComGancho((itens) => {
    itens.find((i) => i.id_externo === "b.md")!.arquivo!.abrir = async () => {
      throw new Error("disco indisponível (teste)");
    };
  });
  const r = await coletar(connectionId, { env: envPasta, coletores });
  assert.equal(r!.erro, "disco indisponível (teste)");
  assert.deepEqual(r!.avisos, []);
  assert.equal(conns.toConexao(conns.getConnectionRow(connectionId)!).estado, "erro");
  // Com o disco de volta, a coleta seguinte lê o que faltou.
  const deNovo = await coletar(connectionId, { env: envPasta });
  assert.equal(deNovo!.erro, null);
  assert.equal(deNovo!.novos + deNovo!.iguais, 3);
  assert.deepEqual(provisorios(), []);
});

test("github-prs: mais PRs que o teto na mesma data entram todos em coletas seguidas, com aviso", async () => {
  const { projectId, connectionId } = fonteDePrs({ escopo_padrao: { projeto: "demo" } });
  const prs = Array.from({ length: 55 }, (_, i) => pr(i + 1, {}, { updated_at: "2026-12-02T09:00:00Z" }));
  const gh = githubFalso(prs.map((p) => p.issue), {}, Object.fromEntries(prs.map((p) => [p.issue.number, p.falso])));
  const primeira = await coletar(connectionId, { fetch: gh.fetch, env });
  assert.equal(primeira!.novos, 50);
  assert.deepEqual(primeira!.avisos, ["Teto de 50 pull requests por coleta atingido: os demais entram nas próximas coletas."]);
  const segunda = await coletar(connectionId, { fetch: gh.fetch, env });
  assert.deepEqual(contagem(segunda), { novos: 5, atualizados: 0, iguais: 0, erro: null });
  assert.deepEqual(segunda!.avisos, []);
  assert.deepEqual(contagem(await coletar(connectionId, { fetch: gh.fetch, env })), { novos: 0, atualizados: 0, iguais: 0, erro: null });
  assert.equal(repo.listSources(projectId).length, 55);
});

test("github-prs: PR cujo detalhe falha vira aviso; os outros entram e a fonte não fica em erro", async () => {
  const { projectId, connectionId } = fonteDePrs({ escopo_padrao: { projeto: "demo" } });
  const [p1, p2, p3] = [pr(1), pr(2), pr(3)];
  const gh = githubFalso([p1.issue, p2.issue, p3.issue], {}, { 1: p1.falso, 3: p3.falso });
  const r = await coletar(connectionId, { fetch: gh.fetch, env });
  assert.deepEqual(contagem(r), { novos: 2, atualizados: 0, iguais: 0, erro: null });
  assert.equal(r!.avisos.length, 1);
  assert.match(r!.avisos[0], /^Pull request #2 pulado: GitHub respondeu 404/);
  assert.deepEqual(repo.listSources(projectId).map((s) => s.name).sort(), ["dono/repo#1 PR 1", "dono/repo#3 PR 3"]);
  assert.notEqual(conns.toConexao(conns.getConnectionRow(connectionId)!).estado, "erro");
});

// ---------- filtro de nomes no envio ao Galileu ----------

const nomes = lerListaDeNomes("Fulano de Tal\nFulano\nAcme Ltda => o cliente\n");
const registro = {
  tipo: "decisao",
  titulo: "Reunião com o Fulano sobre a fila",
  conteudo: "A Acme Ltda pediu que a fila rode de hora em hora.",
  resumo_publico: "A fila de tarefas passa a rodar de hora em hora, a pedido do cliente.",
  tecnologias: ["SQLite"],
  dominio: "dev",
};
const pedidoDe = (s: { id: string; name: string; origin: string | null }) => ({
  registros: [registro],
  escopo: { sigilo: "publico" },
  fonte: { id: s.id, nome: s.name, origem: s.origin ?? "", tipo: "extract-anything" },
});

test("filtro de nomes, sigilo público: conteúdo da pasta sai sem nome no título nem no caminho", async () => {
  const { env: envPasta } = raizFalsa({ "atas/Fulano de Tal/reuniao.md": "# Reunião" });
  const { projectId, connectionId } = fonteDePasta("atas", { escopo_padrao: { sigilo: "publico" } });
  await coletar(connectionId, { env: envPasta });
  const [s] = repo.listSources(projectId);
  assert.equal(s.origin, "pasta:atas/Fulano de Tal/reuniao.md");

  const { cartoes, fonte: f } = montarCartoes(pedidoDe(s), nomes);
  assert.equal(f.titulo, "(nome removido)/reuniao.md");
  assert.equal(f.url, null, "endereço pasta: não é web");
  assert.equal(f.referencia, `extract-anything:${s.id}`);
  assert.equal(cartoes[0].titulo, "Reunião com o (nome removido) sobre a fila");
  assert.equal(cartoes[0].conteudo, "A o cliente pediu que a fila rode de hora em hora.");
  assert.ok(!JSON.stringify({ cartoes, f }).includes("Fulano"));
});

// Pull request não sai com sigilo=publico (a fonte recusa e o envio bloqueia, ver github-prs-sigilo.test.ts).
// Este teste confere a segunda barreira: se um pedido público com pull request chegasse ao filtro, nada de nome sairia.
test("filtro de nomes, sigilo público: pull request sai sem nome no título; endereço com nome não vai", async () => {
  const { projectId, connectionId } = fonteDePrs({ escopo_padrao: { sigilo: "kaisen" } });
  const limpo = pr(1, { title: "Ajuste pedido pelo Fulano" });
  const comNome = pr(2, { title: "Outro ajuste", html_url: "https://github.com/fulano/repo/pull/2" });
  await coletar(connectionId, { fetch: githubFalso([limpo.issue, comNome.issue], {}, { 1: limpo.falso, 2: comNome.falso }).fetch, env });

  const a = montarCartoes(pedidoDe(fonte(projectId, "dono/repo#1 Ajuste pedido pelo Fulano")), nomes).fonte;
  assert.equal(a.titulo, "dono/repo#1 Ajuste pedido pelo (nome removido)");
  assert.equal(a.url, "https://github.com/dono/repo/pull/1");
  const b = montarCartoes(pedidoDe(fonte(projectId, "dono/repo#2 Outro ajuste")), nomes).fonte;
  assert.equal(b.url, null);
  assert.ok(!JSON.stringify(b).toLowerCase().includes("fulano"));
});
