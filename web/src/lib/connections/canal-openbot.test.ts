import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { coletorCanalOpenbot, FALTA_PASTA, lerExportacao, validarConfigCanal, type ConfigCanal } from "./canal-openbot";
import { ConfigInvalida } from "./types";

// Banco temporário: DATA_DIR precisa existir antes de lib/config ser carregado. Canal, pessoas e mensagens
// fictícios.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ea-canal-"));
const repo = await import("../repo");
const { coletar } = await import("./collect");
const conns = await import("./repo");

const linha = (o: Record<string, unknown>) => JSON.stringify(o);
// Chave fictícia montada em partes, para nenhum detector de segredo confundir o teste com uma chave real.
const CHAVE_FALSA = ["gh", "p_", "abcdefghijklmnopqrstuvwxyz0123456789"].join("");
const MENSAGENS = [
  linha({ id: "c1", data: "2026-03-02T12:15:00Z", autor: "Agente Um", texto: "Abri a tarefa.", conversa: "Planejamento" }),
  linha({ id: "c2", data: "2026-03-02T12:20:00Z", autor: "Agente Dois", texto: "Pego a parte dois.\nVolto à tarde.", conversa: "Planejamento" }),
  linha({ id: "c3", data: "2026-03-03T01:30:00Z", texto: `token ${CHAVE_FALSA} colado`, conversa: "Suporte" }),
  linha({ id: "c4", data: "2026-03-04T12:00:00Z", autor: "Agente Um", texto: "Resolvido.", conversa: "Suporte" }),
];

function exportacao(canais: Record<string, string[]>) {
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), "ea-exportacoes-"));
  for (const [canal, linhas] of Object.entries(canais)) fs.writeFileSync(path.join(pasta, `${canal}.jsonl`), linhas.join("\n") + "\n");
  return { pasta, env: { COLETOR_CANAL_OPENBOT_PASTA: pasta, COLETOR_CANAL_OPENBOT_CANAIS: Object.keys(canais).join(",") } };
}
const listar = (env: Record<string, string>, config: Partial<ConfigCanal> = {}) =>
  coletorCanalOpenbot.listarNovos({ canal: "time", agrupar: "dia", ...config }, null, { fetch, env });

test("canal-openbot config: apelido do canal e agrupamento por dia (padrão) ou por conversa", () => {
  assert.deepEqual(validarConfigCanal({ canal: " Time " }), { canal: "time", agrupar: "dia" });
  assert.deepEqual(validarConfigCanal({ canal: "time", agrupar: "conversa" }), { canal: "time", agrupar: "conversa" });
  for (const raw of [{}, { canal: "../time" }, { canal: "1time" }, { canal: "time", agrupar: "semana" }]) {
    assert.throws(() => validarConfigCanal(raw), ConfigInvalida, JSON.stringify(raw));
  }
});

test("canal-openbot fonte: sigilo=publico é recusado sem repetir dado da conversa; sigilo interno é aceito", () => {
  const fonte = (sigilo: string) => ({ tipo: "canal-openbot", nome: "Canal", config: { canal: "time" }, escopo_padrao: { sigilo } });
  assert.throws(() => conns.validarEntrada(fonte("publico"), false), (e: ConfigInvalida) =>
    JSON.stringify(e.problems) === JSON.stringify(["escopo_padrao: conversa de canal não pode ter sigilo=publico"]));
  assert.equal(conns.validarEntrada(fonte("privado"), false).tipo, "canal-openbot");
});

test("canal-openbot: sem a pasta ou com o canal fora da lista do .env (vazia por padrão), nada é lido", async () => {
  const { pasta } = exportacao({ time: MENSAGENS });
  await assert.rejects(listar({}), { message: FALTA_PASTA });
  await assert.rejects(listar({ COLETOR_CANAL_OPENBOT_PASTA: pasta }), /O canal "time" não está em COLETOR_CANAL_OPENBOT_CANAIS/);
  await assert.rejects(listar({ COLETOR_CANAL_OPENBOT_PASTA: pasta, COLETOR_CANAL_OPENBOT_CANAIS: "time,../x" }), /inválido no web\/\.env \(item 2\)/);
});

test("canal-openbot: um .md por dia, com hora, autor e texto, sem segredo", async () => {
  const { env } = exportacao({ time: MENSAGENS });
  const { itens, avisos } = await listar(env);
  assert.deepEqual(avisos, []);
  // 01:30 UTC de 03/03 ainda é 02/03 no fuso padrão.
  assert.deepEqual(itens.map((i) => [i.id_externo, i.titulo, i.url, i.atualizado_em]), [
    ["dia/2026-03-02", "Canal time 02/03/2026", "canal-openbot:time/dia/2026-03-02", "2026-03-03T01:30:00.000Z"],
    ["dia/2026-03-04", "Canal time 04/03/2026", "canal-openbot:time/dia/2026-03-04", "2026-03-04T12:00:00.000Z"],
  ]);
  assert.equal(
    itens[0].conteudo,
    [
      "# Canal time 02/03/2026", "", "Horários em America/Sao_Paulo.", "",
      "- 09:15 **Agente Um:** Abri a tarefa.",
      "- 09:20 **Agente Dois:** Pego a parte dois.\n  Volto à tarde.",
      "- 22:30 **Sem autor:** token [segredo removido] colado",
      "",
    ].join("\n"),
  );
});

test("canal-openbot: um .md por conversa, com data e hora em cada mensagem", async () => {
  const { env } = exportacao({ time: MENSAGENS });
  const { itens } = await listar(env, { agrupar: "conversa" });
  assert.deepEqual(itens.map((i) => i.titulo), ["Canal time: Planejamento", "Canal time: Suporte"]);
  // O ID e o endereço levam um hash da conversa, nunca o assunto.
  for (const i of itens) {
    assert.match(i.id_externo, /^conversa\/[0-9a-f]{16}$/);
    assert.equal(i.url, `canal-openbot:time/${i.id_externo}`);
  }
  assert.match(itens[0].conteudo!, /^- 02\/03\/2026 09:15 \*\*Agente Um:\*\* Abri a tarefa\.$/m);
});

test("canal-openbot: edição que muda data ou conversa fica no grupo da primeira linha, com aviso; título abreviado por caractere", async () => {
  const um = { id: "e1", data: "2026-03-02T12:00:00Z", texto: "v1", conversa: "Planejamento" };
  const longa = "🟢".repeat(100);
  const { env } = exportacao({
    time: [linha(um), linha({ ...um, data: "2026-03-05T12:00:00Z", conversa: "Outra", texto: "v2" }), linha({ id: "e2", data: um.data, texto: "x", conversa: longa })],
  });
  const { itens, avisos } = await listar(env, { agrupar: "conversa" });
  assert.deepEqual(avisos, ['1 edição(ões) no canal "time" tentaram mudar a data ou a conversa: valem as da primeira linha.']);
  assert.equal(itens.length, 2);
  assert.match(itens[0].conteudo!, /02\/03\/2026 09:00 \*\*Sem autor:\*\* v2$/m);
  assert.equal(itens[1].titulo, `Canal time: ${"🟢".repeat(79)}…`);
});

test("canal-openbot: o teto vale para o que é lido; arquivo que muda durante a leitura é recusado sem o caminho", async (t) => {
  const { pasta, env } = exportacao({ time: [linha({ id: "t1", data: "2026-03-02T12:00:00Z", texto: "x" })] });
  const nome = path.join(pasta, "time.jsonl");
  const fh = await fs.promises.open(nome, "r");
  const proto = Object.getPrototypeOf(fh);
  await fh.close();
  const ler = proto.read;
  t.mock.method(proto, "read", function (this: unknown, ...args: unknown[]) {
    fs.appendFileSync(nome, linha({ id: "t2", data: "2026-03-02T12:00:00Z", texto: "y" }) + "\n");
    return ler.apply(this, args);
  });
  await assert.rejects(listar(env), (e: Error) => /mudou durante a leitura/.test(e.message) && !e.message.includes(pasta));
});

test("canal-openbot: linha inválida vira um aviso só, com os números das linhas; mesmo id, vale a última", () => {
  const texto = ["nada de json", linha({ id: "a", data: "ontem", texto: "x" }), linha({ id: "b", data: "2026-03-02T12:00:00Z", texto: "v1" }),
    linha({ id: "b", data: "2026-03-02T12:00:00Z", texto: "v2" }), linha({ id: "c", data: "2026-03-02T12:00:00Z" })].join("\n");
  const { mensagens, puladas } = lerExportacao(texto);
  assert.deepEqual(puladas, [1, 2, 5]);
  assert.deepEqual(mensagens.map((m) => [m.id, m.texto]), [["b", "v2"]]);
});

test("canal-openbot: o aviso de linhas inválidas lista até 5 números", async () => {
  const { env } = exportacao({ time: [...Array.from({ length: 7 }, () => "{"), linha({ id: "ok", data: "2026-03-02T12:00:00Z", texto: "x" })] });
  const { itens, avisos } = await listar(env);
  assert.equal(itens.length, 1);
  assert.deepEqual(avisos, ['7 linha(s) da exportação do canal "time" pulada(s) por formato inválido (linhas 1, 2, 3, 4, 5…).']);
});

test("canal-openbot: exportação por link, ausente ou grande demais falha sem o caminho do disco", async () => {
  const { pasta, env } = exportacao({ outro: MENSAGENS });
  const fora = fs.mkdtempSync(path.join(os.tmpdir(), "ea-fora-"));
  fs.writeFileSync(path.join(fora, "time.jsonl"), MENSAGENS.join("\n"));
  const cfg = { ...env, COLETOR_CANAL_OPENBOT_CANAIS: "time" };
  await assert.rejects(listar(cfg), (e: Error) => /canal "time" não pode ser lida: sumiu durante a coleta/.test(e.message) && !e.message.includes(pasta));
  fs.symlinkSync(path.join(fora, "time.jsonl"), path.join(pasta, "time.jsonl"));
  await assert.rejects(listar(cfg), (e: Error) => /virou um atalho/.test(e.message) && !e.message.includes(fora));
  fs.rmSync(path.join(pasta, "time.jsonl"));
  fs.writeFileSync(path.join(pasta, "time.jsonl"), "x".repeat(2 ** 20 + 1));
  await assert.rejects(listar({ ...cfg, COLETOR_CANAL_OPENBOT_MAX_MB: "1" }), /passou do teto de 1 MB/);
  fs.writeFileSync(path.join(pasta, "time.jsonl"), linha({ id: "t", data: "2026-03-02T12:00:00Z", texto: "x" }).padEnd(2 ** 20, " "));
  assert.equal((await listar({ ...cfg, COLETOR_CANAL_OPENBOT_MAX_MB: "1" })).itens.length, 1);
});

test("canal-openbot coleta: dias entram; coletar de novo não duplica; mensagem editada vira nova versão", async () => {
  const { pasta, env } = exportacao({ time: MENSAGENS });
  const p = repo.createProject(`Projeto ${Math.random()}`);
  const c = conns.createConnection(p.id, { tipo: "canal-openbot", nome: "Canal de teste", config: { canal: "time" }, agenda_min: 60 });
  const contagem = async () => {
    const r = await coletar(c.id, { env });
    return [r!.novos, r!.atualizados, r!.iguais, r!.erro];
  };
  assert.deepEqual(await contagem(), [2, 0, 0, null]);
  assert.deepEqual(await contagem(), [0, 0, 2, null]);
  fs.appendFileSync(path.join(pasta, "time.jsonl"), linha({ id: "c1", data: "2026-03-02T12:15:00Z", autor: "Agente Um", texto: "Abri a tarefa (editada)." }) + "\n");
  assert.deepEqual(await contagem(), [0, 1, 1, null]);
  assert.deepEqual(repo.listSources(p.id).map((s) => s.name).sort(), ["Canal time 02/03/2026 (v2)", "Canal time 04/03/2026"]);
});
