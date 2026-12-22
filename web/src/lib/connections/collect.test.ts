import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { githubFalso, issue, pr } from "./github-fake";

// Banco temporário: DATA_DIR precisa existir antes de lib/config ser carregado.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ea-coleta-"));
const { db } = await import("../db");
const { createProject, listSources, getSource } = await import("../repo");
const { coletar } = await import("./collect");
const { createConnection, finishRun, getConnectionRow, listItems, listRuns, MAX_AVISOS, startRun, toConexao, validarEntrada } = await import("./repo");
const { ConfigInvalida } = await import("./types");

const TOKEN = "token-de-teste-123";
const env = { GITHUB_TOKEN: TOKEN };

function novaFonte() {
  const p = createProject(`Projeto ${Math.random()}`);
  const c = createConnection(p.id, {
    tipo: "github-issues",
    nome: "Issues fechadas",
    config: { repo: "dono/repo", labels: [], estado: "closed" },
    agenda_min: 60,
  });
  return { projectId: p.id, connectionId: c.id };
}

const jobsDeNormalizar = () =>
  (db().prepare("SELECT COUNT(*) AS n FROM jobs WHERE type = 'normalize'").get() as { n: number }).n;

test("coleta: itens viram conteúdos do projeto e entram na fila de normalização", async () => {
  const { projectId, connectionId } = novaFonte();
  const gh = githubFalso([issue(1), issue(2, { comments: 1 })], {
    2: [{ body: "um comentário", user: { login: "x" }, created_at: "2026-12-02T13:00:00Z" }],
  });
  const antes = jobsDeNormalizar();
  const r = await coletar(connectionId, { fetch: gh.fetch, env });

  assert.deepEqual({ novos: r!.novos, atualizados: r!.atualizados, iguais: r!.iguais, erro: r!.erro }, {
    novos: 2,
    atualizados: 0,
    iguais: 0,
    erro: null,
  });
  const fontes = listSources(projectId);
  assert.equal(fontes.length, 2);
  assert.equal(jobsDeNormalizar() - antes, 2);
  const s = fontes.find((f) => f.name === "dono/repo#2 Issue 2")!;
  assert.equal(s.kind, "document");
  assert.equal(s.origin, "https://github.com/dono/repo/issues/2");
  assert.match(fs.readFileSync(s.file_path!, "utf8"), /um comentário/);
  // Cursor = maior updated_at visto; a fonte fica agendada para daqui a agenda_min.
  const c = getConnectionRow(connectionId)!;
  assert.equal(c.cursor, "2026-12-02T12:00:00Z");
  assert.equal(c.collecting_since, null);
  assert.ok(c.next_run_at! > new Date(Date.now() + 59 * 60_000).toISOString());
});

test("idempotência: coletar 2 vezes seguidas não cria duplicata", async () => {
  const { projectId, connectionId } = novaFonte();
  const gh = githubFalso([issue(1), issue(2)]);
  await coletar(connectionId, { fetch: gh.fetch, env });
  const antes = jobsDeNormalizar();
  const r = await coletar(connectionId, { fetch: gh.fetch, env });

  assert.equal(r!.novos, 0);
  assert.equal(r!.atualizados, 0);
  // O since é inclusivo: a issue com updated_at igual ao cursor volta e é reconhecida como igual.
  assert.equal(r!.iguais, 1);
  assert.equal(new URL(gh.chamadas.at(-1)!.url).searchParams.get("since"), "2026-12-02T12:00:00Z");
  assert.equal(listSources(projectId).length, 2);
  assert.equal(jobsDeNormalizar(), antes, "nada novo na fila");
});

test("idempotência: mesmo item sem mudança de conteúdo não reprocessa, mesmo com updated_at novo", async () => {
  const { projectId, connectionId } = novaFonte();
  const gh = githubFalso([issue(1)]);
  await coletar(connectionId, { fetch: gh.fetch, env });
  gh.issues[0] = { ...gh.issues[0], updated_at: "2026-12-05T00:00:00Z" };
  const r = await coletar(connectionId, { fetch: gh.fetch, env });
  assert.equal(r!.iguais, 1);
  assert.equal(listSources(projectId).length, 1);
});

test("issue editada vira nova versão; a anterior sai da lista do projeto, mas continua guardada", async () => {
  const { projectId, connectionId } = novaFonte();
  const gh = githubFalso([issue(1), issue(2)]);
  await coletar(connectionId, { fetch: gh.fetch, env });
  const v1 = listSources(projectId).find((s) => s.name === "dono/repo#1 Issue 1")!;

  gh.issues[0] = { ...gh.issues[0], body: "Corpo editado", updated_at: "2026-12-06T00:00:00Z" };
  const r = await coletar(connectionId, { fetch: gh.fetch, env });
  assert.equal(r!.atualizados, 1);
  assert.equal(r!.novos, 0);

  const fontes = listSources(projectId);
  assert.equal(fontes.length, 2, "uma por issue");
  const v2 = fontes.find((s) => s.name === "dono/repo#1 Issue 1 (v2)")!;
  assert.ok(v2, "nova versão do conteúdo");
  assert.match(fs.readFileSync(v2.file_path!, "utf8"), /Corpo editado/);
  assert.ok(getSource(v1.id), "versão 1 não é apagada");
  assert.equal(listSources(projectId, { includeSuperseded: true }).length, 3);

  const itens = listItems(connectionId);
  assert.deepEqual(
    itens.filter((i) => i.id_externo === "1").map((i) => [i.versao, i.resultado]),
    [
      [2, "atualizado"],
      [1, "novo"],
    ],
  );
  assert.equal(toConexao(getConnectionRow(connectionId)!).itens_total, 2);
});

test("erro na coleta: grava o erro sem o token, solta a trava e a fonte fica em estado de erro", async () => {
  const { projectId, connectionId } = novaFonte();
  const gh = githubFalso([issue(1)]);
  gh.erro = { status: 401, message: `Bad credentials ${TOKEN}` };
  const r = await coletar(connectionId, { fetch: gh.fetch, env });
  assert.match(r!.erro!, /GitHub respondeu 401/);
  assert.ok(!r!.erro!.includes(TOKEN), "token mascarado");

  const conexao = toConexao(getConnectionRow(connectionId)!);
  assert.equal(conexao.estado, "erro");
  assert.equal(conexao.ultima_coleta!.ok, false);
  assert.equal(getConnectionRow(connectionId)!.collecting_since, null);
  assert.equal(listSources(projectId).length, 0);
});

test("sem token: a coleta falha com a mensagem para a tela", async () => {
  const { connectionId } = novaFonte();
  const r = await coletar(connectionId, { fetch: githubFalso([issue(1)]).fetch, env: {} });
  assert.match(r!.erro!, /Falta GITHUB_TOKEN no web\/.env/);
  assert.equal(toConexao(getConnectionRow(connectionId)!).ultima_coleta!.erro, r!.erro);
});

test("avisos: o que a coleta pulou fica gravado sem o token, e a fonte não entra em estado de erro", async () => {
  const p = createProject(`Projeto ${Math.random()}`);
  const { id: connectionId } = createConnection(p.id, {
    tipo: "github-prs",
    nome: "Pull requests",
    config: { repo: "dono/repo", labels: [], estado: "all" },
    agenda_min: 60,
  });
  const [p1, p2] = [pr(1), pr(2)];
  const gh = githubFalso([p1.issue, p2.issue], {}, { 1: p1.falso, 2: p2.falso });
  gh.erroEm = { "/repos/dono/repo/pulls/1/files": { status: 422, message: `Falhou com ${TOKEN}` } };
  const r = await coletar(connectionId, { fetch: gh.fetch, env });

  assert.equal(r!.erro, null);
  assert.equal(r!.novos, 1);
  assert.equal(r!.avisos.length, 1);
  assert.match(r!.avisos[0], /^Pull request #1 pulado: GitHub respondeu 422/);
  assert.ok(!r!.avisos[0].includes(TOKEN), "token mascarado");
  const conexao = toConexao(getConnectionRow(connectionId)!);
  assert.notEqual(conexao.estado, "erro");
  assert.equal(conexao.ultima_coleta!.ok, true);
  assert.deepEqual(conexao.ultima_coleta!.avisos, r!.avisos);
  assert.equal(listSources(p.id).length, 1);
});

test("falha passageira do GitHub (502) no detalhe de um PR: a coleta para com erro e o PR entra na seguinte", async () => {
  const p = createProject(`Projeto ${Math.random()}`);
  const { id: connectionId } = createConnection(p.id, {
    tipo: "github-prs",
    nome: "Pull requests",
    config: { repo: "dono/repo", labels: [], estado: "all" },
    agenda_min: 60,
  });
  const prs = [1, 2, 3].map((n) => pr(n, {}, { updated_at: `2026-12-0${n}T10:00:00Z` }));
  const gh = githubFalso(prs.map((x) => x.issue), {}, Object.fromEntries(prs.map((x) => [x.issue.number, x.falso])));
  gh.erroEm = { "/repos/dono/repo/pulls/2": { status: 502, message: `Bad Gateway ${TOKEN}` } };
  const r1 = await coletar(connectionId, { fetch: gh.fetch, env });

  // Nada some em silêncio: a coleta falha à vista, sem o token, e o cursor não passa do PR 2.
  assert.match(r1!.erro!, /GitHub respondeu 502 em \/repos\/dono\/repo\/pulls\/2/);
  assert.ok(!r1!.erro!.includes(TOKEN), "token mascarado");
  assert.equal(toConexao(getConnectionRow(connectionId)!).estado, "erro");
  assert.equal(getConnectionRow(connectionId)!.cursor, null);

  gh.erroEm = {};
  const r2 = await coletar(connectionId, { fetch: gh.fetch, env });
  assert.equal(r2!.erro, null);
  assert.deepEqual(r2!.avisos, []);
  assert.deepEqual(
    listSources(p.id).map((s) => s.name).sort(),
    ["dono/repo#1 PR 1", "dono/repo#2 PR 2", "dono/repo#3 PR 3"],
  );
  assert.notEqual(toConexao(getConnectionRow(connectionId)!).estado, "erro");
});

test("avisos: guarda no máximo MAX_AVISOS por coleta e diz quantos ficaram de fora", () => {
  const { connectionId } = novaFonte();
  const zero = { novos: 0, atualizados: 0, iguais: 0 };
  const muitos = startRun(connectionId, new Date().toISOString());
  finishRun(muitos, zero, null, Array.from({ length: MAX_AVISOS + 5 }, (_, i) => `aviso ${i}`));
  const nenhum = startRun(connectionId, new Date(Date.now() + 1000).toISOString());
  finishRun(nenhum, zero, null);
  const [semAviso, comAvisos] = listRuns(connectionId).map((r) => ({ id: r.id, warnings: r.warnings }));
  assert.equal(semAviso.id, nenhum);
  assert.equal(semAviso.warnings, null);
  const guardados = JSON.parse(comAvisos.warnings!) as string[];
  assert.equal(guardados.length, MAX_AVISOS);
  assert.equal(guardados.at(-2), `aviso ${MAX_AVISOS - 2}`);
  assert.equal(guardados.at(-1), "… e mais 6 aviso(s)");
});

test("avisos: o teto é de 20 por coleta, para a tela não virar uma lista sem fim", () => {
  assert.equal(MAX_AVISOS, 20);
  const { connectionId } = novaFonte();
  const run = startRun(connectionId, new Date(Date.now() + 5000).toISOString());
  finishRun(run, { novos: 0, atualizados: 0, iguais: 0 }, null, Array.from({ length: 500 }, (_, i) => `aviso ${i}`));
  const guardados = JSON.parse(listRuns(connectionId).find((r) => r.id === run)!.warnings!) as string[];
  assert.equal(guardados.length, 20);
  assert.equal(guardados.at(-1), "… e mais 481 aviso(s)");
});

test("validarEntrada: POST completo e PATCH parcial", () => {
  assert.throws(
    () => validarEntrada({ tipo: "github-issues", nome: "", config: { repo: "x" }, agenda_min: 1 }, false),
    (err: unknown) => err instanceof ConfigInvalida && err.problems.length === 3,
  );
  assert.throws(
    () => validarEntrada({ tipo: "pasta", nome: "x", config: {} }, false),
    (err: unknown) => err instanceof ConfigInvalida && /ainda não tem coletor/.test(err.problems[0]),
  );
  const e = validarEntrada({ nome: "Novo nome", pausada: true }, true, "github-issues");
  assert.deepEqual(e, { nome: "Novo nome", pausada: true });
  assert.deepEqual(validarEntrada({ tipo: "github-issues", nome: "a", config: { repo: "d/r" } }, false), {
    tipo: "github-issues",
    nome: "a",
    agenda_min: 60,
    config: { repo: "d/r", labels: [], estado: "all" },
  });
});
