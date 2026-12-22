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

test("filtro: emoji e outros caracteres fora do plano básico no começo, no meio e no fim do texto", () => {
  const lista = lerListaDeNomes("Fulano Demo\nAcme Demonstração => (cliente)");
  // Cada um ocupa 2 posições no texto: emoji, bandeira, emoji com tom de pele, ideograma raro, símbolo musical.
  const largos = ["😀", "🚀", "🇧🇷", "👍🏽", "𠀋", "𝄞"];
  for (const x of largos) {
    const casos: [string, string][] = [
      [`${x} Reunião: Fulano Demo aprovou o prazo`, `${x} Reunião: (nome removido) aprovou o prazo`],
      [`${x} Fulano Demo`, `${x} (nome removido)`],
      [`${x} Deploy aprovado por Fulano Demo`, `${x} Deploy aprovado por (nome removido)`],
      [`${x}${x}${x} Falei com Fulano Demo.`, `${x}${x}${x} Falei com (nome removido).`],
      [`Falei ${x} com Fulano Demo ${x} hoje`, `Falei ${x} com (nome removido) ${x} hoje`],
      [`Falei com Fulano Demo ${x}${x}`, `Falei com (nome removido) ${x}${x}`],
      [`${x} Fulano Demo ${x} Fulano Demo ${x}`, `${x} (nome removido) ${x} (nome removido) ${x}`],
      [`${x}Fulano Demo${x}`, `${x}(nome removido)${x}`],
    ];
    for (const [texto, esperado] of casos) assert.deepEqual(filtrarNomes(texto, lista), { texto: esperado, trocas: texto.split("Fulano").length - 1 }, texto);
  }
  // Letra fora do plano básico que vira letra comum (negrito matemático) continua sendo pega.
  assert.equal(filtrarNomes("Visto por 𝐅𝐮𝐥𝐚𝐧𝐨 Demo ontem", lista).texto, "Visto por (nome removido) ontem");
  assert.equal(filtrarNomes("📄 Ata Acme Demonstração", lista).texto, "📄 Ata (cliente)");
});

test("cartões com emoji: título, resumo público com 12 emoji e nome de arquivo saem limpos", () => {
  const lista = lerListaDeNomes("Fulano Demo\nAcme Demonstração => (cliente)");
  const r = {
    ...registro,
    titulo: "🚀 Deploy aprovado por Fulano Demo",
    resumo_publico: `${"🎉".repeat(12)} Fulano Demo fechou o contrato com a outra empresa hoje cedo.`,
  };
  const { cartoes, fonte, trocas } = montarCartoes(
    { ...pedido, escopo: { sigilo: "publico" }, registros: [r], fonte: { ...pedido.fonte, nome: "📄 Ata Acme Demonstração", origem: "ata.pdf" } },
    lista,
  );
  assert.equal(cartoes[0].titulo, "🚀 Deploy aprovado por (nome removido)");
  assert.equal(cartoes[0].resumo_publico, `${"🎉".repeat(12)} (nome removido) fechou o contrato com a outra empresa hoje cedo.`);
  assert.equal(fonte.titulo, "📄 Ata (cliente)");
  assert.equal(trocas, 3);
});

test("título da fonte que é um endereço: mesmo corte da url; com nome, vai só o site ou um título neutro", () => {
  const lista = lerListaDeNomes("Fulano Demo\nAcme Demonstração => (cliente)");
  // Sem sigilo: nível cliente (cliente:acme).
  const fonteCom = (endereco: string, sigilo?: string) =>
    montarCartoes({ ...pedido, escopo: sigilo ? { sigilo } : { cliente: "acme" }, fonte: { ...pedido.fonte, nome: endereco, origem: endereco } }, lista).fonte;
  // Nível cliente: sem token, sem usuário e senha.
  const comToken = fonteCom("https://exemplo.test/docs/ata?token=abc&quem=visitante");
  assert.equal(comToken.titulo, "https://exemplo.test/docs/ata");
  assert.equal(comToken.url, "https://exemplo.test/docs/ata");
  const comSenha = fonteCom("https://usuario:senha-ficticia@exemplo.test/docs/ata");
  assert.equal(comSenha.titulo, "https://exemplo.test/docs/ata");
  assert.equal(comSenha.url, "https://exemplo.test/docs/ata");
  // Nome no caminho: o título fica só com o site, em qualquer nível; no publico, a url também não vai.
  assert.equal(fonteCom("https://exemplo.test/pessoas/fulano-demo/perfil?aba=1").titulo, "exemplo.test");
  const publico = fonteCom("https://exemplo.test/pessoas/fulano-demo/perfil?aba=1", "publico");
  assert.equal(publico.titulo, "exemplo.test");
  assert.equal(publico.url, null);
  // Caminho que não dá para decodificar: só o site. Nome no site, ou endereço inválido: título neutro.
  assert.equal(fonteCom("https://exemplo.test/Fulano%20Demo/desconto-100%").titulo, "exemplo.test");
  assert.equal(fonteCom("https://acme-demonstracao.exemplo.test/x", "publico").titulo, "página web");
  assert.equal(fonteCom("https://[endereço quebrado").titulo, "página web");
  for (const f of [comToken, comSenha, publico]) assert.doesNotMatch(JSON.stringify(f), /token|senha-ficticia|fulano/i);
});

test("referência da fonte: páginas que só mudam depois do ? não viram uma fonte só", () => {
  const fonteCom = (id: string, origem: string) => montarCartoes({ ...pedido, fonte: { ...pedido.fonte, id, origem } }, nomes).fonte;
  const um = fonteCom("src-1", "https://exemplo.test/ver?id=1");
  const dois = fonteCom("src-2", "https://exemplo.test/ver?id=2");
  assert.equal(um.url, "https://exemplo.test/ver");
  assert.equal(dois.url, "https://exemplo.test/ver");
  assert.equal(um.referencia, "extract-anything:src-1");
  assert.equal(dois.referencia, "extract-anything:src-2");
  // Rota depois de "#/" ou "#!" e usuário no endereço também separam páginas.
  assert.equal(fonteCom("src-3", "https://exemplo.test/app#/pedidos/3").referencia, "extract-anything:src-3");
  assert.equal(fonteCom("src-4", "https://exemplo.test/app#!/pedidos/4").referencia, "extract-anything:src-4");
  assert.equal(fonteCom("src-5", "https://usuario@exemplo.test/app").referencia, "extract-anything:src-5");
  // Sem corte, ou só uma âncora na mesma página: a referência é o endereço.
  assert.equal(fonteCom("src-6", "https://exemplo.test/ver").referencia, "https://exemplo.test/ver");
  assert.equal(fonteCom("src-7", "https://exemplo.test/ver#secao-2").referencia, "https://exemplo.test/ver");
});

test("endereço no publico: % solto, codificação dupla e qualquer separador não desligam a conferência", () => {
  const lista = lerListaDeNomes("Fulano Demo");
  const urlNoPublico = (origem: string) => montarCartoes({ ...pedido, escopo: { sigilo: "publico" }, fonte: { ...pedido.fonte, origem } }, lista).fonte.url;
  for (const origem of [
    "https://exemplo.test/Fulano%20Demo",
    "https://exemplo.test/Fulano%20Demo/desconto-100%",
    "https://exemplo.test/outro%20texto/desconto-100%",
    "https://exemplo.test/Fulano%2520Demo",
    ...["~", ",", ":", "=", "&", ";", "%2C"].map((s) => `https://exemplo.test/Fulano${s}Demo`),
  ])
    assert.equal(urlNoPublico(origem), null, origem);
  // Sem nome e legível: vai. Um "%" solto sem nada codificado não esconde nada.
  assert.equal(urlNoPublico("https://exemplo.test/desconto%20de%20natal"), "https://exemplo.test/desconto%20de%20natal");
  assert.equal(urlNoPublico("https://exemplo.test/desconto-100%/x"), "https://exemplo.test/desconto-100%/x");
});

test("site com acento (punycode): o nome é conferido na forma legível, no título, na url e na referência", () => {
  const lista = lerListaDeNomes("Fulano Demo\nAcme Demonstração => (cliente)");
  const fonteCom = (endereco: string, sigilo?: string) =>
    montarCartoes({ ...pedido, escopo: sigilo ? { sigilo } : { cliente: "acme" }, fonte: { ...pedido.fonte, nome: endereco, origem: endereco } }, lista).fonte;
  for (const endereco of ["https://acme-demonstração.exemplo.test/x", "https://xn--acme-demonstrao-xkb1e.exemplo.test/x", "https://XN--ACME-DEMONSTRAO-XKB1E.exemplo.test/x"]) {
    for (const sigilo of [undefined, "publico"]) assert.equal(fonteCom(endereco, sigilo).titulo, "página web", `${endereco} ${sigilo}`);
    const publico = fonteCom(endereco, "publico");
    assert.equal(publico.url, null, endereco);
    assert.equal(publico.referencia, "extract-anything:src-1", endereco);
    assert.doesNotMatch(JSON.stringify(publico), /acme|xn--/i, endereco);
  }
  // Site com acento sem nome da lista continua indo.
  assert.equal(fonteCom("https://café.exemplo.test/x", "publico").url, "https://xn--caf-dma.exemplo.test/x");
});

test("endereço: HTTPS em maiúsculas, conferência no endereço limpo e no original, 4 vezes codificado", () => {
  const lista = lerListaDeNomes("Fulano Demo");
  const fonteCom = (endereco: string, sigilo?: string) =>
    montarCartoes({ ...pedido, escopo: sigilo ? { sigilo } : { cliente: "acme" }, fonte: { ...pedido.fonte, nome: endereco, origem: endereco } }, lista).fonte;
  // Esquema em maiúsculas também é endereço: título e url cortados.
  const maiusculo = fonteCom("HTTPS://exemplo.test/x?token=abc");
  assert.equal(maiusculo.titulo, "https://exemplo.test/x");
  assert.equal(maiusculo.url, "https://exemplo.test/x");
  // Só o endereço limpo mostra o nome ("../" resolvido junta as duas palavras).
  const soLimpo = fonteCom("https://exemplo.test/fulano/x/../demo", "publico");
  assert.equal(soLimpo.url, null);
  assert.equal(soLimpo.titulo, "exemplo.test");
  // Só o original mostra o nome (usuário no endereço, que o corte tira): na dúvida, não vai.
  const soOriginal = fonteCom("https://fulano-demo@exemplo.test/x", "publico");
  assert.equal(soOriginal.url, null);
  assert.equal(soOriginal.titulo, "exemplo.test");
  // Codificado 4 vezes: depois de 3 decodificações ainda sobra %XX, então não dá para conferir e não vai.
  assert.equal(fonteCom("https://exemplo.test/Fulano%25252520Demo", "publico").url, null);
  assert.equal(fonteCom("https://exemplo.test/outro%25252520texto", "publico").url, null);
});

test("site com acento (punycode): o nome inteiro no texto que sai (xn--) também conta", () => {
  const lista = lerListaDeNomes("Fulano Demo\nAcme Demonstração => (cliente)");
  const fonteCom = (endereco: string, sigilo?: string) =>
    montarCartoes({ ...pedido, escopo: sigilo ? { sigilo } : { cliente: "acme" }, fonte: { ...pedido.fonte, nome: endereco, origem: endereco } }, lista).fonte;
  for (const endereco of [
    "https://fulano-demoé.exemplo.test/x",
    "https://xn--fulano-demo-lbb.exemplo.test/x",
    "https://exemplo.test/docs/xn--fulano-demo/ata",
    // Dois "xn--" no site, nome no segundo; e "XN--" maiúsculo no caminho.
    "https://xn--caf-dma.xn--acme-demonstrao-xkb1e.exemplo.test/x",
    "https://exemplo.test/XN--ACME-DEMONSTRAO-XKB1E",
  ]) {
    const publico = fonteCom(endereco, "publico");
    assert.equal(publico.url, null, endereco);
    assert.equal(publico.referencia, "extract-anything:src-1", endereco);
    for (const sigilo of [undefined, "publico"]) assert.doesNotMatch(fonteCom(endereco, sigilo).titulo, /fulano|acme|xn--/i, `${endereco} ${sigilo}`);
  }
});
