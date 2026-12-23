// Regressões da revisão do coletor whatsapp, com dados fictícios, sem rede e sem configuração externa.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import Database from "better-sqlite3";
import { ambiente, apiDaPonte, ponteComMensagens } from "./whatsapp-fake";
import { semSegredosNoTexto } from "./segredos";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ea-whatsapp-regressao-"));
const repo = await import("../repo");
const conns = await import("./repo");
const { coletar } = await import("./collect");
const { coletorWhatsapp, MAX_MB_POR_AUDIO } = await import("./whatsapp");

const audio = { id: "a", quando: "2026-03-02 11:00", midia: "audio" as const };
const fim = { id: "fim", quando: "2026-03-09 12:00", texto: "Texto fictício." };

function fonte() {
  const p = repo.createProject("Teste " + Math.random());
  const c = conns.createConnection(p.id, { tipo: "whatsapp", nome: "Fonte fictícia", agenda_min: 60, config: { conversa: "time" } });
  return { id: c.id, itens: () => repo.listSources(p.id) };
}

test("WhatsApp: erro 500 transitório não perde áudio seguido de dias novos", async () => {
  const p = ponteComMensagens([audio, fim]);
  const f = fonte();
  const env = ambiente(p.dados);
  const falha = await coletar(f.id, { env, fetch: apiDaPonte(p.dados, { erro: "Indisponibilidade temporária." }).fetch });
  const ok = await coletar(f.id, { env, fetch: apiDaPonte(p.dados).fetch });
  assert.equal(ok!.erro, null);
  assert.deepEqual(f.itens().map((s) => s.kind).sort(), ["audio", "document", "document"]);
  assert.ok(falha!.erro);
});

test("WhatsApp: janela nova não muda o nome do autor de mensagem antiga", async () => {
  const p = ponteComMensagens([
    { ...fim, id: "inicio", quando: "2026-03-01 12:00", de: "perfil@lid" },
    { ...fim, de: "perfil@lid" },
  ]);
  const d = new Database(path.join(p.dados, "whatsapp.db"));
  d.exec("UPDATE messages SET push_name = CASE WHEN id = 'inicio' THEN 'Um' ELSE 'Dois' END");
  d.close();
  const f = fonte();
  const deps = { env: ambiente(p.dados), fetch: apiDaPonte(p.dados).fetch };
  assert.equal((await coletar(f.id, deps))!.novos, 2);
  const r = await coletar(f.id, deps);
  assert.deepEqual([r!.erro, r!.novos, r!.atualizados, r!.iguais], [null, 0, 0, 1]);
});

test("WhatsApp: marcador no autor não vai para o texto, título do áudio nem aviso", async () => {
  const p = ponteComMensagens([
    { ...audio, de: "perfil@lid" }, { ...audio, id: "b", de: "perfil@lid", mimetype: "audio/amr" },
  ]);
  const d = new Database(path.join(p.dados, "whatsapp.db"));
  const marca = ["gh", "p_", "x".repeat(35)].join("");
  d.prepare("UPDATE messages SET push_name=?").run(marca);
  d.close();
  const f = fonte();
  const r = await coletar(f.id, { env: ambiente(p.dados), fetch: apiDaPonte(p.dados).fetch });
  assert.equal(r!.novos, 2);
  const avisos = conns.toColeta(conns.listRuns(f.id)[0]).avisos;
  assert.equal(avisos.length, 1);
  assert.ok(avisos.every((a) => !a.includes(marca)));
  for (const item of f.itens()) {
    assert.ok(!item.name.includes(marca));
    if (item.kind === "document") assert.ok(!fs.readFileSync(item.file_path!, "utf8").includes(marca));
  }
});

test("Filtro: protege também o fim de um valor do ambiente com prefixo reconhecido", () => {
  const valor = ["gh", "p_", "x".repeat(35), "_restante"].join("");
  assert.equal(semSegredosNoTexto(valor, { DEMO_TOKEN: valor }), "[segredo removido]");
});

test("WhatsApp: trocar de conversa não reaproveita áudio de outro grupo com o mesmo id", async () => {
  const p = ponteComMensagens([{ ...audio, baixado: "anterior" }]);
  const d = new Database(path.join(p.dados, "whatsapp.db"));
  const novo = path.join(p.dados, "media", "novo.ogg");
  fs.writeFileSync(novo, "atual");
  d.prepare(`INSERT INTO messages(chat_jid,id,ts,media_type,mimetype,media_path)
    SELECT ?,id,ts,media_type,mimetype,? FROM messages`).run("outro@g.us", novo);
  d.close();
  const f = fonte();
  const env = ambiente(p.dados, { COLETOR_WHATSAPP_CONVERSAS: "time=" + p.conversa + ",outro=outro@g.us" });
  const deps = { env, fetch: apiDaPonte(p.dados).fetch };
  assert.equal((await coletar(f.id, deps))!.novos, 2);
  conns.updateConnection(f.id, { config: { conversa: "outro" } });
  assert.equal((await coletar(f.id, deps))!.erro, null);
  assert.ok(f.itens().some((s) => s.kind === "audio" && fs.readFileSync(s.file_path!, "utf8") === "atual"));
});

test("WhatsApp: teto do áudio vem de COLETOR_WHATSAPP_MAX_MB, com 25 MB por padrão", async () => {
  const p = ponteComMensagens([audio]);
  const teto = async (extra: Record<string, string>) =>
    (await coletorWhatsapp.listarNovos({ conversa: "time" }, null, { env: ambiente(p.dados, extra), fetch: apiDaPonte(p.dados).fetch }))
      .itens.find((i) => i.arquivo)!.arquivo!.maxBytes;
  assert.equal(MAX_MB_POR_AUDIO, 25);
  assert.equal(await teto({}), 25 * 2 ** 20);
  assert.equal(await teto({ COLETOR_WHATSAPP_MAX_MB: "3" }), 3 * 2 ** 20);
});
