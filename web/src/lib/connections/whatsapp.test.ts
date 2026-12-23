import Database from "better-sqlite3";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ConfigInvalida, ItemIgnorado, type ItemColetado } from "./types";
import { ambiente, ANA, apiDaPonte, BRUNO, GRUPO, ponteComMensagens, SEM_NOME, type MensagemFalsa } from "./whatsapp-fake";
import { coletorWhatsapp, conversasDoAmbiente, FALTA_DADOS, validarConfigWhatsapp } from "./whatsapp";

// Ponte, conversa, pessoas e mensagens fictícias (whatsapp-fake.ts). A chave fictícia é montada em partes, para
// nenhum detector de segredo confundir o teste com uma chave real.
const CHAVE_FALSA = ["sk", "-proj-", "abcdefghijklmnopqrstuvwxyz0123"].join("");
const DIA_1: MensagemFalsa[] = [
  { id: "M1", quando: "2026-03-02 09:15", de: ANA, texto: "Bom dia, a reunião é às 10h." },
  { id: "M2", quando: "2026-03-02 09:20", eu: true, texto: "Combinado." },
  { id: "M3", quando: "2026-03-02 09:30", de: BRUNO, midia: "audio", duracao: 75 },
  { id: "M4", quando: "2026-03-02 09:40", de: SEM_NOME, midia: "image", texto: "foto do quadro" },
  { id: "M5", quando: "2026-03-02 22:50", de: ANA, texto: `chave ${CHAVE_FALSA} colada sem querer` },
];
const DIA_2: MensagemFalsa[] = [{ id: "M6", quando: "2026-03-03 08:00", de: ANA, texto: "Ata enviada." }];

const listar = (env: Record<string, string>, cursor: string | null = null, f = apiDaPonte("").fetch) =>
  coletorWhatsapp.listarNovos({ conversa: "time" }, cursor, { fetch: f, env });

test("whatsapp config: só o apelido da conversa, nunca o identificador ou um número", () => {
  assert.deepEqual(validarConfigWhatsapp({ conversa: " Time " }), { conversa: "time" });
  for (const conversa of ["", "123abc", GRUPO, "time=x", undefined]) {
    assert.throws(() => validarConfigWhatsapp({ conversa }), ConfigInvalida, String(conversa));
  }
});

test("whatsapp .env: lista de conversas vazia por padrão; erro sem repetir o valor", () => {
  assert.equal(conversasDoAmbiente({}).size, 0);
  assert.deepEqual([...conversasDoAmbiente({ COLETOR_WHATSAPP_CONVERSAS: `time=${GRUPO}, ana=${ANA}` })], [["time", GRUPO], ["ana", ANA]]);
  for (const ruim of ["time", `=${GRUPO}`, "time=sem-arroba", `time=${GRUPO},time=${ANA}`]) {
    assert.throws(
      () => conversasDoAmbiente({ COLETOR_WHATSAPP_CONVERSAS: ruim }),
      (err: Error) => /COLETOR_WHATSAPP_CONVERSAS inválido/.test(err.message) && !err.message.includes("@"),
      ruim,
    );
  }
});

test("whatsapp: sem a pasta da ponte ou com a conversa fora da lista do .env, nada é lido", async () => {
  const p = ponteComMensagens(DIA_1);
  await assert.rejects(listar({ COLETOR_WHATSAPP_CONVERSAS: `time=${GRUPO}` }), { message: FALTA_DADOS });
  await assert.rejects(listar({ COLETOR_WHATSAPP_DADOS: p.dados }), /A conversa "time" não está em COLETOR_WHATSAPP_CONVERSAS/);
  await assert.rejects(listar(ambiente(p.dados, { COLETOR_WHATSAPP_FUSO: "Lua/Base" })), /COLETOR_WHATSAPP_FUSO inválido/);
});

test("whatsapp: cada dia vira um .md com hora e autor; áudio vira arquivo à parte; nada do identificador", async () => {
  const p = ponteComMensagens([...DIA_2, ...DIA_1]);
  const { itens, avisos } = await listar(ambiente(p.dados));
  assert.deepEqual(avisos, []);
  assert.deepEqual(itens.map((i) => i.id_externo), ["audio/M3", "2026-03-02", "2026-03-03"]);
  const dia = itens[1];
  assert.equal(dia.titulo, "WhatsApp time 02/03/2026");
  assert.equal(dia.url, "whatsapp:time/2026-03-02");
  assert.equal(dia.atualizado_em, "2026-03-03T01:50:00.000Z");
  const linhas = dia.conteudo!.split("\n");
  assert.equal(linhas[0], "# WhatsApp: time, 02/03/2026");
  assert.ok(linhas.includes("- 09:15 **Ana Exemplo:** Bom dia, a reunião é às 10h."));
  assert.ok(linhas.includes("- 09:20 **Eu:** Combinado."));
  assert.ok(linhas.includes("- 09:30 **Bruno:** [áudio de 1:15: entra como conteúdo à parte]"));
  assert.ok(linhas.some((l) => /^- 09:40 \*\*Participante [0-9a-f]{6}:\*\* \[imagem não coletada\] foto do quadro$/.test(l)));
  // Filtro de segredos antes de gravar.
  assert.ok(linhas.includes("- 22:50 **Ana Exemplo:** chave [segredo removido] colada sem querer"));
  const audio = itens[0];
  assert.equal(audio.titulo, "Áudio time 02/03/2026 09:30, Bruno");
  assert.deepEqual([audio.arquivo!.ext, audio.tags], ["ogg", ["audio"]]);
  assert.match(audio.assinatura!, /^audio:time:[0-9a-f]{6}:M3$/);
  const tudo = JSON.stringify(itens.map((i: ItemColetado) => ({ ...i, arquivo: undefined })));
  for (const proibido of [GRUPO, ANA, BRUNO, SEM_NOME, "@"]) assert.ok(!tudo.includes(proibido), proibido);
});

test("whatsapp: com cursor, relê só a janela de 48 horas, com o dia inteiro", async () => {
  const p = ponteComMensagens([...DIA_1, ...DIA_2, { id: "M7", quando: "2026-03-08 10:00", texto: "Semana nova." }]);
  // Cursor em 03/03 08:00: a janela começa em 01/03 08:00 e pega o dia 02/03 inteiro (desde 09:15).
  const r = await listar(ambiente(p.dados), "2026-03-03T11:00:00.000Z");
  assert.deepEqual(r.itens.map((i) => i.id_externo), ["audio/M3", "2026-03-02", "2026-03-03", "2026-03-08"]);
  assert.ok(r.itens[1].conteudo!.includes("09:15 **Ana Exemplo:**"));
  // Cursor em 08/03: os dias de março 2 e 3 ficam fora da janela.
  assert.deepEqual((await listar(ambiente(p.dados), "2026-03-08T13:00:00.000Z")).itens.map((i) => i.id_externo), ["2026-03-08"]);
});

test("whatsapp: autor do perfil por mensagem e sem segredo; janela inclui o instante exato; assinatura muda com a conversa", async () => {
  const msgs: MensagemFalsa[] = [
    { id: "P1", quando: "2026-03-01 12:00", de: SEM_NOME, texto: "antes" },
    { id: "P2", quando: "2026-03-03 12:00", de: SEM_NOME, texto: "agora" },
    { id: "P3", quando: "2026-03-03 12:05", de: SEM_NOME, midia: "audio" },
  ];
  const p = ponteComMensagens(msgs);
  const db = new Database(path.join(p.dados, "whatsapp.db"));
  db.prepare("UPDATE messages SET push_name = CASE id WHEN 'P1' THEN 'Um' ELSE ? END").run(`Dois\n${CHAVE_FALSA}`);
  db.close();
  // Cursor em 03/03 12:00 (Brasília): a janela começa exatamente em 01/03 12:00, a hora de P1.
  const r = await listar(ambiente(p.dados), "2026-03-03T15:00:00.000Z");
  // No mesmo instante, o áudio vem antes do dia dele: se o áudio falhar, o dia não é gravado.
  assert.deepEqual(r.itens.map((i) => i.id_externo), ["2026-03-01", "audio/P3", "2026-03-03"]);
  assert.ok(r.itens[0].conteudo!.includes("- 12:00 **Um:** antes"));
  assert.ok(r.itens[2].conteudo!.includes("- 12:00 **Dois [segredo removido]:** agora"));
  assert.equal(r.itens[1].titulo, "Áudio time 03/03/2026 12:05, Dois [segredo removido]");
  // Mesmo ID de mensagem em outra conversa (o apelido passou a apontar para ela): outra assinatura, sem a conversa.
  const outra = ponteComMensagens(msgs, "outro-grupo@g.us");
  const r2 = await listar(ambiente(outra.dados, { COLETOR_WHATSAPP_CONVERSAS: "time=outro-grupo@g.us" }), "2026-03-03T15:00:00.000Z");
  const [a, b] = [r.itens[1].assinatura!, r2.itens.find((i) => i.id_externo === "audio/P3")!.assinatura!];
  assert.notEqual(a, b);
  for (const s of [a, b]) assert.ok(!s.includes("@") && !s.includes("grupo"), s);
});

test("whatsapp: teto de dias por coleta corta no fim de um dia, com aviso", async () => {
  const dias = Array.from({ length: 9 }, (_, i) => ({ id: `D${i}`, quando: `2026-04-0${i + 1} 12:00`, texto: `dia ${i + 1}` }));
  const p = ponteComMensagens(dias);
  const r = await listar(ambiente(p.dados, { COLETOR_WHATSAPP_DIAS_POR_COLETA: "7" }));
  assert.equal(r.itens.length, 7);
  assert.equal(r.itens.at(-1)!.id_externo, "2026-04-07");
  assert.match(r.avisos![0], /parou em 7 dias de conversa \(teto COLETOR_WHATSAPP_DIAS_POR_COLETA\)/);
  await assert.rejects(listar(ambiente(p.dados, { COLETOR_WHATSAPP_DIAS_POR_COLETA: "3" })), /de 7 a 3650/);
});

test("whatsapp áudio: já baixado abre direto, sem chamar a ponte; sem arquivo, só POST /media", async () => {
  const p = ponteComMensagens([{ id: "A1", quando: "2026-03-02 10:00", midia: "audio", baixado: "áudio fictício A1" }, { id: "A2", quando: "2026-03-02 11:00", midia: "audio" }]);
  const api = apiDaPonte(p.dados);
  const { itens } = await listar(ambiente(p.dados), null, api.fetch);
  const ler = async (i: ItemColetado) => {
    const fh = await i.arquivo!.abrir();
    try {
      return (await fh.readFile()).toString();
    } finally {
      await fh.close();
    }
  };
  assert.equal(await ler(itens.find((i) => i.id_externo === "audio/A1")!), "áudio fictício A1");
  assert.equal(api.chamadas.length, 0);
  assert.equal(await ler(itens.find((i) => i.id_externo === "audio/A2")!), "áudio fictício A2");
  assert.deepEqual(api.chamadas.map((c) => [c.metodo, c.url, c.corpo]), [["POST", "http://127.0.0.1:8765/media", { chat_jid: GRUPO, id: "A2" }]]);
});

test("whatsapp áudio: só falha definitiva da ponte pula o item; outra falha ou ponte fora do ar para a coleta; arquivo fora da mídia é recusado", async () => {
  const p = ponteComMensagens([{ id: "A2", quando: "2026-03-02 11:00", midia: "audio" }]);
  const abrir = async (opcoes: Parameters<typeof apiDaPonte>[1]) => {
    const { itens } = await listar(ambiente(p.dados), null, apiDaPonte(p.dados, opcoes).fetch);
    return itens.find((i) => i.id_externo === "audio/A2")!.arquivo!.abrir();
  };
  await assert.rejects(abrir({ erro: "Mensagem não encontrada." }), (e: Error) => e instanceof ItemIgnorado && /não tem mais essa mensagem/.test(e.message));
  await assert.rejects(
    abrir({ erro: `falha em ${p.dados}` }),
    (e: Error) => !(e instanceof ItemIgnorado) && /tenta de novo na próxima/.test(e.message) && !e.message.includes(p.dados),
  );
  await assert.rejects(abrir({ foraDoAr: true }), (e: Error) => !(e instanceof ItemIgnorado) && /não respondeu em 127\.0\.0\.1:8765/.test(e.message));
  const fora = path.join(p.dados, "fora.ogg");
  fs.writeFileSync(fora, "x");
  await assert.rejects(abrir({ caminho: fora }), (e: Error) => e instanceof ItemIgnorado && /saiu da pasta liberada/.test(e.message));
});

test("whatsapp áudio: formato que a transcrição não lê vira aviso", async () => {
  const p = ponteComMensagens([{ id: "A3", quando: "2026-03-02 11:00", midia: "audio", mimetype: "audio/amr" }]);
  const r = await listar(ambiente(p.dados));
  assert.deepEqual(r.itens.map((i) => i.id_externo), ["2026-03-02"]);
  assert.deepEqual(r.avisos, ["Áudio time 02/03/2026 11:00, Ana Exemplo pulado: formato .amr não é lido pela transcrição."]);
});
