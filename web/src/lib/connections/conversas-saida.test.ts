import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ambiente, apiDaPonte, ponteComMensagens } from "./whatsapp-fake";
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ea-conversas-sigilo-"));
const repo = await import("../repo");
const { coletar } = await import("./collect");
const fonteApi = await import("../../app/api/sources/[id]/route");

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const pedido = (method: string, body: unknown) =>
  new Request("http://teste/api", { method, body: JSON.stringify(body), headers: { "content-type": "application/json" } });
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

const conns = await import("./repo");
const csvApi = await import("../../app/api/projects/[id]/export/route");

for (const erro of ["Sessão não encontrada. Reconectando.", "Servidor sem mídia disponível temporariamente."]) {
  test("WhatsApp: falha temporária não pode descartar áudio. " + erro, async () => {
    const p = repo.createProject("Demonstração " + Math.random());
    const c = conns.createConnection(p.id, { tipo: "whatsapp", nome: "Demo", config: { conversa: "time" }, agenda_min: 60 });
    const ponte = ponteComMensagens([
      { id: "a", quando: "2026-03-02 11:00", midia: "audio" },
      { id: "b", quando: "2026-03-09 12:00", texto: "Dia seguinte à janela." },
    ]);
    const env = ambiente(ponte.dados);
    const falha = await coletar(c.id, { env, fetch: apiDaPonte(ponte.dados, { erro }).fetch });
    const cursor = conns.getConnectionRow(c.id)!.cursor;
    const ok = apiDaPonte(ponte.dados);
    const retomada = await coletar(c.id, { env, fetch: ok.fetch });
    assert.equal(retomada!.erro, null);
    assert.deepEqual({
      parou: !!falha!.erro, cursor, pedidos: ok.chamadas.length,
      itens: repo.listSources(p.id).map((s) => s.kind).sort(),
    }, { parou: true, cursor: null, pedidos: 1, itens: ["audio", "document", "document"] });
  });
}

for (const tipo of ["whatsapp", "canal-openbot"] as const) {
  for (const apagada of [false, true]) {
    for (const sigilo of ["publico", "privado"]) {
      test(tipo + " no CSV do projeto após decisão manual, sigilo=" + sigilo + ", fonte apagada=" + apagada, async () => {
        const p = repo.createProject("Demonstração " + Math.random(), "", schema);
        const versao = repo.getProject(p.id)!.active_version_id!;
        const config = tipo === "whatsapp" ? { conversa: "time" } : { canal: "time", agrupar: "conversa" };
        const c = conns.createConnection(p.id, { tipo, nome: "Demo", config, agenda_min: 60 });
        const ponte = ponteComMensagens([
          { id: "a", quando: "2026-03-02 12:00", midia: "audio", baixado: "teste" },
          { id: "b", quando: "2026-03-02 12:05", texto: "Exemplo." },
        ]);
        const env = ambiente(ponte.dados, { COLETOR_CANAL_OPENBOT_PASTA: ponte.dados, COLETOR_CANAL_OPENBOT_CANAIS: "time" });
        fs.writeFileSync(path.join(ponte.dados, "time.jsonl"), JSON.stringify({
          id: "um", data: "2026-03-02T12:05:00Z", texto: "Exemplo.", conversa: "ensaio",
        }));
        const r = await coletar(c.id, { env, fetch: apiDaPonte(ponte.dados).fetch });
        assert.equal(r!.erro, null);
        const itens = repo.listSources(p.id);
        assert.equal(itens.length, tipo === "whatsapp" ? 2 : 1);
        if (apagada) conns.deleteConnection(c.id);
        for (const s of itens) {
          assert.equal(s.scope_status, "needs_scope");
          concluir(s.id, versao);
          const m = await fonteApi.POST(pedido("POST", { action: "scope", escopo: { sigilo, dominio: "dev" } }), ctx(s.id));
          if (sigilo === "privado") assert.equal(m.status, 200);
          else assert.ok([200, 400, 409, 422].includes(m.status));
        }
        const rCsv = await csvApi.GET(new Request("http://teste/api/projects/" + p.id + "/export"), ctx(p.id));
        assert.equal(rCsv.status, 200);
        const csv = await rCsv.text();
        const linhas = csv.split("\n").filter((l) => l.includes(cartao.titulo));
        assert.equal(linhas.length, sigilo === "publico" ? 0 : itens.length);
        assert.ok(!csv.includes("sigilo=publico"));
      });
    }
  }
}
