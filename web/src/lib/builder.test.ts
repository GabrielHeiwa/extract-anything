import assert from "node:assert/strict";
import { test } from "node:test";
import { fromBuilder, kindOf, readRule, schemaForKind, slugKey, stableJson, toBuilder, writeRule } from "./builder";
import { diffQuestionnaires, isActive, parseQuestionnaire } from "./questionnaire";
import { TEMPLATES } from "./templates";

test("ida e volta pelo editor visual não muda nenhuma pergunta", () => {
  for (const [name, { schema }] of Object.entries(TEMPLATES)) {
    const { doc, warnings } = toBuilder(schema);
    assert.deepEqual(warnings, [], name);
    const back = fromBuilder(doc);
    const diff = diffQuestionnaires(parseQuestionnaire(schema), parseQuestionnaire(back));
    assert.ok(
      diff.every((d) => d.kind === "unchanged"),
      `${name}: ${JSON.stringify(diff.filter((d) => d.kind !== "unchanged"))}`,
    );
    // Uma segunda volta é estável.
    assert.equal(stableJson(fromBuilder(toBuilder(back).doc)), stableJson(back), name);
  }
  // O template com allOf aninhado volta idêntico.
  assert.equal(stableJson(fromBuilder(toBuilder(TEMPLATES.contratos.schema).doc)), stableJson(TEMPLATES.contratos.schema));
});

test("preserva chaves da raiz e da pergunta que o editor não conhece", () => {
  const schema = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: "T",
    description: "",
    type: "object",
    properties: { cnpj: { type: "string", pattern: "^\\d{14}$", title: "CNPJ", "x-instructions": "só dígitos" } },
  };
  const { doc } = toBuilder(schema);
  assert.equal(kindOf(doc.questions[0].schema), "text");
  assert.equal(stableJson(fromBuilder(doc)), stableJson(schema));
});

test("condições simples viram regras e voltam iguais", () => {
  const qn = parseQuestionnaire(TEMPLATES.contratos.schema);
  const { doc } = toBuilder(TEMPLATES.contratos.schema);
  const multa = doc.questions.find((q) => q.key === "multa")!;
  assert.deepEqual(
    multa.chains[0].map((c) => readRule(c)),
    [
      { field: "tipo_documento", op: "is", values: ["contrato"] },
      { field: "tem_multa", op: "is", values: [true] },
    ],
  );
  for (const q of doc.questions) for (const c of q.chains[0]) assert.deepEqual(writeRule(readRule(c)!), c);
  assert.ok(qn.byKey.get("multa"));
});

test("regras novas funcionam na avaliação das condições", () => {
  const { doc } = toBuilder(TEMPLATES.reunioes.schema);
  doc.questions.push({
    uid: "x",
    key: "concorrente",
    schema: { type: "string", title: "Concorrente", description: "Qual concorrente foi citado?" },
    chains: [[writeRule({ field: "temas", op: "includes", values: ["concorrência"] })]],
    required: false,
  });
  doc.questions.push({
    uid: "y",
    key: "motivo",
    schema: { type: "string", title: "Motivo" },
    chains: [[writeRule({ field: "sentimento", op: "isNot", values: ["positivo"] })]],
    required: false,
  });
  const qn = parseQuestionnaire(fromBuilder(doc));
  assert.equal(isActive(qn.byKey.get("concorrente")!, { temas: ["preço", "concorrência"] }), true);
  assert.equal(isActive(qn.byKey.get("concorrente")!, { temas: ["preço"] }), false);
  assert.equal(isActive(qn.byKey.get("motivo")!, { sentimento: "negativo" }), true);
  assert.equal(isActive(qn.byKey.get("motivo")!, { sentimento: "positivo" }), false);
  assert.equal(isActive(qn.byKey.get("motivo")!, {}), false);
});

test("trocar o tipo mantém o texto e as opções", () => {
  const s = schemaForKind("multi", { type: "string", title: "Tema", description: "Qual?", enum: ["a", "b"], "x-critical": true });
  assert.deepEqual(s, { type: "array", title: "Tema", description: "Qual?", "x-critical": true, items: { type: "string", enum: ["a", "b"] } });
  assert.equal(kindOf(schemaForKind("table", s)), "table");
  assert.equal(kindOf({ type: "object" }), "custom");
});

test("gera identificadores legíveis e únicos", () => {
  assert.equal(slugKey("Qual é o valor total (R$)?", []), "qual_e_o_valor_total_r");
  assert.equal(slugKey("Empresa", ["empresa"]), "empresa_2");
  assert.equal(slugKey("", []), "pergunta");
  assert.equal(slugKey("2024", []), "pergunta_2024");
});
