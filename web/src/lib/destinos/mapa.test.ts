import assert from "node:assert/strict";
import { test } from "node:test";
import { parseQuestionnaire } from "../questionnaire";
import { CAMPOS_GALILEU } from "./catalogo";
import { aplicarMapa, camposDaResposta, normalizarNome, sugerirMapa, validarMapa, type Mapa } from "./mapa";

// Questionário fictício no formato de cartões de conhecimento.
const cartoes = (extra: Record<string, unknown> = {}) =>
  parseQuestionnaire({
    type: "object",
    properties: {
      cartoes: {
        title: "Cartões",
        type: "array",
        items: {
          type: "object",
          properties: {
            tipo: { type: "string", enum: ["erro", "aprendizado"] },
            titulo: { type: "string" },
            problema: { type: "string" },
            causa: { type: "string" },
            correcao: { type: "string" },
            onde_vale: { type: "string" },
            tecnologias: { type: "array", items: { type: "string" } },
            resumo_publico: { type: "string" },
            fontes: { type: "array", items: { type: "string" } },
            ...extra,
          },
        },
      },
      observacao: { title: "Observação", type: "string" },
    },
  });

const origensDe = (mapa: Mapa, destino: string) => mapa.itens.find((i) => i.destino === destino)?.origens;

test("campos da resposta: lista de objetos abre um nível e guarda de que lista veio", () => {
  const campos = camposDaResposta(cartoes());
  assert.deepEqual(campos[0], { caminho: "cartoes[].tipo", titulo: "Cartões › Tipo", lista: "cartoes" });
  assert.deepEqual(campos.at(-1), { caminho: "observacao", titulo: "Observação", lista: null });
  assert.equal(campos.find((c) => c.caminho === "cartoes[].onde_vale")?.titulo, "Cartões › Onde vale");
});

test("normalizar: sem acento, minúsculo e só letras e números", () => {
  assert.equal(normalizarNome("Resumo_Público"), "resumopublico");
});

test("sugestão: mesmo nome primeiro, depois sinônimo; conteúdo junta os vários campos", () => {
  const s = sugerirMapa(CAMPOS_GALILEU, camposDaResposta(cartoes()));
  assert.deepEqual(origensDe(s.mapa, "tipo"), ["cartoes[].tipo"]);
  assert.deepEqual(origensDe(s.mapa, "titulo"), ["cartoes[].titulo"]);
  assert.deepEqual(origensDe(s.mapa, "resumo_publico"), ["cartoes[].resumo_publico"]);
  assert.deepEqual(origensDe(s.mapa, "conteudo"), [
    "cartoes[].problema",
    "cartoes[].causa",
    "cartoes[].correcao",
    "cartoes[].onde_vale",
    "cartoes[].fontes",
  ]);
  assert.equal(s.motivos.titulo, "nome");
  assert.equal(s.motivos.conteudo, "sinonimo");
  // Domínio é protegido: nunca vem da resposta.
  assert.deepEqual(origensDe(s.mapa, "dominio"), []);
  assert.deepEqual(s.semPar, ["valido_ate", "dominio"]);
  assert.deepEqual(s.sobrando, ["observacao"]);
});

test("sugestão: cada campo da resposta é usado uma vez só, e parecido não vale para valores fechados", () => {
  const qn = parseQuestionnaire({
    type: "object",
    properties: {
      nome: { type: "string" },
      titulo_curto: { type: "string" },
      categoria_interna: { type: "string" },
    },
  });
  const s = sugerirMapa(CAMPOS_GALILEU, camposDaResposta(qn));
  assert.deepEqual(origensDe(s.mapa, "titulo"), ["nome"]); // sinônimo
  assert.deepEqual(origensDe(s.mapa, "tipo"), []); // "categoria_interna" só seria parecido
  assert.ok(!s.mapa.itens.some((i) => i.destino !== "titulo" && i.origens.includes("nome")));
});

test("versão nova: mantém o que ainda existe, sugere o resto e mostra o que sumiu e o que ficou sem par", () => {
  const v1 = camposDaResposta(cartoes());
  const anterior = sugerirMapa(CAMPOS_GALILEU, v1).mapa;
  anterior.itens.find((i) => i.destino === "titulo")!.origens = ["cartoes[].problema"]; // escolha da pessoa
  anterior.fixos = { dominio: "dev" };

  const v2 = camposDaResposta(
    parseQuestionnaire({
      type: "object",
      properties: {
        cartoes: {
          title: "Cartões",
          type: "array",
          items: {
            type: "object",
            properties: {
              tipo: { type: "string" },
              problema: { type: "string" },
              licao: { type: "string" },
              resumo: { type: "string" },
            },
          },
        },
      },
    }),
  );
  const s = sugerirMapa(CAMPOS_GALILEU, v2, anterior);
  assert.deepEqual(origensDe(s.mapa, "titulo"), ["cartoes[].problema"]);
  assert.equal(s.motivos.titulo, "anterior");
  assert.deepEqual(origensDe(s.mapa, "resumo_publico"), ["cartoes[].resumo"]); // resumo_publico sumiu; sinônimo
  assert.deepEqual(s.mapa.fixos, { dominio: "dev" });
  assert.ok(s.sumiram.some((x) => x.destino === "resumo_publico" && x.origem === "cartoes[].resumo_publico"));
  assert.ok(s.sumiram.some((x) => x.destino === "tecnologias"));
  assert.ok(s.semPar.includes("tecnologias"));
  assert.ok(!s.semPar.includes("dominio"));
  assert.deepEqual(s.sobrando, ["cartoes[].licao"]);
});

test("validar: protegido, lista misturada, obrigatório sem par e valor fixo fora da lista", () => {
  const campos = camposDaResposta(
    parseQuestionnaire({
      type: "object",
      properties: {
        a: { type: "array", items: { type: "object", properties: { titulo: { type: "string" } } } },
        b: { type: "array", items: { type: "object", properties: { texto: { type: "string" } } } },
        area: { type: "string" },
      },
    }),
  );
  const problemas = validarMapa(CAMPOS_GALILEU, campos, {
    itens: [
      { destino: "titulo", origens: ["a[].titulo", "area"] },
      { destino: "conteudo", origens: ["b[].texto", "nao_existe"] },
      { destino: "dominio", origens: ["area"] },
    ],
    fixos: { tipo: "outro", inventado: "x" },
  });
  const texto = problemas.join("\n");
  assert.match(texto, /"Título" aceita um campo só/);
  assert.match(texto, /não tem o campo "nao_existe"/);
  assert.match(texto, /"Domínio" não pode vir da resposta/);
  assert.match(texto, /mais de uma lista/);
  assert.match(texto, /"outro" não é um valor aceito/);
  assert.match(texto, /não tem o campo "inventado"/);
  assert.match(texto, /"Resumo público" é obrigatório/);
});

test("validar: o mapa sugerido com domínio fixo pode ser salvo", () => {
  const campos = camposDaResposta(cartoes());
  const { mapa } = sugerirMapa(CAMPOS_GALILEU, campos);
  mapa.fixos = { dominio: "dev" };
  assert.deepEqual(validarMapa(CAMPOS_GALILEU, campos, mapa), []);
});

test("aplicar: cada item da lista vira um registro, com conteúdo em blocos e valor fixo", () => {
  const campos = camposDaResposta(cartoes());
  const { mapa } = sugerirMapa(CAMPOS_GALILEU, campos);
  mapa.fixos = { dominio: "dev", tipo: "aprendizado" };
  const registros = aplicarMapa(CAMPOS_GALILEU, campos, mapa, {
    observacao: "fora do mapa",
    cartoes: [
      {
        tipo: "erro",
        titulo: "Fila travada após deploy",
        problema: "A fila parou.",
        causa: "Trava esquecida.",
        onde_vale: "Workers com SQLite.",
        tecnologias: ["SQLite", "Node.js"],
        resumo_publico: "A fila de tarefas parou depois de uma publicação.",
        fontes: ["PR #1", "commit abc1234"],
      },
      { titulo: "Sem tipo", resumo_publico: "  ", tecnologias: [] },
    ],
  });
  assert.equal(registros.length, 2);
  assert.deepEqual(registros[0], {
    tipo: "erro",
    titulo: "Fila travada após deploy",
    conteudo:
      "Problema: A fila parou.\n\nCausa: Trava esquecida.\n\nOnde vale: Workers com SQLite.\n\nFontes: PR #1, commit abc1234",
    resumo_publico: "A fila de tarefas parou depois de uma publicação.",
    tecnologias: ["SQLite", "Node.js"],
    dominio: "dev",
  });
  // Resposta vazia usa o valor fixo; campo vazio fica fora do registro.
  assert.deepEqual(registros[1], { tipo: "aprendizado", titulo: "Sem tipo", dominio: "dev" });
});

test("aplicar: sem lista no mapa, a resposta inteira vira um registro só", () => {
  const qn = parseQuestionnaire({ type: "object", properties: { titulo: { type: "string" }, resumo: { type: "string" } } });
  const campos = camposDaResposta(qn);
  const { mapa } = sugerirMapa(CAMPOS_GALILEU, campos);
  const registros = aplicarMapa(CAMPOS_GALILEU, campos, mapa, { titulo: "Um título", resumo: "Um resumo qualquer." });
  assert.deepEqual(registros, [{ titulo: "Um título", resumo_publico: "Um resumo qualquer." }]);
});
