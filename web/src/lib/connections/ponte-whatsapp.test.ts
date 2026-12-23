import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { abrirBancoDaPonte, clienteDaPonte, enderecoDaPonte, RotaRecusada } from "./ponte-whatsapp";
import { semSegredosNoTexto } from "./segredos";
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

test("whatsapp nunca envia: o banco da ponte abre só para leitura", () => {
  const p = ponteComMensagens([{ id: "M1", quando: "2026-03-02 09:15", texto: "Bom dia." }]);
  const db = abrirBancoDaPonte(p.dados);
  try {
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
