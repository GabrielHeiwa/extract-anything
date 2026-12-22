import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

// Rotas da API de destinos, chamadas direto (sem servidor). Dados fictícios.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ea-destinos-api-"));
const repo = await import("../repo");
const destinos = await import("../../app/api/projects/[id]/destinations/route");
const destino = await import("../../app/api/destinations/[id]/route");
const mapa = await import("../../app/api/destinations/[id]/map/route");
const envios = await import("../../app/api/destinations/[id]/sends/route");

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const req = (method: string, body?: unknown, url = "http://teste/api") =>
  new Request(url, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { "content-type": "application/json" } });

const lista = (props: Record<string, unknown>) => ({
  type: "object",
  properties: { cartoes: { title: "Cartões", type: "array", items: { type: "object", properties: props } } },
});
const v1 = lista({
  tipo: { type: "string" },
  titulo: { type: "string" },
  problema: { type: "string" },
  resumo_publico: { type: "string" },
  tecnologias: { type: "array", items: { type: "string" } },
});

async function novoDestino() {
  const p = repo.createProject(`Projeto ${Math.random()}`, "", v1);
  const r = await destinos.POST(req("POST", { tipo: "galileu", nome: "Cartões de teste" }), ctx(p.id));
  assert.equal(r.status, 201);
  return { projeto: repo.getProject(p.id)!, d: await r.json() };
}

test("API: cria e lista destinos; entrada inválida volta 400 com os problemas", async () => {
  const { projeto, d } = await novoDestino();
  assert.equal(d.tipo, "galileu");
  assert.equal(d.enviar_quando, "revisado");
  assert.equal(d.mapa_conferido, false);
  const todos = await (await destinos.GET(req("GET"), ctx(projeto.id))).json();
  assert.deepEqual(todos.map((x: { id: string }) => x.id), [d.id]);

  const ruim = await destinos.POST(req("POST", { tipo: "ftp", nome: "", enviar_quando: "sempre" }), ctx(projeto.id));
  assert.equal(ruim.status, 400);
  assert.equal((await ruim.json()).problems.length, 3);
  assert.equal((await destinos.POST(req("POST", { tipo: "galileu", nome: "x" }), ctx("nao-existe"))).status, 404);
});

test("API: edita, pausa e apaga; o tipo não muda", async () => {
  const { d } = await novoDestino();
  const editado = await (await destino.PATCH(req("PATCH", { pausado: true, enviar_quando: "concluido" }), ctx(d.id))).json();
  assert.equal(editado.pausado, true);
  assert.equal(editado.enviar_quando, "concluido");
  assert.equal((await destino.PATCH(req("PATCH", { tipo: "outro" }), ctx(d.id))).status, 400);
  assert.equal((await destino.DELETE(req("DELETE"), ctx(d.id))).status, 200);
  assert.equal((await destino.GET(req("GET"), ctx(d.id))).status, 404);
});

test("API: mapa da versão ativa vem sugerido; só grava conferido e válido", async () => {
  const { d } = await novoDestino();
  const m = await (await mapa.GET(req("GET"), ctx(d.id))).json();
  assert.equal(m.salvo, null);
  assert.deepEqual(m.sugestao.mapa.itens.find((i: { destino: string }) => i.destino === "titulo").origens, ["cartoes[].titulo"]);
  assert.ok(m.sugestao.semPar.includes("dominio"));

  // Campo obrigatório sem par: não grava.
  const semResumo = {
    ...m.sugestao.mapa,
    itens: m.sugestao.mapa.itens.map((i: { destino: string }) => (i.destino === "resumo_publico" ? { ...i, origens: [] } : i)),
  };
  const ruim = await mapa.PUT(req("PUT", semResumo), ctx(d.id));
  assert.equal(ruim.status, 400);
  assert.deepEqual((await ruim.json()).problems, ['"Resumo público" é obrigatório: escolha um campo ou um valor fixo.']);

  const ok = await mapa.PUT(req("PUT", { ...m.sugestao.mapa, fixos: { dominio: "dev" } }), ctx(d.id));
  assert.equal(ok.status, 200);
  const salvo = await ok.json();
  assert.deepEqual(salvo.salvo.mapa.fixos, { dominio: "dev" });
  assert.equal((await (await destino.GET(req("GET"), ctx(d.id))).json()).mapa_conferido, true);
  assert.deepEqual(await (await envios.GET(req("GET"), ctx(d.id))).json(), []);
});

test("API: versão nova pede mapa de novo, parte do anterior e mostra o que sumiu", async () => {
  const { projeto, d } = await novoDestino();
  const m = await (await mapa.GET(req("GET"), ctx(d.id))).json();
  await mapa.PUT(req("PUT", { ...m.sugestao.mapa, fixos: { dominio: "dev" } }), ctx(d.id));
  const antiga = projeto.active_version_id!;

  repo.createVersion(projeto.id, lista({ tipo: { type: "string" }, titulo: { type: "string" }, resumo: { type: "string" } }));
  assert.equal((await (await destino.GET(req("GET"), ctx(d.id))).json()).mapa_conferido, false);
  const nova = await (await mapa.GET(req("GET"), ctx(d.id))).json();
  assert.equal(nova.salvo, null);
  assert.equal(nova.sugestao.motivos.titulo, "anterior");
  assert.deepEqual(nova.sugestao.mapa.fixos, { dominio: "dev" });
  assert.ok(nova.sugestao.sumiram.some((x: { origem: string }) => x.origem === "cartoes[].problema"));
  assert.ok(nova.sugestao.semPar.includes("conteudo"));

  // A versão antiga continua com o mapa dela.
  const velha = await (await mapa.GET(req("GET", undefined, `http://teste/api?versao=${antiga}`), ctx(d.id))).json();
  assert.equal(velha.versao, 1);
  assert.ok(velha.salvo);
  assert.equal((await mapa.GET(req("GET", undefined, "http://teste/api?versao=outra"), ctx(d.id))).status, 404);
});

test("API: mapa com formato errado volta 400 sem gravar", async () => {
  const { d } = await novoDestino();
  const r = await mapa.PUT(req("PUT", { itens: [{ destino: "titulo", origens: "cartoes[].titulo" }], fixos: { dominio: 1 } }), ctx(d.id));
  assert.equal(r.status, 400);
  assert.equal((await r.json()).problems.length, 2);
  assert.equal((await (await destino.GET(req("GET"), ctx(d.id))).json()).mapa_conferido, false);
});
