import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { PedidoGalileu } from "./galileu";

// Envio automático, sem banco do Galileu: o enviador é falso. Dados fictícios.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ea-destinos-envio-"));
const repo = await import("../repo");
const { db } = await import("../db");
const dest = await import("./repo");
const envio = await import("./envio");
const { EnvioBloqueado } = await import("./galileu");
const rotaFonte = await import("../../app/api/sources/[id]/route");
const rotaRevisao = await import("../../app/api/runs/[id]/answers/route");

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
const cartao = { tipo: "aprendizado", titulo: "Cache esquecido", problema: "O cache não era limpo.", resumo_publico: "Um cache antigo fez a tela mostrar dados velhos." };

type Opcoes = { escopo?: Record<string, string> | null; confianca?: "high" | "low"; quando?: "concluido" | "revisado"; mapa?: boolean };

function cenario({ escopo = { sigilo: "kaisen", dominio: "dev" }, confianca = "high", quando = "concluido", mapa = true }: Opcoes = {}) {
  const p = repo.createProject(`Projeto ${Math.random()}`, "", schema);
  const versao = repo.getVersion(repo.getProject(p.id)!.active_version_id!)!;
  const fonte = repo.insertSource({
    projectId: p.id,
    kind: "web",
    name: "Página de exemplo",
    origin: "https://exemplo.test/pagina",
    scope: escopo ? { status: "resolved", escopo, note: "escopo padrão da fonte" } : undefined,
  });
  const d = dest.createDestination(p.id, { tipo: "galileu", nome: "Cartões", enviar_quando: quando });
  if (mapa) dest.salvarMapa(d, versao.id, { ...dest.mapaDaVersao(d, versao.id)!.sugestao.mapa, fixos: {} });
  const run = concluir(fonte.id, versao.id, confianca);
  return { p, versao, fonte, d, run };
}

function concluir(sourceId: string, versionId: string, confianca: "high" | "low") {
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
    confidence: confianca,
    confidence_reasons: "[]",
    reused_from: null,
    reviewed: 0,
  });
  repo.updateRun(run.id, { status: "done", finished_at: new Date().toISOString() });
  return run;
}

const envios = (destinationId: string) => dest.listSends(destinationId);
const jobs = (sendId: string) =>
  (db().prepare("SELECT payload FROM jobs WHERE type = 'send'").all() as { payload: string }[]).filter((j) => JSON.parse(j.payload).sendId === sendId).length;

function enviadorFalso(falha?: Error) {
  const pedidos: PedidoGalileu[] = [];
  return {
    pedidos,
    enviadores: {
      galileu: async (p: PedidoGalileu) => {
        if (falha) throw falha;
        pedidos.push(p);
        return { ids: p.registros.map((_, i) => `gal-${i + 1}`), fonte: p.fonte.origem, trocas: 1 };
      },
    },
  };
}

test("envio automático: execução concluída entra na fila e chega ao destino com escopo e fonte", async () => {
  const { d, run, fonte } = cenario();
  envio.avaliarEnviosDaExecucao(run.id);
  const [e] = envios(d.id);
  assert.equal(e.estado, "na_fila");
  assert.equal(jobs(e.id), 1);

  const f = enviadorFalso();
  await envio.executarEnvio(e.id, f.enviadores);
  assert.equal(f.pedidos.length, 1);
  assert.deepEqual(f.pedidos[0].escopo, { sigilo: "kaisen", dominio: "dev" });
  assert.deepEqual(f.pedidos[0].fonte, { id: fonte.id, nome: "Página de exemplo", origem: "https://exemplo.test/pagina", tipo: "extract-anything" });
  assert.equal(f.pedidos[0].registros[0].titulo, "Cache esquecido");
  const [depois] = envios(d.id);
  assert.equal(depois.estado, "enviado");
  assert.deepEqual(depois.ids, ["gal-1"]);
  assert.equal(depois.nota, "1 registro(s) gravado(s); 1 nome(s) trocado(s)");

  // Avaliar de novo não reenvia.
  envio.avaliarEnviosDaExecucao(run.id);
  assert.equal(jobs(e.id), 1);
  await envio.executarEnvio(e.id, f.enviadores);
  assert.equal(f.pedidos.length, 1);
});

test("sem escopo: não envia; quando uma pessoa decide o escopo, entra na fila", async () => {
  const { d, run, fonte } = cenario({ escopo: null });
  envio.avaliarEnviosDaExecucao(run.id);
  const [e] = envios(d.id);
  assert.equal(e.estado, "sem_escopo");
  assert.equal(jobs(e.id), 0);
  const f = enviadorFalso();
  await envio.executarEnvio(e.id, f.enviadores);
  assert.equal(f.pedidos.length, 0);

  const r = await rotaFonte.POST(
    new Request("http://teste/api", { method: "POST", body: JSON.stringify({ action: "scope", escopo: { sigilo: "kaisen", dominio: "dev" } }) }),
    { params: Promise.resolve({ id: fonte.id }) },
  );
  assert.equal(r.status, 200);
  assert.equal(envios(d.id)[0].estado, "na_fila");
  assert.equal(jobs(e.id), 1);
});

test("escopo some depois de entrar na fila: o worker confere de novo e não envia", async () => {
  const { d, run, fonte } = cenario();
  envio.avaliarEnviosDaExecucao(run.id);
  db().prepare("UPDATE sources SET scope_status = 'needs_scope', scope = NULL WHERE id = ?").run(fonte.id);
  const f = enviadorFalso();
  await envio.executarEnvio(envios(d.id)[0].id, f.enviadores);
  assert.equal(f.pedidos.length, 0);
  assert.equal(envios(d.id)[0].estado, "sem_escopo");
});

test("sem mapa conferido: espera; ao conferir o mapa, as respostas prontas entram na fila", () => {
  const { d, run, versao } = cenario({ mapa: false });
  envio.avaliarEnviosDaExecucao(run.id);
  assert.equal(envios(d.id)[0].estado, "aguardando_mapa");
  dest.salvarMapa(d, versao.id, dest.mapaDaVersao(d, versao.id)!.sugestao.mapa);
  envio.avaliarEnviosDoDestino(d.id);
  assert.equal(envios(d.id)[0].estado, "na_fila");
});

test("depois da revisão: espera a revisão humana e sai quando ela termina", async () => {
  const { d, run } = cenario({ quando: "revisado", confianca: "low" });
  envio.avaliarEnviosDaExecucao(run.id);
  assert.equal(envios(d.id)[0].estado, "aguardando_revisao");
  assert.equal(envios(d.id)[0].nota, "1 resposta(s) esperando revisão");
  const r = await rotaRevisao.PUT(
    new Request("http://teste/api", { method: "PUT", body: JSON.stringify({ values: { cartoes: [cartao] } }) }),
    { params: Promise.resolve({ id: run.id }) },
  );
  assert.equal(r.status, 200);
  assert.equal(envios(d.id)[0].estado, "na_fila");
});

test("bloqueio e erro: bloqueado não tenta sozinho; erro pode voltar para a fila", async () => {
  const { d, run } = cenario();
  envio.avaliarEnviosDaExecucao(run.id);
  const id = envios(d.id)[0].id;
  await envio.executarEnvio(id, enviadorFalso(new EnvioBloqueado("lista de nomes proibidos vazia")).enviadores);
  assert.equal(envios(d.id)[0].estado, "bloqueado");
  assert.equal(envios(d.id)[0].nota, "lista de nomes proibidos vazia");

  envio.avaliarEnviosDaExecucao(run.id); // bloqueado é reavaliado
  assert.equal(envios(d.id)[0].estado, "na_fila");
  await assert.rejects(envio.executarEnvio(id, enviadorFalso(new Error("conexão recusada")).enviadores), /conexão recusada/);
  assert.equal(envios(d.id)[0].estado, "erro");
  assert.equal(envio.tentarDeNovo(d.id, id), true);
  assert.equal(envios(d.id)[0].estado, "na_fila");
  assert.equal(envio.tentarDeNovo(d.id, id), false);
});

test("só a execução mais recente conta; destino pausado não recebe", async () => {
  const { d, run, fonte, versao } = cenario();
  const nova = concluir(fonte.id, versao.id, "high");
  assert.equal(envio.avaliarEnvio(d, run.id), null);
  assert.equal(envio.avaliarEnvio(d, nova.id), "na_fila");

  const pausado = dest.updateDestination(d.id, { pausado: true })!;
  assert.equal(envio.avaliarEnvio(pausado, nova.id), null); // pausado não avalia; o que já estava na fila, o worker barra
  await envio.executarEnvio(envios(d.id)[0].id, enviadorFalso().enviadores);
  assert.equal(envios(d.id)[0].estado, "bloqueado");
  assert.match(envios(d.id)[0].nota ?? "", /pausado/);
});

test("mapa salvo inválido no banco: o worker confere de novo e bloqueia, sem enviar", async () => {
  const { d, run, versao } = cenario();
  const salvo = dest.getMapaSalvo(d.id, versao.id)!.mapa;
  const adulterado = { ...salvo, itens: [...salvo.itens.filter((i) => i.destino !== "dominio"), { destino: "dominio", origens: ["cartoes[].titulo"] }] };
  db().prepare("UPDATE destination_maps SET mapping = ? WHERE destination_id = ?").run(JSON.stringify(adulterado), d.id);
  envio.avaliarEnviosDaExecucao(run.id);
  const [e] = envios(d.id);
  const f = enviadorFalso();
  await envio.executarEnvio(e.id, f.enviadores);
  assert.equal(f.pedidos.length, 0);
  const [depois] = envios(d.id);
  assert.equal(depois.estado, "bloqueado");
  assert.match(depois.nota ?? "", /mapa salvo inválido.*"Domínio" não pode vir da resposta/);
});

test("mapa salvo com formato quebrado: bloqueado com nota, sem enviar", async () => {
  for (const mapping of ["{}", JSON.stringify({ itens: null, fixos: {} }), JSON.stringify({ itens: [], fixos: null }), "null", JSON.stringify({ itens: [{ destino: "titulo" }], fixos: {} })]) {
    const { d, run } = cenario();
    db().prepare("UPDATE destination_maps SET mapping = ? WHERE destination_id = ?").run(mapping, d.id);
    envio.avaliarEnviosDaExecucao(run.id);
    const [e] = envios(d.id);
    const f = enviadorFalso();
    await envio.executarEnvio(e.id, f.enviadores);
    assert.equal(f.pedidos.length, 0, mapping);
    const [depois] = envios(d.id);
    assert.equal(depois.estado, "bloqueado", mapping);
    assert.match(depois.nota ?? "", /mapa salvo inválido/, mapping);
  }
});
