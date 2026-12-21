import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { Coletor, ItemColetado } from "./types";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ea-agenda-"));
const { db, now } = await import("../db");
const { createProject } = await import("../repo");
const { coletar } = await import("./collect");
const { cicloDaAgenda } = await import("./scheduler");
const {
  createConnection,
  dueConnections,
  getConnectionRow,
  releaseStaleCollections,
  requestCollection,
  startRun,
  toConexao,
  updateConnection,
} = await import("./repo");

/** Coletor simulado que conta as chamadas e pode segurar a coleta até `soltar()`. */
function coletorFalso(itens: ItemColetado[] = []) {
  let soltar: () => void = () => {};
  const c = {
    chamadas: 0,
    segurar: false,
    soltar: () => soltar(),
    coletor: {
      tipo: "github-issues",
      validarConfig: (raw: unknown) => raw,
      async listarNovos() {
        c.chamadas++;
        if (c.segurar) await new Promise<void>((r) => (soltar = r));
        return { itens, cursor: null };
      },
    } as Coletor<unknown>,
  };
  return c;
}

function novaFonte(agenda = 15) {
  // Cada teste parte de uma agenda limpa: fontes de testes anteriores não podem estar vencidas.
  db().prepare("UPDATE connections SET paused = 1").run();
  const p = createProject(`Projeto ${Math.random()}`);
  return createConnection(p.id, { tipo: "github-issues", nome: "Fonte", config: {}, agenda_min: agenda }).id;
}

const depsCom = (f: ReturnType<typeof coletorFalso>) => ({ coletores: { "github-issues": f.coletor }, env: {} });
const emMin = (min: number) => new Date(Date.now() + min * 60_000).toISOString();

test("agenda: fonte nova coleta na primeira volta e depois só quando vencer", async () => {
  const id = novaFonte(15);
  const f = coletorFalso();
  assert.equal(toConexao(getConnectionRow(id)!).estado, "na_fila");

  assert.deepEqual(await cicloDaAgenda(depsCom(f)), [id]);
  assert.equal(f.chamadas, 1);
  const c = getConnectionRow(id)!;
  assert.ok(c.next_run_at! > emMin(14) && c.next_run_at! < emMin(16), "próxima em ~15 min");
  assert.equal(toConexao(c).estado, "ativa");

  assert.deepEqual(await cicloDaAgenda(depsCom(f)), [], "ainda não venceu");
  assert.deepEqual(await cicloDaAgenda(depsCom(f), emMin(16)), [id], "venceu");
  assert.equal(f.chamadas, 2);
});

test("agenda: fonte pausada não coleta; retomar coleta na próxima volta", async () => {
  const id = novaFonte();
  const f = coletorFalso();
  updateConnection(id, { pausada: true });
  assert.equal(toConexao(getConnectionRow(id)!).estado, "pausada");
  assert.equal(toConexao(getConnectionRow(id)!).proxima_coleta, null);
  assert.deepEqual(await cicloDaAgenda(depsCom(f), emMin(60 * 24)), []);
  assert.equal(requestCollection(id), "pausada");

  updateConnection(id, { pausada: false });
  assert.deepEqual(await cicloDaAgenda(depsCom(f)), [id]);
  assert.equal(f.chamadas, 1);
});

test("agenda: nunca roda duas coletas da mesma fonte ao mesmo tempo", async () => {
  const id = novaFonte();
  const f = coletorFalso();
  f.segurar = true;

  const primeiro = cicloDaAgenda(depsCom(f));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(toConexao(getConnectionRow(id)!).estado, "coletando");
  assert.equal(requestCollection(id), "coletando", "coletar agora → 409");
  assert.deepEqual(dueConnections(emMin(60 * 24)), [], "fonte em coleta não aparece como vencida");
  assert.deepEqual(await cicloDaAgenda(depsCom(f), emMin(60 * 24)), [], "segunda volta da agenda pula a fonte");
  assert.equal(await coletar(id, depsCom(f)), null, "chamada direta também é recusada");

  f.soltar();
  assert.deepEqual(await primeiro, [id]);
  assert.equal(f.chamadas, 1, "o coletor rodou uma vez só");
  assert.equal(getConnectionRow(id)!.collecting_since, null);
});

test("coletar agora: antecipa a próxima coleta", async () => {
  const id = novaFonte(60);
  const f = coletorFalso();
  await cicloDaAgenda(depsCom(f));
  assert.deepEqual(await cicloDaAgenda(depsCom(f)), []);
  assert.equal(requestCollection(id), "ok");
  assert.equal(toConexao(getConnectionRow(id)!).estado, "na_fila");
  assert.deepEqual(await cicloDaAgenda(depsCom(f)), [id]);
  assert.equal(f.chamadas, 2);
});

test("worker reiniciado no meio da coleta: a coleta vira erro e a fonte é liberada", async () => {
  const id = novaFonte();
  const ts = now();
  db().prepare("UPDATE connections SET collecting_since = ? WHERE id = ?").run(ts, id);
  startRun(id, ts);
  assert.equal(releaseStaleCollections(), 1);
  const c = toConexao(getConnectionRow(id)!);
  assert.equal(c.estado, "erro");
  assert.match(c.ultima_coleta!.erro!, /worker foi reiniciado/);
  const f = coletorFalso();
  assert.deepEqual(await cicloDaAgenda(depsCom(f)), [id], "volta a coletar");
});

test("mudar o filtro recomeça do início (cursor zerado)", () => {
  const id = novaFonte();
  db().prepare("UPDATE connections SET cursor = '2026-12-01T00:00:00Z' WHERE id = ?").run(id);
  updateConnection(id, { nome: "Outro nome" });
  assert.equal(getConnectionRow(id)!.cursor, "2026-12-01T00:00:00Z");
  updateConnection(id, { config: { repo: "outro/repo" } });
  assert.equal(getConnectionRow(id)!.cursor, null);
});
