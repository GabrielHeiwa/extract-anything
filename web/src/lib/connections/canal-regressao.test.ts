// Regressões da revisão do coletor canal-openbot, com dados fictícios, sem rede e sem configuração externa.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { coletorCanalOpenbot } from "./canal-openbot";

const pasta = () => fs.mkdtempSync(path.join(os.tmpdir(), "ea-conversas-"));
process.env.DATA_DIR = pasta();
const repo = await import("../repo");
const conns = await import("./repo");
const { coletar } = await import("./collect");
const { db } = await import("../db");

const marcador = "marcadorDeTeste";
const config = { canal: "time", agrupar: "conversa" as const };
const linha = { id: "um", texto: "Exemplo", data: "2026-03-02T12:00:00Z" };

function fonte() {
  const p = repo.createProject("Teste " + Math.random());
  const c = conns.createConnection(p.id, { tipo: "canal-openbot", nome: "Fonte fictícia", agenda_min: 60, config });
  return { id: c.id, itens: () => repo.listSources(p.id) };
}

function canal(linhas: object[]) {
  const dir = pasta();
  fs.writeFileSync(path.join(dir, "time.jsonl"), linhas.map((l) => JSON.stringify(l)).join("\n"));
  return {
    env: { COLETOR_CANAL_OPENBOT_PASTA: dir, COLETOR_CANAL_OPENBOT_CANAIS: "time", DEMO_TOKEN: marcador },
    fetch: async () => { throw new Error("Rede inesperada"); },
  };
}

test("Canal: marcadores no autor e no assunto não saem em texto, título, arquivo ou identificadores", async () => {
  const deps = canal([{ ...linha, autor: marcador + "Autor", conversa: marcador + "Assunto" }]);
  const f = fonte();
  assert.equal((await coletar(f.id, deps))!.novos, 1);
  const item = f.itens()[0];
  const linhaDoBanco = db().prepare("SELECT external_id, title, url FROM connection_items WHERE connection_id=?").get(f.id);
  const visiveis = [item.file_path!, item.name, item.origin, JSON.stringify(linhaDoBanco), fs.readFileSync(item.file_path!, "utf8")];
  assert.ok(visiveis.every((v) => !v.includes(marcador)));
});

test("Canal: o título abreviado não pode juntar conversas diferentes", async () => {
  const prefixo = "a".repeat(80);
  const deps = canal([{ ...linha, conversa: prefixo + "a" }, { ...linha, id: "dois", conversa: prefixo + "b" }]);
  const r = await coletorCanalOpenbot.listarNovos(config, null, deps);
  assert.equal(new Set(r.itens.map((i) => i.id_externo)).size, 2);
});

test("Canal: emoji no limite do título não interrompe a coleta", async () => {
  const deps = canal([{ ...linha, conversa: "a".repeat(79) + "🟢" }]);
  const r = await coletorCanalOpenbot.listarNovos(config, null, deps);
  assert.equal(r.itens.length, 1);
  assert.ok(!r.itens[0].titulo.includes("�"));
});

test("Canal: ausência de conversa e uma conversa chamada sem conversa são grupos distintos", async () => {
  const deps = canal([linha, { ...linha, id: "dois", conversa: "sem conversa" }]);
  const r = await coletorCanalOpenbot.listarNovos(config, null, deps);
  assert.equal(new Set(r.itens.map((i) => i.id_externo)).size, 2);
});

test("Canal: linha anexada depois da medição não pode entrar além do teto", async (t) => {
  const deps = canal([linha]);
  const nome = path.join(deps.env.COLETOR_CANAL_OPENBOT_PASTA, "time.jsonl");
  fs.writeFileSync(nome, JSON.stringify(linha).padEnd(2 ** 20, " "));
  const exemplo = await fs.promises.open(nome, "r");
  const proto: typeof exemplo = Object.getPrototypeOf(exemplo);
  const ler = proto.readFile;
  await exemplo.close();
  let adicionada = false;
  t.mock.method(proto, "readFile", async function (this: typeof exemplo, ...args: Parameters<typeof ler>) {
    if (!adicionada) {
      adicionada = true;
      fs.appendFileSync(nome, "\n" + JSON.stringify({ ...linha, id: "dois", conversa: "nova" }));
    }
    return ler.apply(this, args);
  });
  const env = { ...deps.env, COLETOR_CANAL_OPENBOT_MAX_MB: "1" };
  let total: number;
  try {
    total = (await coletorCanalOpenbot.listarNovos(config, null, { ...deps, env })).itens.length;
  } catch (e) {
    assert.match(String(e), /teto|tamanho|alterad/i);
    return;
  }
  assert.equal(total, 1);
});

test("Canal: edição que muda a conversa deixa um só conteúdo ativo", async () => {
  const deps = canal([linha]);
  const f = fonte();
  await coletar(f.id, deps);
  fs.writeFileSync(path.join(deps.env.COLETOR_CANAL_OPENBOT_PASTA, "time.jsonl"),
    [linha, { ...linha, conversa: "outra", texto: "alterado" }].map((l) => JSON.stringify(l)).join("\n"));
  assert.equal((await coletar(f.id, deps))!.erro, null);
  assert.equal(f.itens().length, 1);
  assert.ok(fs.readFileSync(f.itens()[0].file_path!, "utf8").includes("alterado"));
});
