import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { EnvioBloqueado, enviarAoGalileu, lerConfigGalileu, montarCartoes, opcoesDaConexao, sigiloDoEscopo, type ClientePg, type ConfigGalileu } from "./galileu";
import { filtrarNomes, lerListaDeNomes } from "./nomes";

// Nomes, clientes e segredos fictícios.
const nomes = lerListaDeNomes("# pessoas e clientes\nFulano de Tal\nFulano\nAcme Ltda => o cliente\n  \nJoão\n");

test("lista de nomes: ignora comentário e linha vazia; o nome mais longo vem primeiro", () => {
  assert.deepEqual(
    nomes.map((n) => n.nome),
    ["Fulano de Tal", "Acme Ltda", "Fulano", "João"],
  );
  assert.equal(nomes.find((n) => n.nome === "Acme Ltda")?.troca, "o cliente");
});

test("filtro: troca sem olhar maiúsculas nem acentos, só palavra inteira", () => {
  const r = filtrarNomes("FULANO DE TAL e fulano falaram com joao (Acme ltda). Fulanos e Joãozinho ficam.", nomes);
  assert.equal(r.texto, "(nome removido) e (nome removido) falaram com (nome removido) (o cliente). Fulanos e Joãozinho ficam.");
  assert.equal(r.trocas, 4);
  // Texto já decomposto (acento separado da letra) também casa.
  assert.equal(filtrarNomes("Falou com Joa\u0303o.", nomes).texto, "Falou com (nome removido).");
  // A troca pode conter o nome sem entrar em laço.
  assert.equal(filtrarNomes("Fulano e Fulano", lerListaDeNomes("Fulano => Fulano X")).texto, "Fulano X e Fulano X");
});

test("sigilo: vem do escopo, o mais restrito vence, e sem sigilo nem cliente bloqueia", () => {
  assert.deepEqual(sigiloDoEscopo({ sigilo: "kaisen", dominio: "dev" }), { escopo: "kaisen", cliente: null, dominio: "dev" });
  assert.deepEqual(sigiloDoEscopo({ sigilo: "publico", cliente: "acme" }, "dev"), { escopo: "cliente:acme", cliente: "acme", dominio: "dev" });
  assert.equal(sigiloDoEscopo({ sigilo: "secreto", cliente: "acme" }, "dev").escopo, "secreto");
  assert.throws(() => sigiloDoEscopo({ projeto: "demo" }, "dev"), EnvioBloqueado);
  assert.throws(() => sigiloDoEscopo({ sigilo: "aberto" }, "dev"), /não existe/);
  assert.throws(() => sigiloDoEscopo({ cliente: "Acme Ltda" }, "dev"), /formato/);
  assert.throws(() => sigiloDoEscopo({ sigilo: "kaisen" }), /sem domínio/);
});

const registro = {
  tipo: "erro",
  titulo: "Fila parou depois do deploy do Fulano",
  conteudo: "Problema: a fila parou.",
  resumo_publico: "A Acme Ltda viu a fila de tarefas parar depois de uma publicação.",
  tecnologias: ["SQLite"],
  dominio: "dev",
};
const pedido = {
  registros: [registro],
  escopo: { sigilo: "kaisen" },
  fonte: { id: "src-1", nome: "Conversa com Fulano", origem: "https://exemplo.test/issues/1", tipo: "extract-anything" },
};

test("cartões: título, resumo e título da fonte passam pelo filtro; conteúdo é do escopo", () => {
  const { cartoes, fonte, trocas } = montarCartoes(pedido, nomes);
  assert.equal(cartoes[0].titulo, "Fila parou depois do deploy do (nome removido)");
  assert.equal(cartoes[0].resumo_publico, "A o cliente viu a fila de tarefas parar depois de uma publicação.");
  assert.equal(cartoes[0].escopo, "kaisen");
  assert.equal(fonte.referencia, "https://exemplo.test/issues/1");
  assert.equal(fonte.titulo, "Conversa com (nome removido)");
  assert.equal(trocas, 3);
  const semUrl = montarCartoes({ ...pedido, fonte: { ...pedido.fonte, origem: "ata.pdf" } }, nomes).fonte;
  assert.equal(semUrl.referencia, "extract-anything:src-1");
  assert.throws(() => montarCartoes({ ...pedido, registros: [{ ...registro, resumo_publico: "curto" }] }, nomes), /cartão 1: resumo/);
});

/** Banco falso: grava as consultas e responde como o Galileu. */
function bancoFalso(papel = { rolsuper: false, rolbypassrls: false }, falhaNoRegistrar = false) {
  const consultas: { sql: string; params?: unknown[] }[] = [];
  let n = 0;
  const cliente: ClientePg = {
    async query(sql, params) {
      consultas.push({ sql, params });
      if (sql.includes("pg_roles")) return { rows: [papel] };
      if (sql.includes("galileu.registrar")) {
        if (falhaNoRegistrar) throw new Error("fonte não encontrada ou sem acesso");
        return { rows: [{ r: { id: `gal-00000${++n}`, escopo: "kaisen" } }] };
      }
      return { rows: [] };
    },
    async end() {},
  };
  return { cliente, consultas, conectar: async () => cliente };
}

const cfg: ConfigGalileu = { url: "postgres://agente@127.0.0.1/galileu", senha: "senha-de-teste", chave: "chave-de-teste", nomes };

test("envio: uma transação, chave como parâmetro, fonte antes do cartão", async () => {
  const b = bancoFalso();
  const r = await enviarAoGalileu({ ...pedido, registros: [registro, { ...registro, titulo: "Outro cartão" }] }, cfg, b.conectar);
  assert.deepEqual(r.ids, ["gal-000001", "gal-000002"]);
  const sqls = b.consultas.map((c) => c.sql.trim().split(/\s+/).slice(0, 3).join(" "));
  assert.deepEqual(sqls, [
    "SELECT rolsuper, rolbypassrls",
    "BEGIN",
    "SELECT set_config('galileu.chave', $1,",
    "SELECT 1 FROM",
    "INSERT INTO galileu.fontes",
    "SELECT galileu.registrar($1::jsonb, $2::text[],",
    "SELECT galileu.registrar($1::jsonb, $2::text[],",
    "COMMIT",
  ]);
  assert.deepEqual(b.consultas[2].params, ["chave-de-teste"]);
  assert.ok(!b.consultas.some((c) => c.sql.includes("chave-de-teste") || c.sql.includes("senha-de-teste")));
  const cartao = JSON.parse(String(b.consultas[5].params![0]));
  assert.equal(cartao.escopo, "kaisen");
  assert.deepEqual(b.consultas[5].params![1], ["https://exemplo.test/issues/1"]);
});

test("envio: usuário administrador é recusado antes de escrever", async () => {
  for (const papel of [{ rolsuper: true, rolbypassrls: false }, { rolsuper: false, rolbypassrls: true }]) {
    const b = bancoFalso(papel);
    await assert.rejects(enviarAoGalileu(pedido, cfg, b.conectar), /administrador/);
    assert.equal(b.consultas.length, 1);
  }
});

test("envio: erro no meio desfaz tudo", async () => {
  const b = bancoFalso(undefined, true);
  await assert.rejects(enviarAoGalileu(pedido, cfg, b.conectar), /fonte não encontrada/);
  assert.equal(b.consultas.at(-1)?.sql, "ROLLBACK");
});

test("configuração: segredos vêm de arquivos; senha na URL e lista vazia bloqueiam", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ea-galileu-cfg-"));
  const arq = (nome: string, texto: string) => (fs.writeFileSync(path.join(dir, nome), texto), path.join(dir, nome));
  const env = {
    GALILEU_URL: "postgres://agente@127.0.0.1:5432/galileu",
    GALILEU_AGENTE_SENHA_FILE: arq("senha", "senha-de-teste\n"),
    GALILEU_CHAVE_FILE: arq("chave", "chave-de-teste\n"),
    GALILEU_NOMES_PROIBIDOS_FILE: arq("nomes", "Fulano\n"),
  };
  const c = lerConfigGalileu(env);
  assert.equal(c.senha, "senha-de-teste");
  assert.equal(c.nomes.length, 1);
  assert.throws(() => lerConfigGalileu({ ...env, GALILEU_URL: "postgres://agente:segredo@127.0.0.1/galileu" }), /tire a senha/);
  assert.throws(() => lerConfigGalileu({ ...env, GALILEU_NOMES_PROIBIDOS_FILE: arq("vazia", "# nada\n") }), /lista de nomes/);
  assert.throws(() => lerConfigGalileu({ ...env, GALILEU_CHAVE_FILE: undefined }), /GALILEU_CHAVE_FILE/);
  const erro = (() => {
    try {
      lerConfigGalileu({ ...env, GALILEU_CHAVE_FILE: path.join(dir, "nao-existe") });
    } catch (e) {
      return (e as Error).message;
    }
  })();
  assert.ok(erro && !erro.includes(dir), "a mensagem não mostra o caminho do segredo");
});

test("conexão: a senha do arquivo vai junto (a URL não tem senha)", () => {
  const o = opcoesDaConexao({ url: "postgres://galileu_agente@127.0.0.1:5499/galileu?sslmode=require", senha: "senha-ficticia" });
  assert.deepEqual(
    { host: o.host, port: o.port, user: o.user, database: o.database, password: o.password, ssl: o.ssl },
    { host: "127.0.0.1", port: 5499, user: "galileu_agente", database: "galileu", password: "senha-ficticia", ssl: true },
  );
  assert.equal(opcoesDaConexao({ url: "postgres://galileu_agente@banco/galileu", senha: "x" }).port, 5432);
  assert.equal(opcoesDaConexao({ url: "postgres://galileu_agente@banco/galileu", senha: "x" }).ssl, undefined);
});
