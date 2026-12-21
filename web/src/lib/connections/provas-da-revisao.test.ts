/**
 * Provas da revisão das fontes conectadas: cada teste reproduz um defeito achado na revisão (vermelho
 * antes da correção) e afirma o comportamento esperado.
 * Só dados inventados (dono/repo, pessoa-teste).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { githubFalso, issue } from "./github-fake";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ea-revisor-"));
const { db } = await import("../db");
const { createProject, createRun, updateRun, insertAnswer, listSources } = await import("../repo");
const { dashboardData, tableData } = await import("../dashboard");
const { coletar } = await import("./collect");
const { createConnection, getConnectionRow, validarEntrada } = await import("./repo");
const { TEMPLATES } = await import("../templates");

const env = { GITHUB_TOKEN: "token-de-teste-123" };

function novaFonte(schema?: unknown, estado: "closed" | "all" = "closed") {
  const p = createProject(`Projeto ${Math.random()}`, "", schema);
  const c = createConnection(p.id, {
    tipo: "github-issues",
    nome: "Fonte de prova",
    config: { repo: "dono/repo", labels: [], estado },
    agenda_min: 60,
  });
  return { project: p, connectionId: c.id };
}

const dia = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString().replace(".000Z", "Z");

test("PROVA 1: 500 pull requests antes de uma issue não podem travar a coleta para sempre", async () => {
  const { project, connectionId } = novaFonte(undefined, "all");
  // 500 PRs atualizados antes; a issue de verdade vem depois, na ordem de atualização.
  const prs = Array.from({ length: 500 }, (_, k) =>
    issue(1000 + k, { pull_request: {}, updated_at: dia(k + 1), state: "closed" }),
  );
  const real = issue(1, { updated_at: dia(900), state: "closed" });
  const gh = githubFalso([...prs, real]);

  const voltas: { novos: number; erro: string | null; cursor: string | null }[] = [];
  for (let i = 0; i < 5; i++) {
    const r = await coletar(connectionId, { fetch: gh.fetch, env });
    voltas.push({ novos: r!.novos, erro: r!.erro, cursor: getConnectionRow(connectionId)!.cursor });
  }
  console.log("PROVA 1, cinco coletas seguidas:", JSON.stringify(voltas));
  assert.equal(listSources(project.id).length, 1, "a issue nunca foi coletada: o cursor não anda quando o lote só tem PRs");
});

test("PROVA 2: repo com '..' não pode ser aceito nem mudar o endereço chamado no GitHub", async () => {
  let aceito = true;
  try {
    validarEntrada({ tipo: "github-issues", nome: "x", config: { repo: "../..", labels: [], estado: "all" }, agenda_min: 60 }, false);
  } catch {
    aceito = false;
  }
  let caminho = "(não chamou)";
  if (aceito) {
    const p = createProject(`Projeto ${Math.random()}`);
    const c = createConnection(p.id, {
      tipo: "github-issues",
      nome: "x",
      config: { repo: "../..", labels: [], estado: "all" },
      agenda_min: 60,
    });
    const gh = githubFalso([]);
    await coletar(c.id, { fetch: gh.fetch, env });
    caminho = gh.chamadas[0] ? new URL(gh.chamadas[0].url).pathname : caminho;
  }
  console.log(`PROVA 2: config aceita=${aceito}; caminho chamado com o token=${caminho}`);
  assert.equal(aceito, false, `repo "../.." foi aceito e a chamada autenticada foi para ${caminho} (fora de /repos/dono/repo)`);
});

test("PROVA 3: a versão antiga de uma issue editada sai do dashboard e da tabela", async () => {
  const { project, connectionId } = novaFonte(TEMPLATES.contratos.schema);
  const versionId = project.active_version_id!;
  const gh = githubFalso([issue(1)]);
  await coletar(connectionId, { fetch: gh.fetch, env });
  const v1 = listSources(project.id)[0];

  const extrair = (sourceId: string, valor: string) => {
    const run = createRun(sourceId, versionId, "incremental");
    insertAnswer({
      run_id: run.id,
      source_id: sourceId,
      version_id: versionId,
      question_key: "empresa",
      definition_hash: "h",
      status: "answered",
      value: JSON.stringify(valor),
      original_value: null,
      evidence: "[]",
      confidence: "high",
      confidence_reasons: "[]",
      reused_from: null,
      reviewed: 0,
    });
    updateRun(run.id, { status: "done" });
  };
  extrair(v1.id, "Empresa antiga");

  // A issue é editada na origem: vira a v2; a v1 fica guardada e some da lista.
  gh.issues[0] = issue(1, { body: "Corpo editado", updated_at: "2026-12-20T12:00:00Z" });
  const r = await coletar(connectionId, { fetch: gh.fetch, env });
  assert.equal(r!.atualizados, 1);
  const visiveis = listSources(project.id);
  assert.equal(visiveis.length, 1);
  extrair(visiveis[0].id, "Empresa nova");

  const dash = dashboardData(project.id, versionId);
  const tabela = tableData(project.id, versionId);
  const runsNoBanco = (db().prepare("SELECT COUNT(*) AS n FROM runs WHERE project_id = ?").get(project.id) as { n: number }).n;
  console.log(
    "PROVA 3:",
    JSON.stringify({
      conteudosVisiveis: dash.totals.sources,
      extraidosNoDashboard: dash.totals.extracted,
      linhasDaTabela: tabela.rows.length,
      nomes: tabela.rows.map((x) => (x.name === x.sourceId ? "(id cru, sem nome)" : x.name)),
      runsNoBanco,
    }),
  );
  assert.equal(dash.totals.extracted, 1, "o dashboard ainda conta a extração da versão antiga");
  assert.equal(tabela.rows.length, 1, "a tabela/CSV ainda traz a linha da versão antiga");
});

test("PROVA 4: excluir a fonte não pode trazer de volta as versões antigas como conteúdos atuais", async () => {
  const { project, connectionId } = novaFonte();
  const gh = githubFalso([issue(1)]);
  await coletar(connectionId, { fetch: gh.fetch, env });
  gh.issues[0] = issue(1, { body: "Corpo editado", updated_at: "2026-12-20T12:00:00Z" });
  await coletar(connectionId, { fetch: gh.fetch, env });
  const antes = listSources(project.id).map((s) => s.name);
  const { deleteConnection } = await import("./repo");
  deleteConnection(connectionId);
  const depois = listSources(project.id).map((s) => s.name);
  console.log("PROVA 4:", JSON.stringify({ antes, depois }));
  assert.equal(depois.length, antes.length, "depois de excluir a fonte, a v1 substituída voltou para a lista de conteúdos");
});
