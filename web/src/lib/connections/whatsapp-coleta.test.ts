import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ambiente, ANA, apiDaPonte, GRUPO, ponteComMensagens, type MensagemFalsa } from "./whatsapp-fake";

// Banco temporário: DATA_DIR precisa existir antes de lib/config ser carregado. Ponte, conversa, pessoas e
// mensagens fictícias (whatsapp-fake.ts).
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ea-whatsapp-"));
const repo = await import("../repo");
const { coletar } = await import("./collect");
const conns = await import("./repo");

function fonte() {
  const p = repo.createProject(`Projeto ${Math.random()}`);
  const c = conns.createConnection(p.id, { tipo: "whatsapp", nome: "Grupo de teste", config: { conversa: "time" }, agenda_min: 60 });
  return { projectId: p.id, connectionId: c.id };
}
const hashDoArquivo = (f: string) => createHash("sha256").update(fs.readFileSync(f)).digest("hex");
const contagem = (r: Awaited<ReturnType<typeof coletar>>) => ({ novos: r!.novos, atualizados: r!.atualizados, iguais: r!.iguais, erro: r!.erro });
const cursorDe = (id: string) => conns.getConnectionRow(id)!.cursor;

const MENSAGENS: MensagemFalsa[] = [
  { id: "M1", quando: "2026-03-02 09:15", de: ANA, texto: "Bom dia." },
  { id: "M2", quando: "2026-03-02 09:30", de: ANA, midia: "audio", duracao: 20 },
  { id: "M3", quando: "2026-03-03 14:00", eu: true, texto: "Até amanhã." },
];

test("whatsapp coleta: dias e áudios entram; coletar de novo não duplica; o banco da ponte fica intacto", async () => {
  const p = ponteComMensagens(MENSAGENS);
  const banco = path.join(p.dados, "whatsapp.db");
  const antes = hashDoArquivo(banco);
  const api = apiDaPonte(p.dados);
  const { projectId, connectionId } = fonte();
  const env = ambiente(p.dados);

  assert.deepEqual(contagem(await coletar(connectionId, { env, fetch: api.fetch })), { novos: 3, atualizados: 0, iguais: 0, erro: null });
  const nomes = repo.listSources(projectId).map((s) => [s.name, s.kind]).sort();
  assert.deepEqual(nomes, [
    ["WhatsApp time 02/03/2026", "document"],
    ["WhatsApp time 03/03/2026", "document"],
    ["Áudio time 02/03/2026 09:30, Ana Exemplo", "audio"],
  ]);
  assert.equal(cursorDe(connectionId), "2026-03-03T17:00:00.000Z");

  assert.deepEqual(contagem(await coletar(connectionId, { env, fetch: api.fetch })), { novos: 0, atualizados: 0, iguais: 3, erro: null });
  // Nunca envia: as únicas chamadas à ponte foram para baixar o áudio, uma vez, nesta máquina.
  assert.deepEqual(api.chamadas.map((c) => `${c.metodo} ${c.url}`), ["POST http://127.0.0.1:8765/media"]);
  assert.equal(hashDoArquivo(banco), antes);
});

test("whatsapp coleta: mensagem editada dentro da janela vira nova versão do dia", async () => {
  const p = ponteComMensagens(MENSAGENS);
  const { projectId, connectionId } = fonte();
  const deps = { env: ambiente(p.dados), fetch: apiDaPonte(p.dados).fetch };
  await coletar(connectionId, deps);
  // A ponte grava a edição no mesmo id e na mesma hora (como a ponte de verdade).
  p.gravar([{ ...MENSAGENS[2], texto: "Até amanhã às 9h. (editada)" }, { id: "M4", quando: "2026-03-04 08:00", de: ANA, texto: "Cheguei." }]);
  assert.deepEqual(contagem(await coletar(connectionId, deps)), { novos: 1, atualizados: 1, iguais: 2, erro: null });
  assert.ok(repo.listSources(projectId).some((s) => s.name === "WhatsApp time 03/03/2026 (v2)"));
});

test("whatsapp coleta: ponte fora do ar para a coleta sem avançar o cursor; depois o áudio entra", async () => {
  const p = ponteComMensagens([...MENSAGENS, { id: "M5", quando: "2026-03-02 18:00", de: ANA, texto: "Até logo." }]);
  const { projectId, connectionId } = fonte();
  const env = ambiente(p.dados);
  const r = await coletar(connectionId, { env, fetch: apiDaPonte(p.dados, { foraDoAr: true }).fetch });
  assert.match(r!.erro!, /A ponte do WhatsApp não respondeu/);
  assert.ok(!r!.erro!.includes(GRUPO));
  // O áudio (09:30) vem antes do dia 02/03 (fecha às 18:00) e falhou: nada foi gravado e o cursor não andou.
  assert.equal(cursorDe(connectionId), null);
  assert.equal(repo.listSources(projectId).length, 0);
  assert.deepEqual(contagem(await coletar(connectionId, { env, fetch: apiDaPonte(p.dados).fetch })), { novos: 3, atualizados: 0, iguais: 0, erro: null });
});

test("whatsapp coleta: áudio que a ponte não acha é pulado com aviso; os dias entram", async () => {
  const p = ponteComMensagens(MENSAGENS);
  const { connectionId } = fonte();
  const r = await coletar(connectionId, { env: ambiente(p.dados), fetch: apiDaPonte(p.dados, { erro: "Mensagem não encontrada." }).fetch });
  assert.deepEqual(contagem(r), { novos: 2, atualizados: 0, iguais: 0, erro: null });
  assert.deepEqual(r!.avisos, ["Áudio time 02/03/2026 09:30, Ana Exemplo pulado: a ponte não tem mais essa mensagem."]);
});

test("whatsapp coleta: avisos guardados com teto de 20", async () => {
  const audios = Array.from({ length: 25 }, (_, i) => ({
    id: `A${i}`, quando: `2026-03-02 10:${String(i).padStart(2, "0")}`, de: ANA, midia: "audio" as const, mimetype: "audio/amr",
  }));
  const p = ponteComMensagens(audios);
  const { connectionId } = fonte();
  const r = await coletar(connectionId, { env: ambiente(p.dados), fetch: apiDaPonte(p.dados).fetch });
  assert.equal(r!.avisos.length, 25);
  const guardados = conns.toColeta(conns.listRuns(connectionId)[0]).avisos;
  assert.equal(guardados.length, 20);
  assert.equal(guardados[19], "… e mais 6 aviso(s)");
});

test("whatsapp coleta: teto de dias segue nas coletas seguintes sem perder dia", async () => {
  const dias = Array.from({ length: 12 }, (_, i) => ({ id: `D${i}`, quando: `2026-04-${String(i + 1).padStart(2, "0")} 12:00`, texto: `dia ${i + 1}` }));
  const p = ponteComMensagens(dias);
  const { projectId, connectionId } = fonte();
  const deps = { env: ambiente(p.dados, { COLETOR_WHATSAPP_DIAS_POR_COLETA: "7" }), fetch: apiDaPonte(p.dados).fetch };
  assert.equal((await coletar(connectionId, deps))!.novos, 7);
  // A janela inclui o instante exato de 48 horas antes do cursor (dia 05, 12:00): ela relê 3 dias e sobram 4 novos.
  assert.equal((await coletar(connectionId, deps))!.novos, 4);
  assert.equal((await coletar(connectionId, deps))!.novos, 1);
  assert.equal(repo.listSources(projectId).length, 12);
});
