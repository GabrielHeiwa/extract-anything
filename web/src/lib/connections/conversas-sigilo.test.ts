import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { PedidoGalileu } from "../destinos/galileu";
import { ambiente, apiDaPonte, ponteComMensagens } from "./whatsapp-fake";

// Conversa (WhatsApp ou canal) nunca sai com sigilo=publico: a fonte recusa e o envio confere de novo.
// Ponte, mensagens e escopos fictícios.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ea-conversas-sigilo-"));
const repo = await import("../repo");
const { db } = await import("../db");
const { coletar } = await import("./collect");
const { createConnection, deleteConnection } = await import("./repo");
const dest = await import("../destinos/repo");
const envio = await import("../destinos/envio");
const conexoes = await import("../../app/api/projects/[id]/connections/route");
const conexao = await import("../../app/api/connections/[id]/route");
const fonteApi = await import("../../app/api/sources/[id]/route");

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const pedido = (method: string, body: unknown) =>
  new Request("http://teste/api", { method, body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const whatsapp = (extra: Record<string, unknown> = {}) => ({ tipo: "whatsapp", nome: "Grupo de teste", config: { conversa: "time" }, ...extra });

test("fonte whatsapp: sigilo=publico no escopo padrão ou numa regra é recusado; interno é aceito", async () => {
  const p = repo.createProject(`Projeto ${Math.random()}`);
  const padrao = await conexoes.POST(pedido("POST", whatsapp({ escopo_padrao: { sigilo: "publico", dominio: "dev" } })), ctx(p.id));
  assert.equal(padrao.status, 400);
  assert.deepEqual((await padrao.json()).problems, ["escopo_padrao: conversa de WhatsApp não pode ter sigilo=publico"]);
  const regra = await conexoes.POST(pedido("POST", whatsapp({ regras_escopo: [{ label: "dia", escopo: { sigilo: "Publico" } }] })), ctx(p.id));
  assert.deepEqual((await regra.json()).problems, ["regras_escopo[1] (dia): conversa de WhatsApp não pode ter sigilo=publico"]);

  const ok = await conexoes.POST(pedido("POST", whatsapp({ escopo_padrao: { sigilo: "privado", dominio: "dev" } })), ctx(p.id));
  assert.equal(ok.status, 201);
  const { id } = await ok.json();
  const editar = await conexao.PATCH(pedido("PATCH", { escopo_padrao: { sigilo: "publico" } }), ctx(id));
  assert.equal(editar.status, 400);
  const salvo = db().prepare("SELECT scope_default FROM connections WHERE id = ?").get(id) as Record<string, string>;
  assert.deepEqual(JSON.parse(salvo.scope_default), { sigilo: "privado", dominio: "dev" });
});

const campos = { tipo: { type: "string" }, titulo: { type: "string" }, problema: { type: "string" }, resumo_publico: { type: "string" } };
const schema = { type: "object", properties: { cartoes: { type: "array", items: { type: "object", properties: campos } } } };
const cartao = { tipo: "aprendizado", titulo: "Reunião", problema: "Horário da reunião.", resumo_publico: "Reunião combinada para as 10h." };

function concluir(sourceId: string, versionId: string) {
  const run = repo.createRun(sourceId, versionId, "full");
  const hash = repo.loadQuestionnaire(repo.getVersion(versionId)!).byKey.get("cartoes")!.definitionHash;
  repo.insertAnswer({
    run_id: run.id, source_id: sourceId, version_id: versionId, question_key: "cartoes", definition_hash: hash, status: "answered",
    value: JSON.stringify([cartao]), original_value: null,
    evidence: "[]", confidence: "high", confidence_reasons: "[]", reused_from: null, reviewed: 0,
  });
  repo.updateRun(run.id, { status: "done", finished_at: new Date().toISOString() });
  return run;
}

test("envio: conversa de WhatsApp com sigilo=publico fica bloqueada, também no worker e depois de a fonte ser apagada", async () => {
  const p = repo.createProject(`Projeto ${Math.random()}`, "", schema);
  const versao = repo.getProject(p.id)!.active_version_id!;
  const d = dest.createDestination(p.id, { tipo: "galileu", nome: "Cartões", enviar_quando: "concluido" });
  dest.salvarMapa(d, versao, { ...dest.mapaDaVersao(d, versao)!.sugestao.mapa, fixos: {} });
  const ponte = ponteComMensagens([{ id: "M1", quando: "2026-03-02 09:15", texto: "Reunião às 10h." }]);
  const c = createConnection(p.id, { tipo: "whatsapp", nome: "Grupo de teste", config: { conversa: "time" }, agenda_min: 60 });
  await coletar(c.id, { env: ambiente(ponte.dados), fetch: apiDaPonte(ponte.dados).fetch });
  const s = repo.listSources(p.id)[0];

  // A tela recusa sigilo=publico (conversas-saida.test.ts); aqui a decisão já está gravada, como uma anterior à trava.
  const r = await fonteApi.POST(pedido("POST", { action: "scope", escopo: { sigilo: "publico", dominio: "dev" } }), ctx(s.id));
  assert.deepEqual([r.status, (await r.json()).problems], [400, [`escopo.sigilo: ${envio.SEM_PUBLICO_EM_CONVERSA}`]]);
  assert.ok(repo.decideScope(s.id, { sigilo: "publico", dominio: "dev" }, "gravado antes da trava"));
  envio.avaliarEnviosDaExecucao(concluir(s.id, versao).id);
  const estado = () => dest.listSends(d.id).find((e) => e.conteudo_id === s.id)!;
  assert.deepEqual([estado().estado, estado().nota], ["bloqueado", envio.SEM_PUBLICO_EM_CONVERSA]);
  assert.ok(!envio.SEM_PUBLICO_EM_CONVERSA.includes("time") && !envio.SEM_PUBLICO_EM_CONVERSA.includes("Reunião"));

  const pedidos: PedidoGalileu[] = [];
  const enviadores = { galileu: async (x: PedidoGalileu) => (pedidos.push(x), { ids: ["gal-1"], fonte: x.fonte.origem, trocas: 0 }) };
  db().prepare("UPDATE destination_sends SET status = 'na_fila' WHERE id = ?").run(estado().id);
  await envio.executarEnvio(estado().id, enviadores);
  assert.equal(estado().estado, "bloqueado");
  assert.equal(pedidos.length, 0);

  deleteConnection(c.id);
  envio.avaliarEnviosDoConteudo(s.id);
  assert.equal(estado().estado, "bloqueado");

  // Com sigilo interno, sai.
  db().prepare("UPDATE sources SET scope = ? WHERE id = ?").run(JSON.stringify({ sigilo: "privado", dominio: "dev" }), s.id);
  envio.avaliarEnviosDoConteudo(s.id);
  await envio.executarEnvio(estado().id, enviadores);
  assert.equal(estado().estado, "enviado");
  assert.equal(pedidos.length, 1);
});
