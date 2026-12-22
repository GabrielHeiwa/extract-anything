import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { githubFalso, issue } from "./github-fake";

// Rotas da API de escopo, chamadas direto (sem servidor). Escopos e labels fictícios.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ea-escopo-api-"));
const repo = await import("../repo");
const { coletar } = await import("./collect");
const { createConnection } = await import("./repo");
const fonte = await import("../../app/api/sources/[id]/route");
const pendentes = await import("../../app/api/projects/[id]/pending-scope/route");
const conexoes = await import("../../app/api/projects/[id]/connections/route");

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const post = (body: unknown) =>
  new Request("http://teste/api", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });

async function projetoComPendente() {
  const p = repo.createProject(`Projeto ${Math.random()}`);
  const c = createConnection(p.id, {
    tipo: "github-issues",
    nome: "Issues fechadas",
    config: { repo: "dono/repo", labels: [], estado: "closed" },
    agenda_min: 60,
    regras_escopo: [{ label: "cliente:acme", escopo: { cliente: "acme" } }],
  });
  await coletar(c.id, {
    fetch: githubFalso([issue(1, { labels: [{ name: "cliente:acme" }] }), issue(2)]).fetch,
    env: { GITHUB_TOKEN: "token-de-teste-123" },
  });
  const [resolvido, pendente] = [1, 2].map((n) => repo.listSources(p.id).find((s) => s.name.endsWith(`Issue ${n}`))!);
  return { projectId: p.id, resolvido, pendente };
}

test("API: lista os pendentes e decide o escopo de um item pendente", async () => {
  const { projectId, pendente } = await projetoComPendente();
  const lista = await (await pendentes.GET(new Request("http://teste/api"), ctx(projectId))).json();
  assert.deepEqual(
    lista.map((i: { source_id: string }) => i.source_id),
    [pendente.id],
  );

  const r = await fonte.POST(post({ action: "scope", escopo: { cliente: "acme", projeto: "demo" } }), ctx(pendente.id));
  assert.equal(r.status, 200);
  assert.deepEqual(repo.scopeOf(repo.getSource(pendente.id)!), { cliente: "acme", projeto: "demo" });
  assert.equal(repo.getSource(pendente.id)!.scope_note, "decidido por uma pessoa na tela");
  assert.deepEqual(await (await pendentes.GET(new Request("http://teste/api"), ctx(projectId))).json(), []);
});

test("API: escopo vazio ou inválido é 400; item que não espera escopo é 409", async () => {
  const { resolvido, pendente } = await projetoComPendente();
  const vazio = await fonte.POST(post({ action: "scope", escopo: {} }), ctx(pendente.id));
  assert.equal(vazio.status, 400);
  assert.match((await vazio.json()).problems[0], /pelo menos um par/);
  const invalido = await fonte.POST(post({ action: "scope", escopo: { Cliente: "acme" } }), ctx(pendente.id));
  assert.equal(invalido.status, 400);
  assert.equal(repo.getSource(pendente.id)!.scope_status, "needs_scope");

  const jaTem = await fonte.POST(post({ action: "scope", escopo: { cliente: "outra" } }), ctx(resolvido.id));
  assert.equal(jaTem.status, 409);
  assert.deepEqual(repo.scopeOf(repo.getSource(resolvido.id)!), { cliente: "acme" });
});

test("API: criar fonte com escopo inválido é 400 com a lista de problemas", async () => {
  const p = repo.createProject(`Projeto ${Math.random()}`);
  const r = await conexoes.POST(
    post({
      tipo: "github-issues",
      nome: "x",
      config: { repo: "dono/repo" },
      escopo_padrao: { projeto: "com espaço" },
      regras_escopo: [{ label: "cliente:acme", escopo: {} }],
    }),
    ctx(p.id),
  );
  assert.equal(r.status, 400);
  const body = await r.json();
  assert.ok(body.problems.some((x: string) => x.startsWith("escopo_padrao:")));
  assert.ok(body.problems.some((x: string) => x.includes("pelo menos um par")));
});
