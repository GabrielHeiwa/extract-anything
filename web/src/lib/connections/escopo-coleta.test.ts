import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { githubFalso, issue } from "./github-fake";
import type { RegraDeEscopo } from "./escopo";

// Banco temporário: DATA_DIR precisa existir antes de lib/config ser carregado. Escopos e labels fictícios.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ea-escopo-"));
const { db } = await import("../db");
const repo = await import("../repo");
const { csvDoProjeto } = await import("../export");
const { coletar } = await import("./collect");
const conns = await import("./repo");
const { ConfigInvalida } = await import("./types");

const env = { GITHUB_TOKEN: "token-de-teste-123" };
const label = (name: string) => ({ name });
const REGRAS: RegraDeEscopo[] = [
  { label: "cliente:acme", escopo: { cliente: "acme" } },
  { label: "cliente:globex", escopo: { cliente: "globex" } },
];

function novaFonte(escopo: { escopo_padrao?: Record<string, string>; regras_escopo?: RegraDeEscopo[] } = {}) {
  const p = repo.createProject(`Projeto ${Math.random()}`);
  const c = conns.createConnection(p.id, {
    tipo: "github-issues",
    nome: "Issues fechadas",
    config: { repo: "dono/repo", labels: [], estado: "closed" },
    agenda_min: 60,
    ...escopo,
  });
  return { projectId: p.id, connectionId: c.id };
}

const fontePorTitulo = (projectId: string, n: number) => repo.listSources(projectId).find((s) => s.name.endsWith(`Issue ${n}`))!;
const escopoDe = (projectId: string, n: number) => {
  const s = fontePorTitulo(projectId, n);
  return { estado: s.scope_status, escopo: repo.scopeOf(s), nota: s.scope_note };
};

test("coleta: o escopo é gravado no conteúdo antes de qualquer job (padrão, regra de tag e conflito)", async () => {
  const { projectId, connectionId } = novaFonte({ escopo_padrao: { projeto: "demo" }, regras_escopo: REGRAS });
  // Retrato do conteúdo no instante em que cada job entra na fila.
  db().exec(`
    CREATE TEMP TABLE IF NOT EXISTS escopo_na_fila (source_id TEXT, scope TEXT, scope_status TEXT);
    CREATE TEMP TRIGGER IF NOT EXISTS retrato_do_escopo AFTER INSERT ON jobs BEGIN
      INSERT INTO escopo_na_fila SELECT id, scope, scope_status FROM sources
        WHERE id = json_extract(NEW.payload, '$.sourceId');
    END;`);
  const gh = githubFalso([
    issue(1),
    issue(2, { labels: [label("tipo:bug"), label("cliente:acme")] }),
    issue(3, { labels: [label("cliente:acme"), label("cliente:globex")] }),
  ]);
  const r = await coletar(connectionId, { fetch: gh.fetch, env });
  assert.equal(r!.erro, null);
  assert.equal(r!.novos, 3);

  assert.deepEqual(escopoDe(projectId, 1), {
    estado: "resolved",
    escopo: { projeto: "demo" },
    nota: "escopo padrão da fonte",
  });
  assert.deepEqual(escopoDe(projectId, 2), {
    estado: "resolved",
    escopo: { cliente: "acme", projeto: "demo" },
    nota: "regra do rótulo “cliente:acme” e escopo padrão da fonte",
  });
  assert.deepEqual(escopoDe(projectId, 3), {
    estado: "needs_scope",
    escopo: null,
    nota: "conflito: o rótulo “cliente:acme” diz cliente=acme e o rótulo “cliente:globex” diz cliente=globex",
  });

  const retratos = db().prepare("SELECT * FROM escopo_na_fila").all() as { source_id: string; scope: string | null; scope_status: string }[];
  assert.equal(retratos.length, 3, "um job de normalização por item");
  for (const ret of retratos) {
    assert.ok(ret.scope_status, "o conteúdo já tinha o escopo decidido quando o job entrou na fila");
    const atual = repo.getSource(ret.source_id)!;
    assert.equal(ret.scope, atual.scope);
    assert.equal(ret.scope_status, atual.scope_status);
  }
  db().exec("DROP TRIGGER retrato_do_escopo; DROP TABLE escopo_na_fila;");
});

test("ausência: sem padrão e sem regra que valha, o item fica visível em precisa de escopo", async () => {
  const { projectId, connectionId } = novaFonte({ regras_escopo: REGRAS });
  await coletar(connectionId, { fetch: githubFalso([issue(1)]).fetch, env });

  assert.deepEqual(escopoDe(projectId, 1), {
    estado: "needs_scope",
    escopo: null,
    nota: "nenhuma regra de rótulo vale para o item e a fonte não tem escopo padrão",
  });
  const c = conns.toConexao(conns.getConnectionRow(connectionId)!);
  assert.equal(c.sem_escopo, 1);
  assert.deepEqual(c.escopo_padrao, {});
  assert.deepEqual(c.regras_escopo, REGRAS);
  const [item] = conns.listItems(connectionId);
  assert.equal(item.escopo_estado, "precisa");
  assert.equal(item.escopo, null);

  const pendentes = conns.listarPendentesDeEscopo(projectId);
  assert.equal(pendentes.length, 1);
  assert.equal(pendentes[0].source_id, fontePorTitulo(projectId, 1).id);
  assert.equal(pendentes[0].conexao_nome, "Issues fechadas");
  assert.deepEqual(pendentes[0].tags, ["tipo:bug"]);
  assert.match(pendentes[0].motivo, /não tem escopo padrão/);
});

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

test("exportação: item sem escopo fica fora, coletado ou enviado à mão; o escopo é coluna obrigatória; a decisão libera o item", async () => {
  const { projectId, connectionId } = novaFonte({ regras_escopo: REGRAS });
  await coletar(connectionId, {
    fetch: githubFalso([issue(1, { labels: [label("cliente:acme")] }), issue(2)]).fetch,
    env,
  });
  // Upload manual e site também nascem sem escopo e ficam fora até alguém decidir.
  const manual = repo.insertSource({ projectId, kind: "document", name: "manual.txt", origin: "manual.txt" });
  const site = repo.insertSource({ projectId, kind: "web", name: "https://exemplo.test/pagina", origin: "https://exemplo.test/pagina" });
  const versionId = extracaoConcluida(projectId);

  const antes = csvDoProjeto(projectId, versionId);
  const linhas = antes.csv.replace(/^\uFEFF/, "").split("\r\n");
  assert.equal(linhas[0], "conteudo;tipo;escopo;assunto;assunto__confianca");
  assert.equal(antes.foraSemEscopo, 3);
  assert.equal(antes.exportados, 1);
  assert.equal(linhas.length, 2);
  assert.ok(linhas.some((l) => l.startsWith("dono/repo#1 Issue 1;document;cliente=acme;")));
  for (const nome of ["Issue 2", "manual.txt", "exemplo.test"]) assert.ok(!antes.csv.includes(nome), `${nome} sem escopo não sai`);

  const pendentes = conns.listarPendentesDeEscopo(projectId);
  assert.deepEqual(
    pendentes.map((p) => [p.titulo, p.enviado_a_mao]).sort(),
    [["dono/repo#2 Issue 2", false], ["https://exemplo.test/pagina", true], ["manual.txt", true]],
  );
  assert.ok(pendentes.filter((p) => p.enviado_a_mao).every((p) => /enviado à mão/.test(p.motivo)));

  const pendente = fontePorTitulo(projectId, 2);
  assert.equal(repo.decideScope(pendente.id, { cliente: "acme", projeto: "demo" }, "decidido por uma pessoa na tela"), true);
  assert.equal(repo.decideScope(manual.id, { projeto: "demo" }, "decidido por uma pessoa na tela"), true);
  assert.equal(repo.decideScope(site.id, { projeto: "site" }, "decidido por uma pessoa na tela"), true);
  const depois = csvDoProjeto(projectId, versionId);
  assert.equal(depois.foraSemEscopo, 0);
  assert.ok(depois.csv.includes("dono/repo#2 Issue 2;document;cliente=acme, projeto=demo;"));
  assert.ok(depois.csv.includes("manual.txt;document;projeto=demo;"));
  assert.ok(depois.csv.includes("https://exemplo.test/pagina;web;projeto=site;"));
  assert.equal(conns.listarPendentesDeEscopo(projectId).length, 0);
});

test("decisão: só vale para item que espera escopo", async () => {
  const { projectId, connectionId } = novaFonte({ escopo_padrao: { projeto: "demo" } });
  await coletar(connectionId, { fetch: githubFalso([issue(1)]).fetch, env });
  const resolvido = fontePorTitulo(projectId, 1);
  assert.equal(repo.decideScope(resolvido.id, { projeto: "outro" }, "x"), false);
  assert.deepEqual(repo.scopeOf(repo.getSource(resolvido.id)!), { projeto: "demo" });
  const manual = repo.insertSource({ projectId, kind: "document", name: "manual.txt", origin: "manual.txt" });
  assert.equal(repo.getSource(manual.id)!.scope_status, "needs_scope", "conteúdo enviado à mão nasce sem escopo");
  assert.equal(repo.decideScope(manual.id, { projeto: "demo" }, "x"), true);
  assert.equal(repo.decideScope(manual.id, { projeto: "outro" }, "x"), false, "decidido uma vez, não muda mais por aqui");
  assert.deepEqual(repo.scopeOf(repo.getSource(manual.id)!), { projeto: "demo" });
});

test("regras novas resolvem os pendentes e não mexem em quem já tem escopo", async () => {
  const { projectId, connectionId } = novaFonte({ regras_escopo: REGRAS });
  await coletar(connectionId, { fetch: githubFalso([issue(1, { labels: [label("cliente:acme")] }), issue(2)]).fetch, env });
  const cursorAntes = conns.getConnectionRow(connectionId)!.cursor;
  assert.equal(escopoDe(projectId, 2).estado, "needs_scope");

  conns.updateConnection(connectionId, { escopo_padrao: { projeto: "demo" }, regras_escopo: [] });
  assert.deepEqual(escopoDe(projectId, 2), { estado: "resolved", escopo: { projeto: "demo" }, nota: "escopo padrão da fonte" });
  assert.deepEqual(escopoDe(projectId, 1).escopo, { cliente: "acme" }, "o escopo já gravado não muda");
  assert.equal(conns.getConnectionRow(connectionId)!.cursor, cursorAntes, "mudar o escopo não recoleta nada");
});

test("regras novas que ainda não resolvem atualizam o motivo do pendente", async () => {
  const { projectId, connectionId } = novaFonte();
  await coletar(connectionId, {
    fetch: githubFalso([issue(1, { labels: [label("cliente:acme"), label("cliente:globex")] })]).fetch,
    env,
  });
  assert.match(escopoDe(projectId, 1).nota!, /não tem escopo padrão/);
  conns.updateConnection(connectionId, { regras_escopo: REGRAS });
  assert.deepEqual(escopoDe(projectId, 1).estado, "needs_scope");
  assert.match(escopoDe(projectId, 1).nota!, /^conflito:/);
});

test("validarEntrada: valida escopo padrão e regras por label", () => {
  const base = { tipo: "github-issues", nome: "x", config: { repo: "dono/repo" } };
  const e = conns.validarEntrada(
    { ...base, escopo_padrao: { projeto: "demo" }, regras_escopo: [{ label: "cliente:acme", escopo: { cliente: "acme" } }] },
    false,
  );
  assert.deepEqual(e.escopo_padrao, { projeto: "demo" });
  assert.deepEqual(e.regras_escopo, [{ label: "cliente:acme", escopo: { cliente: "acme" } }]);
  assert.throws(
    () => conns.validarEntrada({ ...base, escopo_padrao: { Projeto: "demo" }, regras_escopo: [{ label: "", escopo: {} }] }, false),
    (err: unknown) => {
      assert.ok(err instanceof ConfigInvalida);
      assert.ok(err.problems.some((p) => p.startsWith("escopo_padrao:")));
      assert.ok(err.problems.some((p) => p.startsWith("regras_escopo[1]:")));
      return true;
    },
  );
});

test("migração: coleta e upload manual anteriores às regras ficam pendentes e fora do CSV", async () => {
  const { projectId, connectionId } = novaFonte();
  await coletar(connectionId, { fetch: githubFalso([issue(1)]).fetch, env });
  const item = fontePorTitulo(projectId, 1);
  repo.insertSource({ projectId, kind: "document", name: "anexo.txt", origin: "anexo.txt" });
  const versionId = extracaoConcluida(projectId);
  // Reabre uma cópia do banco sem as colunas de escopo, como na primeira atualização.
  const { DB_PATH } = await import("../config");
  const { default: Database } = await import("better-sqlite3");
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), "ea-anterior-"));
  const destino = path.join(pasta, path.basename(DB_PATH));
  await db().backup(destino);
  const antiga = new Database(destino);
  antiga.exec("ALTER TABLE sources DROP COLUMN scope; ALTER TABLE sources DROP COLUMN scope_status; ALTER TABLE sources DROP COLUMN scope_note");
  antiga.exec("ALTER TABLE connections DROP COLUMN scope_default; ALTER TABLE connections DROP COLUMN scope_rules");
  antiga.close();
  const { execFileSync } = await import("node:child_process");
  const programa = `
    import { db } from "./src/lib/db.ts";
    import { csvDoProjeto } from "./src/lib/export.ts";
    console.log(JSON.stringify(csvDoProjeto(process.env.PROJETO, process.env.VERSAO)));
    db().close();
  `;
  const output = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", programa], {
    env: { ...process.env, DATA_DIR: pasta, PROJETO: projectId, VERSAO: versionId },
  });
  const r = JSON.parse(output.toString());
  assert.equal(r.foraSemEscopo, 2);
  assert.equal(r.exportados, 0);
  assert.ok(!r.csv.includes(item.name));
  assert.ok(!r.csv.includes("anexo.txt"));
});

test("o bloqueio de exportação sobrevive à exclusão da fonte", async () => {
  const { projectId, connectionId } = novaFonte();
  await coletar(connectionId, { fetch: githubFalso([issue(1)]).fetch, env });
  const versionId = extracaoConcluida(projectId);
  conns.deleteConnection(connectionId);
  const [item] = conns.listarPendentesDeEscopo(projectId);
  assert.equal(item.conexao_nome, null);
  assert.equal(csvDoProjeto(projectId, versionId).exportados, 0);
  assert.ok(repo.decideScope(item.source_id, { projeto: "demo" }, "manual"));
  assert.equal(csvDoProjeto(projectId, versionId).exportados, 1);
});

test("migração: item de fonte excluída antes da atualização fica pendente como coletado; upload manual e site, como enviados à mão", async () => {
  const { projectId, connectionId } = novaFonte();
  await coletar(connectionId, { fetch: githubFalso([issue(1)]).fetch, env });
  const item = fontePorTitulo(projectId, 1);
  const manual = repo.insertSource({ projectId, kind: "document", name: "anexo.txt", origin: "anexo.txt" });
  const site = repo.insertSource({ projectId, kind: "web", name: "https://exemplo.test/pagina", origin: "https://exemplo.test/pagina" });
  const versionId = extracaoConcluida(projectId);
  // A fonte some antes da atualização: connection_items vai junto e só sobra o conteúdo.
  conns.deleteConnection(connectionId);
  const { DB_PATH } = await import("../config");
  const { default: Database } = await import("better-sqlite3");
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), "ea-orfao-"));
  const destino = path.join(pasta, path.basename(DB_PATH));
  await db().backup(destino);
  const antiga = new Database(destino);
  assert.equal((antiga.prepare("SELECT COUNT(*) AS n FROM connection_items WHERE source_id = ?").get(item.id) as { n: number }).n, 0);
  antiga.exec("ALTER TABLE sources DROP COLUMN scope; ALTER TABLE sources DROP COLUMN scope_status; ALTER TABLE sources DROP COLUMN scope_note");
  antiga.exec("ALTER TABLE connections DROP COLUMN scope_default; ALTER TABLE connections DROP COLUMN scope_rules");
  antiga.close();
  const { execFileSync } = await import("node:child_process");
  const programa = `
    import { db } from "./src/lib/db.ts";
    import { csvDoProjeto } from "./src/lib/export.ts";
    import { listarPendentesDeEscopo } from "./src/lib/connections/repo.ts";
    const estados = Object.fromEntries(
      db().prepare("SELECT id, scope_status FROM sources WHERE project_id = ?").all(process.env.PROJETO).map((s) => [s.id, s.scope_status]),
    );
    const pendentes = Object.fromEntries(
      listarPendentesDeEscopo(process.env.PROJETO).map((p) => [p.source_id, { conexao: p.conexao_nome, aMao: p.enviado_a_mao, motivo: p.motivo }]),
    );
    console.log(JSON.stringify({ estados, pendentes, csv: csvDoProjeto(process.env.PROJETO, process.env.VERSAO) }));
    db().close();
  `;
  const output = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", programa], {
    env: { ...process.env, DATA_DIR: pasta, PROJETO: projectId, VERSAO: versionId },
  });
  const r = JSON.parse(output.toString());
  for (const s of [item, manual, site]) assert.equal(r.estados[s.id], "needs_scope", s.name);
  assert.deepEqual(r.pendentes[item.id], { conexao: null, aMao: false, motivo: "coletado antes da configuração de escopo" });
  for (const s of [manual, site]) {
    assert.equal(r.pendentes[s.id].aMao, true, s.name);
    assert.match(r.pendentes[s.id].motivo, /enviado à mão/);
  }
  assert.equal(r.csv.foraSemEscopo, 3);
  assert.equal(r.csv.exportados, 0);
});
