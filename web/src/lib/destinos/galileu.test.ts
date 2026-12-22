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

// ---------- rodada 2 da revisão ----------

test("filtro: espaços repetidos, quebra de linha do Windows, invisíveis e largura cheia não escapam", () => {
  const lista = lerListaDeNomes("Fulano Demo\n");
  const casos: [string, string][] = [
    ["dois espaços", "Visto por Fulano  Demo ontem"],
    ["tabulação e espaços", "Visto por Fulano \t  Demo ontem"],
    ["quebra de linha do Windows", "Visto por Fulano\r\nDemo ontem"],
    ["espaço de largura zero", "Visto por Fu\u200Blano Demo ontem"],
    ["hífen invisível", "Visto por Fula\u00ADno Demo ontem"],
    ["junção invisível", "Visto por Fulano\u2060 Demo ontem"],
    ["marca de ordem de bytes", "Visto por Fulano D\uFEFFemo ontem"],
    ["letras de largura cheia", "Visto por \uFF26\uFF55\uFF4C\uFF41\uFF4E\uFF4F \uFF24\uFF45\uFF4D\uFF4F ontem"],
    ["espaço ideográfico", "Visto por Fulano\u3000Demo ontem"],
  ];
  for (const [caso, texto] of casos) {
    const r = filtrarNomes(texto, lista);
    assert.equal(r.texto, "Visto por (nome removido) ontem", caso);
    assert.equal(r.trocas, 1, caso);
  }
  // Invisível no lugar do espaço também separa palavras.
  assert.equal(filtrarNomes("Visto por\u200BFulano Demo", lista).texto, "Visto por\u200B(nome removido)");
  // O resto do texto não muda: espaços fora do nome ficam como estavam.
  assert.equal(filtrarNomes("A  b\r\nFulano Demo  c", lista).texto, "A  b\r\n(nome removido)  c");
  // Na lista, a mesma normalização vale para o nome escrito.
  assert.equal(filtrarNomes("Fulano Demo", lerListaDeNomes("\uFF26ulano   Demo")).texto, "(nome removido)");
});

test("lista de nomes: nome com menos de 3 letras é recusado e bloqueia o envio", () => {
  assert.throws(() => lerListaDeNomes("Fulano\nJo\n"), /linha 2 da lista de nomes tem menos de 3 letras/);
  assert.throws(() => lerListaDeNomes("Z"), /menos de 3 letras/);
  assert.equal(lerListaDeNomes("Ana\n => troca\n").length, 1);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ea-galileu-curto-"));
  const arq = (nome: string, texto: string) => (fs.writeFileSync(path.join(dir, nome), texto), path.join(dir, nome));
  const env = {
    GALILEU_URL: "postgres://agente@127.0.0.1:5432/galileu",
    GALILEU_AGENTE_SENHA_FILE: arq("senha", "senha-de-teste"),
    GALILEU_CHAVE_FILE: arq("chave", "chave-de-teste"),
    GALILEU_NOMES_PROIBIDOS_FILE: arq("nomes", "Fulano\nX\n"),
  };
  assert.throws(() => lerConfigGalileu(env), (e: Error) => e instanceof EnvioBloqueado && /linha 2/.test(e.message) && !e.message.includes("X\n"));
});

test("sigilo: só os níveis da lista; nomes internos do JavaScript são recusados", () => {
  for (const sigilo of ["toString", "constructor", "__proto__", "hasOwnProperty", "valueOf", "isPrototypeOf"])
    assert.throws(() => sigiloDoEscopo({ sigilo, dominio: "dev" }), EnvioBloqueado, sigilo);
  for (const sigilo of ["publico", "kaisen", "dominio", "privado", "secreto"]) assert.equal(sigiloDoEscopo({ sigilo, dominio: "dev" }).escopo, sigilo);
});

test("domínio: o do escopo do conteúdo ganha do valor fixo do mapa", () => {
  const { cartoes, fonte } = montarCartoes({ ...pedido, escopo: { sigilo: "kaisen", dominio: "demo" }, registros: [{ ...registro, dominio: "dev" }] }, nomes);
  assert.equal(cartoes[0].dominio, "demo");
  assert.equal(fonte.dominio, "demo");
  // Sem domínio no escopo, vale o fixo.
  assert.equal(montarCartoes(pedido, nomes).cartoes[0].dominio, "dev");
});

test("sigilo publico: o filtro vale para todo texto enviado; nos outros níveis, conteúdo e tecnologias seguem o sigilo", () => {
  const comNomes = { ...registro, conteudo: "Problema: Fulano de Tal achou a fila parada na Acme Ltda.", tecnologias: ["SQLite", "Fulano"] };
  const publico = montarCartoes({ ...pedido, escopo: { sigilo: "publico" }, registros: [comNomes] }, nomes);
  assert.equal(publico.cartoes[0].escopo, "publico");
  assert.equal(publico.cartoes[0].conteudo, "Problema: (nome removido) achou a fila parada na o cliente.");
  assert.deepEqual(publico.cartoes[0].tecnologias, ["SQLite", "(nome removido)"]);
  assert.equal(publico.cartoes[0].titulo, "Fila parou depois do deploy do (nome removido)");
  assert.equal(publico.fonte.titulo, "Conversa com (nome removido)");
  assert.equal(publico.trocas, 6);

  const interno = montarCartoes({ ...pedido, registros: [comNomes] }, nomes);
  assert.equal(interno.cartoes[0].conteudo, comNomes.conteudo);
  assert.deepEqual(interno.cartoes[0].tecnologias, comNomes.tecnologias);
});

test("endereço da fonte: sai sem o que vem depois de ? ou #; no publico, endereço com nome não vai", () => {
  const fonteCom = (origem: string, escopo: Record<string, string> = { sigilo: "kaisen" }) =>
    montarCartoes({ ...pedido, escopo, fonte: { ...pedido.fonte, origem } }, nomes).fonte;
  assert.equal(fonteCom("https://exemplo.test/issues/1?token=abc&u=Fulano").url, "https://exemplo.test/issues/1");
  assert.equal(fonteCom("https://exemplo.test/issues/1#comentario-de-fulano").referencia, "https://exemplo.test/issues/1");
  // Nos outros níveis o caminho segue o sigilo; no publico, um nome no caminho tira o endereço.
  assert.equal(fonteCom("https://exemplo.test/fulano-de-tal/1").url, "https://exemplo.test/fulano-de-tal/1");
  for (const origem of ["https://exemplo.test/fulano-de-tal/1", "https://exemplo.test/Fulano%20de%20Tal", "https://acme-ltda.exemplo.test/x"]) {
    const f = fonteCom(origem, { sigilo: "publico" });
    assert.equal(f.url, null, origem);
    assert.equal(f.referencia, "extract-anything:src-1", origem);
  }
  assert.equal(fonteCom("https://exemplo.test/issues/1", { sigilo: "publico" }).url, "https://exemplo.test/issues/1");
});
