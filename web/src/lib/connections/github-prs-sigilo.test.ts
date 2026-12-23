import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { PedidoGalileu } from "../destinos/galileu";
import { githubFalso, pr } from "./github-fake";

// Conteúdo de pull request nunca sai com sigilo=publico: a fonte recusa e o envio confere de novo.
// Repositório, pull requests e escopos fictícios; nada chama um GitHub de verdade.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ea-prs-sigilo-"));
const repo = await import("../repo");
const { db } = await import("../db");
const { coletar } = await import("./collect");
const { createConnection, deleteConnection } = await import("./repo");
const dest = await import("../destinos/repo");
const envio = await import("../destinos/envio");
const conexoes = await import("../../app/api/projects/[id]/connections/route");
const conexao = await import("../../app/api/connections/[id]/route");
const fonteApi = await import("../../app/api/sources/[id]/route");

const env = { GITHUB_TOKEN: "token-de-teste-123" };
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const pedido = (method: string, body: unknown) =>
  new Request("http://teste/api", { method, body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const prs = (extra: Record<string, unknown> = {}) => ({
  tipo: "github-prs",
  nome: "Pull requests",
  config: { repo: "dono/repo" },
  ...extra,
});

test("fonte de pull requests: sigilo=publico no escopo padrão ou numa regra é recusado (criar e editar)", async () => {
  const p = repo.createProject(`Projeto ${Math.random()}`);
  const padrao = await conexoes.POST(pedido("POST", prs({ escopo_padrao: { sigilo: "publico", dominio: "dev" } })), ctx(p.id));
  assert.equal(padrao.status, 400);
  assert.deepEqual((await padrao.json()).problems, ["escopo_padrao: conteúdo de pull request não pode ter sigilo=publico"]);

  const regra = await conexoes.POST(
    pedido("POST", prs({ regras_escopo: [{ label: "aberto", escopo: { sigilo: "Publico" } }] })),
    ctx(p.id),
  );
  assert.equal(regra.status, 400);
  assert.deepEqual((await regra.json()).problems, ["regras_escopo[1] (aberto): conteúdo de pull request não pode ter sigilo=publico"]);

  const ok = await conexoes.POST(pedido("POST", prs({ escopo_padrao: { sigilo: "kaisen", dominio: "dev" } })), ctx(p.id));
  assert.equal(ok.status, 201);
  const { id } = await ok.json();
  const editar = await conexao.PATCH(pedido("PATCH", { escopo_padrao: { sigilo: "publico" } }), ctx(id));
  assert.equal(editar.status, 400);
  const editarRegra = await conexao.PATCH(pedido("PATCH", { regras_escopo: [{ label: "doc", escopo: { sigilo: "publico" } }] }), ctx(id));
  assert.equal(editarRegra.status, 400);
  const salvo = db().prepare("SELECT scope_default, scope_rules FROM connections WHERE id = ?").get(id) as Record<string, string>;
  assert.deepEqual(JSON.parse(salvo.scope_default), { sigilo: "kaisen", dominio: "dev" });
  assert.deepEqual(JSON.parse(salvo.scope_rules), []);

  // As outras fontes seguem podendo ser públicas.
  const issues = await conexoes.POST(
    pedido("POST", { tipo: "github-issues", nome: "Issues", config: { repo: "dono/repo" }, escopo_padrao: { sigilo: "publico", dominio: "dev" } }),
    ctx(p.id),
  );
  assert.equal(issues.status, 201);
});

// ---------- envio ----------

const schema = {
  type: "object",
  properties: {
    cartoes: {
      type: "array",
      items: {
        type: "object",
        properties: { tipo: { type: "string" }, titulo: { type: "string" }, problema: { type: "string" }, resumo_publico: { type: "string" } },
      },
    },
  },
};
const cartao = { tipo: "aprendizado", titulo: "Fila de hora em hora", problema: "A fila rodava uma vez por dia.", resumo_publico: "A fila passa a rodar de hora em hora." };

function concluir(sourceId: string, versionId: string) {
  const run = repo.createRun(sourceId, versionId, "full");
  const hash = repo.loadQuestionnaire(repo.getVersion(versionId)!).byKey.get("cartoes")!.definitionHash;
  repo.insertAnswer({
    run_id: run.id,
    source_id: sourceId,
    version_id: versionId,
    question_key: "cartoes",
    definition_hash: hash,
    status: "answered",
    value: JSON.stringify([cartao]),
    original_value: null,
    evidence: "[]",
    confidence: "high",
    confidence_reasons: "[]",
    reused_from: null,
    reviewed: 0,
  });
  repo.updateRun(run.id, { status: "done", finished_at: new Date().toISOString() });
  return run;
}

function enviadorFalso() {
  const pedidos: PedidoGalileu[] = [];
  return { pedidos, enviadores: { galileu: async (p: PedidoGalileu) => (pedidos.push(p), { ids: ["gal-1"], fonte: p.fonte.origem, trocas: 0 }) } };
}

test("envio: pull request com sigilo=publico decidido por uma pessoa fica bloqueado, mesmo depois de a fonte ser apagada", async () => {
  const p = repo.createProject(`Projeto ${Math.random()}`, "", schema);
  const versao = repo.getProject(p.id)!.active_version_id!;
  const d = dest.createDestination(p.id, { tipo: "galileu", nome: "Cartões", enviar_quando: "concluido" });
  dest.salvarMapa(d, versao, { ...dest.mapaDaVersao(d, versao)!.sugestao.mapa, fixos: {} });

  // Sem escopo na fonte: os itens ficam esperando uma pessoa decidir. O segundo tem endereço fora do padrão,
  // e só o vínculo com a fonte conectada diz que é pull request.
  const c = createConnection(p.id, { tipo: "github-prs", nome: "Pull requests", config: { repo: "dono/repo", labels: [], estado: "all" }, agenda_min: 60 });
  const p1 = pr(1);
  const p2 = pr(2, { html_url: "https://exemplo.test/revisao/2" });
  await coletar(c.id, { fetch: githubFalso([p1.issue, p2.issue], {}, { 1: p1.falso, 2: p2.falso }).fetch, env });
  const [s1, s2] = [1, 2].map((n) => repo.listSources(p.id).find((s) => s.name.startsWith(`dono/repo#${n} `))!);
  assert.equal(s1.origin, "https://github.com/dono/repo/pull/1");
  assert.equal(s2.origin, "https://exemplo.test/revisao/2");

  // Para comparar: uma página comum com o mesmo escopo sai.
  const web = repo.insertSource({ projectId: p.id, kind: "web", name: "Página", origin: "https://exemplo.test/pagina" });
  const f = enviadorFalso();
  // A tela recusa sigilo=publico em pull request (teste da decisão manual, abaixo); aqui a decisão já está gravada,
  // como uma anterior à trava. A página comum segue pela tela.
  for (const s of [s1, s2]) assert.ok(repo.decideScope(s.id, { sigilo: "publico", dominio: "dev" }, "gravado antes da trava"), s.name);
  const r = await fonteApi.POST(pedido("POST", { action: "scope", escopo: { sigilo: "publico", dominio: "dev" } }), ctx(web.id));
  assert.equal(r.status, 200, web.name);
  for (const s of [s1, s2, web]) envio.avaliarEnviosDaExecucao(concluir(s.id, versao).id);
  const estado = (sourceId: string) => dest.listSends(d.id).find((e) => e.conteudo_id === sourceId)!;
  for (const s of [s1, s2]) {
    assert.equal(estado(s.id).estado, "bloqueado", s.name);
    assert.equal(estado(s.id).nota, envio.SEM_PUBLICO_EM_PR);
  }
  assert.equal(estado(web.id).estado, "na_fila");

  // Mesmo que alguém mexa no banco e ponha o envio na fila, o worker confere de novo e não envia.
  db().prepare("UPDATE destination_sends SET status = 'na_fila' WHERE id IN (?, ?)").run(estado(s1.id).id, estado(s2.id).id);
  for (const s of [s1, s2, web]) await envio.executarEnvio(estado(s.id).id, f.enviadores);
  assert.deepEqual(f.pedidos.map((x) => x.fonte.id), [web.id]);
  assert.equal(estado(s1.id).estado, "bloqueado");
  assert.equal(estado(s2.id).estado, "bloqueado");

  // Fonte apagada: o conteúdo fica e o vínculo some; o endereço de pull request ainda bloqueia.
  deleteConnection(c.id);
  envio.avaliarEnviosDoConteudo(s1.id);
  assert.equal(estado(s1.id).estado, "bloqueado");

  // Com outro sigilo, sai.
  db().prepare("UPDATE sources SET scope = ? WHERE id = ?").run(JSON.stringify({ sigilo: "kaisen", dominio: "dev" }), s1.id);
  envio.avaliarEnviosDoConteudo(s1.id);
  assert.equal(estado(s1.id).estado, "na_fila");
  await envio.executarEnvio(estado(s1.id).id, f.enviadores);
  assert.equal(estado(s1.id).estado, "enviado");
});

test("decisão manual: pull request com sigilo=publico é recusado com o motivo fixo, com a fonte ativa ou apagada; sigilo interno é aceito", async () => {
  const p = repo.createProject(`Projeto ${Math.random()}`, "", schema);
  const c = createConnection(p.id, { tipo: "github-prs", nome: "Pull requests", config: { repo: "dono/repo", labels: [], estado: "all" }, agenda_min: 60 });
  const [p1, p2, p3] = [pr(1), pr(2, { html_url: "https://exemplo.test/revisao/2" }), pr(3)];
  await coletar(c.id, { fetch: githubFalso([p1.issue, p2.issue, p3.issue], {}, { 1: p1.falso, 2: p2.falso, 3: p3.falso }).fetch, env });
  const [s1, s2, s3] = [1, 2, 3].map((n) => repo.listSources(p.id).find((s) => s.name.startsWith(`dono/repo#${n} `))!);
  const decidir = async (id: string, sigilo: string) => {
    const r = await fonteApi.POST(pedido("POST", { action: "scope", escopo: { sigilo, dominio: "dev" } }), ctx(id));
    return [r.status, (await r.json()).problems ?? null];
  };
  const recusa = [400, [`escopo.sigilo: ${envio.SEM_PUBLICO_EM_PR}`]];
  // Fonte ativa: o segundo tem endereço fora do padrão, e só o vínculo com a fonte diz que é pull request.
  assert.deepEqual(await decidir(s2.id, "publico"), recusa);
  assert.deepEqual(await decidir(s3.id, "privado"), [200, null]);
  // Fonte apagada: o endereço ainda recusa, e o item continua esperando escopo.
  deleteConnection(c.id);
  assert.deepEqual(await decidir(s1.id, "publico"), recusa);
  assert.equal(repo.getSource(s1.id)!.scope_status, "needs_scope");
  assert.deepEqual(await decidir(s1.id, "privado"), [200, null]);
});
