import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { montarCartoes } from "../destinos/galileu";
import { lerListaDeNomes } from "../destinos/nomes";
import { githubFalso, pr } from "./github-fake";
import type { RegraDeEscopo } from "./escopo";

// Banco temporário: DATA_DIR precisa existir antes de lib/config ser carregado. Repositório, pastas, pessoas e
// escopos fictícios.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ea-coletores-"));
const { db } = await import("../db");
const repo = await import("../repo");
const { csvDoProjeto } = await import("../export");
const { coletar } = await import("./collect");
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
  // O since é inclusivo: o PR 2, com a data igual ao cursor, volta e é reconhecido como igual.
  assert.deepEqual(contagem(await coletar(connectionId, { fetch: gh.fetch, env })), { novos: 0, atualizados: 1, iguais: 1, erro: null });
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

test("filtro de nomes, sigilo público: pull request sai sem nome no título; endereço com nome não vai", async () => {
  const { projectId, connectionId } = fonteDePrs({ escopo_padrao: { sigilo: "publico" } });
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
