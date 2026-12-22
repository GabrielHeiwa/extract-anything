import assert from "node:assert/strict";
import { test } from "node:test";
import { formatarEscopo, formatarEscopoGravado, lerEscopo, resolverEscopo, validarEscopo, validarRegras, type RegraDeEscopo } from "./escopo";

// Escopos e labels fictícios.
const padrao = { projeto: "demo" };
const regras: RegraDeEscopo[] = [
  { label: "cliente:acme", escopo: { cliente: "acme" } },
  { label: "cliente:globex", escopo: { cliente: "globex" } },
  { label: "interno", escopo: { projeto: "interno", cliente: "acme" } },
];

test("padrão: sem regra que valha, o item recebe o escopo padrão da fonte", () => {
  const r = resolverEscopo(padrao, regras, ["tipo:bug"]);
  assert.deepEqual(r, { estado: "resolvido", escopo: { projeto: "demo" }, origem: "escopo padrão da fonte" });
});

test("regra de tag vence o padrão: a label define a chave e o padrão completa as outras", () => {
  const r = resolverEscopo({ projeto: "demo", cliente: "padrao" }, regras, ["tipo:bug", "cliente:acme"]);
  assert.equal(r.estado, "resolvido");
  if (r.estado !== "resolvido") return;
  assert.deepEqual(r.escopo, { projeto: "demo", cliente: "acme" });
  assert.equal(r.origem, "regra do rótulo “cliente:acme” e escopo padrão da fonte");
});

test("regra de tag vence o padrão também na chave que os dois definem", () => {
  const r = resolverEscopo(padrao, regras, ["interno"]);
  assert.equal(r.estado, "resolvido");
  if (r.estado !== "resolvido") return;
  assert.deepEqual(r.escopo, { projeto: "interno", cliente: "acme" });
  assert.equal(r.origem, "regra do rótulo “interno”", "o padrão não completou nada");
});

test("a label casa sem diferenciar maiúsculas nem espaços nas pontas", () => {
  const r = resolverEscopo({}, regras, ["  Cliente:ACME "]);
  assert.equal(r.estado, "resolvido");
  if (r.estado === "resolvido") assert.deepEqual(r.escopo, { cliente: "acme" });
});

test("duas regras que concordam se somam", () => {
  const r = resolverEscopo({}, regras, ["cliente:acme", "interno"]);
  assert.equal(r.estado, "resolvido");
  if (r.estado !== "resolvido") return;
  assert.deepEqual(r.escopo, { cliente: "acme", projeto: "interno" });
  assert.equal(r.origem, "regras dos rótulos “cliente:acme”, “interno”");
});

test("conflito: duas regras que discordam numa chave deixam o item em precisa de escopo", () => {
  const r = resolverEscopo(padrao, regras, ["cliente:acme", "cliente:globex"]);
  assert.deepEqual(r, {
    estado: "precisa",
    motivo: "conflito: o rótulo “cliente:acme” diz cliente=acme e o rótulo “cliente:globex” diz cliente=globex",
  });
});

test("conflito vence o padrão: mesmo com escopo padrão o item fica sem escopo", () => {
  const r = resolverEscopo({ cliente: "acme", projeto: "demo" }, regras, ["cliente:globex", "cliente:acme"]);
  assert.equal(r.estado, "precisa");
});

test("ausência: sem regra que valha e sem padrão, o item fica em precisa de escopo", () => {
  assert.deepEqual(resolverEscopo({}, regras, ["tipo:bug"]), {
    estado: "precisa",
    motivo: "nenhuma regra de rótulo vale para o item e a fonte não tem escopo padrão",
  });
  assert.equal(resolverEscopo({}, [], []).estado, "precisa");
});

test("a resolução é determinística: a ordem das labels não muda o escopo", () => {
  const a = resolverEscopo(padrao, regras, ["interno", "cliente:acme"]);
  const b = resolverEscopo(padrao, regras, ["cliente:acme", "interno"]);
  assert.equal(a.estado, "resolvido");
  assert.equal(b.estado, "resolvido");
  if (a.estado === "resolvido" && b.estado === "resolvido") assert.equal(formatarEscopo(a.escopo), formatarEscopo(b.escopo));
});

test("formatarEscopo: chaves em ordem alfabética", () => {
  assert.equal(formatarEscopo({ projeto: "demo", cliente: "acme" }), "cliente=acme, projeto=demo");
  assert.equal(formatarEscopo(null), "");
  assert.equal(formatarEscopo({}), "");
});

test("lerEscopo: lê o texto da tela separado por vírgula, ponto e vírgula ou linha", () => {
  assert.deepEqual(lerEscopo("projeto=demo, cliente=acme;equipe=dados\nregiao=sul"), {
    escopo: { projeto: "demo", cliente: "acme", equipe: "dados", regiao: "sul" },
    problemas: [],
  });
  assert.deepEqual(lerEscopo("   "), { escopo: {}, problemas: [] });
});

test("lerEscopo: aponta formato errado, chave repetida, chave e valor inválidos", () => {
  assert.match(lerEscopo("projeto").problemas[0], /formato chave=valor/);
  assert.match(lerEscopo("projeto=a, projeto=b").problemas[0], /aparece mais de uma vez/);
  assert.match(lerEscopo("Projeto=demo").problemas[0], /chave "Projeto"/);
  assert.match(lerEscopo("projeto=um valor").problemas[0], /valor de "projeto"/);
  assert.match(lerEscopo("projeto=").problemas[0], /valor de "projeto"/);
});

test("lerEscopo: chave com nome de propriedade do objeto é recusada pelo formato, não como repetida", () => {
  for (const chave of ["constructor", "toString", "hasOwnProperty"]) {
    const { problemas } = lerEscopo(`${chave}=a`);
    assert.equal(problemas.length, 1, chave);
    assert.match(problemas[0], new RegExp(`chave "${chave}" deve começar`));
  }
});

test("validarEscopo: exige objeto de textos e no máximo 10 pares", () => {
  assert.deepEqual(validarEscopo({ projeto: " demo " }, "escopo_padrao"), { escopo: { projeto: "demo" }, problemas: [] });
  assert.match(validarEscopo("projeto=demo", "escopo_padrao").problemas[0], /objeto/);
  assert.match(validarEscopo([], "escopo_padrao").problemas[0], /objeto/);
  assert.match(validarEscopo({ projeto: 1 }, "escopo_padrao").problemas[0], /deve ser texto/);
  const muitos = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`k${i}`, "v"]));
  assert.match(validarEscopo(muitos, "escopo_padrao").problemas.at(-1)!, /no máximo 10/);
});

test("validarRegras: lista, label obrigatória, sem label repetida e sem regra vazia", () => {
  assert.deepEqual(validarRegras([{ label: " cliente:acme ", escopo: { cliente: "acme" } }]), {
    regras: [{ label: "cliente:acme", escopo: { cliente: "acme" } }],
    problemas: [],
  });
  assert.match(validarRegras({}).problemas[0], /lista/);
  assert.match(validarRegras([{ label: "", escopo: { a: "b" } }]).problemas[0], /rótulo de 1 a 100/);
  assert.match(
    validarRegras([
      { label: "cliente:acme", escopo: { cliente: "acme" } },
      { label: "CLIENTE:ACME", escopo: { cliente: "globex" } },
    ]).problemas[0],
    /já existe uma regra/,
  );
  assert.match(validarRegras([{ label: "x", escopo: {} }]).problemas[0], /pelo menos um par/);
  assert.match(validarRegras([{ label: "x", escopo: { Cliente: "acme" } }]).problemas[0], /chave "Cliente"/);
});

test("escopo gravado no conteúdo sai na tela no mesmo formato; gravação ilegível não quebra a tela", () => {
  assert.equal(formatarEscopoGravado('{"projeto":"demo","cliente":"acme"}'), "cliente=acme, projeto=demo");
  assert.equal(formatarEscopoGravado(null), "");
  assert.equal(formatarEscopoGravado("não é json"), "");
  assert.equal(formatarEscopoGravado("[1,2]"), "");
});
