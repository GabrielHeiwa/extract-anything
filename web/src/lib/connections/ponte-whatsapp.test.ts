import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { abrirBancoDaPonte, clienteDaPonte, enderecoDaPonte, RotaRecusada } from "./ponte-whatsapp";
import { semSegredosNoTexto } from "./segredos";
import { ItemIgnorado } from "./types";
import { apiDaPonte, GRUPO, ponteComMensagens } from "./whatsapp-fake";

// Ponte e conversa fictícias (whatsapp-fake.ts).
test("whatsapp nunca envia: rota fora da lista é recusada antes da rede", async () => {
  const api = apiDaPonte("");
  const pedir = clienteDaPonte(new URL("http://127.0.0.1:8765"), api.fetch);
  for (const rota of ["POST /send", "POST /history", "POST /transcribe", "GET /status", "POST /media/../send", "post /media"]) {
    await assert.rejects(pedir(rota, { chat_jid: GRUPO, text: "oi" }, "x"), RotaRecusada, rota);
  }
  assert.equal(api.chamadas.length, 0);
});

test("whatsapp nunca envia: a ponte só é chamada nesta máquina", () => {
  assert.equal(enderecoDaPonte({}).href, "http://127.0.0.1:8765/");
  assert.equal(enderecoDaPonte({ COLETOR_WHATSAPP_PONTE: "http://localhost:9000" }).port, "9000");
  for (const url of ["http://exemplo.com:8765", "https://127.0.0.1:8765", "http://127.0.0.1:8765/send", "nada"]) {
    assert.throws(() => enderecoDaPonte({ COLETOR_WHATSAPP_PONTE: url }), /COLETOR_WHATSAPP_PONTE inválido/, url);
  }
});

test("whatsapp nunca envia: o cliente também recusa uma ponte fora desta máquina e não segue redirecionamento", async () => {
  let chamadas = 0;
  let init: RequestInit | undefined;
  const espiao = (async (_: unknown, i?: RequestInit) => {
    chamadas++;
    init = i;
    return Response.json({ path: "x" });
  }) as typeof fetch;
  for (const base of ["http://teste.invalid", "https://127.0.0.1:8765", "http://usuario:senha@127.0.0.1:8765"]) {
    await assert.rejects(clienteDaPonte(new URL(base), espiao)("POST /media", {}, "x"), RotaRecusada, base);
  }
  assert.equal(chamadas, 0);
  await clienteDaPonte(enderecoDaPonte({}), espiao)("POST /media", {}, "x");
  assert.equal(init?.redirect, "error");
});

test("whatsapp áudio: só falha definitiva da ponte pula o item; outra falha para a coleta, sem o texto da ponte", async () => {
  const resposta = (error: string) => (async () => Response.json({ error }, { status: 500 })) as typeof fetch;
  const pedir = (error: string) => clienteDaPonte(enderecoDaPonte({}), resposta(error))("POST /media", {}, "Áudio de teste");
  for (const definitiva of ["Mensagem não encontrada.", "Mensagem sem mídia para baixar."]) {
    await assert.rejects(pedir(definitiva), (e) => e instanceof ItemIgnorado && /Áudio de teste pulado/.test(e.message));
  }
  const passageiras = ["Indisponibilidade temporária.", "falha em /dados/media/a.ogg", "", "Sessão não encontrada.", "Servidor sem mídia agora."];
  for (const passageira of passageiras) {
    await assert.rejects(pedir(passageira), (e: Error) => {
      assert.ok(!(e instanceof ItemIgnorado), passageira);
      assert.match(e.message, /tenta de novo na próxima/);
      assert.ok(!/Indisponibilidade|dados|media/.test(e.message));
      return true;
    });
  }
});

test("whatsapp nunca envia: o banco da ponte abre só para leitura", () => {
  const p = ponteComMensagens([{ id: "M1", quando: "2026-03-02 09:15", texto: "Bom dia." }]);
  const db = abrirBancoDaPonte(p.dados);
  try {
    // As duas travas, cada uma conferida sozinha: se uma sumir, o teste falha mesmo com a outra no lugar.
    assert.equal(db.readonly, true);
    assert.equal(db.pragma("query_only", { simple: true }), 1);
    assert.throws(() => db.prepare("INSERT INTO notify_outbox VALUES ('M1', 1, 1)").run(), /readonly|read-only|query_only/i);
    assert.throws(() => db.exec("UPDATE messages SET text = 'x'"), /readonly|read-only|query_only/i);
  } finally {
    db.close();
  }
  assert.throws(() => abrirBancoDaPonte(path.join(p.dados, "nao-existe")), /não pode ser lido/);
});

test("filtro de segredos no texto: formatos de chave e valores de credencial do .env", () => {
  const env = { MEU_TOKEN: "valor-secreto-123", OUTRA: "valor-que-fica" };
  // Chaves fictícias montadas em partes, para nenhum detector de segredo confundir o teste com uma chave real.
  const github = ["gh", "p_", "abcdefghijklmnopqrstuvwxyz0123456789"].join("");
  const aws = ["AK", "IA", "ABCDEFGHIJKLMNOP"].join("");
  const texto = `a ${github} b ${aws} c valor-secreto-123 d valor-que-fica`;
  assert.equal(semSegredosNoTexto(texto, env), "a [segredo removido] b [segredo removido] c [segredo removido] d valor-que-fica");
});

test("filtro de segredos: valor do .env sai inteiro, mesmo com formato conhecido no começo ou outro valor dentro", () => {
  const comFormato = ["gh", "p_", "x".repeat(35), "_resto-da-credencial"].join("");
  assert.equal(semSegredosNoTexto(`a ${comFormato} b`, { DEMO_TOKEN: comFormato }), "a [segredo removido] b");
  const env = { CURTA_KEY: "parte-secreta", LONGA_SECRET: "prefixo-parte-secreta-sufixo" };
  assert.equal(semSegredosNoTexto("x prefixo-parte-secreta-sufixo y parte-secreta", env), "x [segredo removido] y [segredo removido]");
});
