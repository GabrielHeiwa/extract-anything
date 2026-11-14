import assert from "node:assert/strict";
import { test } from "node:test";
import { applyConsistency, assessAnswer, SourceIndex, valuesEqual } from "./extraction/confidence";
import { cleanValue } from "./extraction/engine";
import { buildResponseSchema, toStrict } from "./extraction/strict-schema";
import { diffQuestionnaires, isActive, layers, parseQuestionnaire, QuestionnaireError } from "./questionnaire";
import { TEMPLATES } from "./templates";

const contratos = TEMPLATES.contratos.schema;

test("lê perguntas, condições aninhadas e dependências", () => {
  const qn = parseQuestionnaire(contratos);
  const keys = qn.questions.map((q) => q.key).sort();
  assert.deepEqual(keys, ["data_documento", "empresa", "multa", "tem_multa", "tipo_documento", "valor_total", "vigencia_meses"]);
  assert.deepEqual(qn.byKey.get("multa")!.dependsOn.sort(), ["tem_multa", "tipo_documento"]);
  assert.equal(qn.byKey.get("valor_total")!.critical, true);
  const ls = layers(qn).map((l) => l.map((q) => q.key).sort());
  assert.deepEqual(ls, [["data_documento", "empresa", "tipo_documento"], ["tem_multa", "valor_total", "vigencia_meses"], ["multa"]]);
});

test("avalia condições com as respostas", () => {
  const qn = parseQuestionnaire(contratos);
  const multa = qn.byKey.get("multa")!;
  const valor = qn.byKey.get("valor_total")!;
  assert.equal(isActive(multa, { tipo_documento: "contrato", tem_multa: true }), true);
  assert.equal(isActive(multa, { tipo_documento: "contrato", tem_multa: false }), false);
  assert.equal(isActive(multa, { tipo_documento: "nota_fiscal", tem_multa: true }), false);
  assert.equal(isActive(valor, { tipo_documento: "outro" }), false);
  assert.equal(isActive(valor, {}), false, "required no if: sem resposta, condição falsa");
});

test("título não muda o hash; descrição muda; condição só muda conditionHash", () => {
  const a = parseQuestionnaire(contratos);
  const renamed = structuredClone(contratos) as any;
  renamed.properties.empresa.title = "Fornecedor";
  renamed.properties.empresa.description = "Qual é a empresa fornecedora?";
  renamed.allOf[0].if.properties.tipo_documento.enum = ["contrato"];
  const b = parseQuestionnaire(renamed);
  const diff = Object.fromEntries(diffQuestionnaires(a, b).map((d) => [d.key, d.kind]));
  assert.equal(diff.empresa, "changed");
  assert.equal(diff.valor_total, "condition_changed");
  assert.equal(diff.tipo_documento, "unchanged");

  const onlyTitle = structuredClone(contratos) as any;
  onlyTitle.properties.tipo_documento.title = "Categoria";
  const c = parseQuestionnaire(onlyTitle);
  assert.equal(c.byKey.get("tipo_documento")!.definitionHash, a.byKey.get("tipo_documento")!.definitionHash);
});

test("detecta problemas no questionário", () => {
  assert.throws(
    () => parseQuestionnaire({ type: "object", properties: { a: { type: "string" } }, if: { properties: { x: { const: 1 } } }, then: { properties: { b: { type: "string" } } } }),
    (err: unknown) => err instanceof QuestionnaireError && err.problems.some((p) => p.includes('"x"')),
  );
  assert.throws(() => parseQuestionnaire({ type: "object", properties: {} }), QuestionnaireError);
});

test("converte schema para o modo strict da OpenAI", () => {
  const s = toStrict({ type: "object", properties: { a: { type: "number", minimum: 0 }, b: { type: "string" } }, required: ["a"] });
  assert.equal(s.additionalProperties, false);
  assert.deepEqual(s.required, ["a", "b"]);
  assert.deepEqual(s.properties.b.type, ["string", "null"]);
  assert.match(s.properties.a.description, /mínimo: 0/);
  const r = buildResponseSchema([{ id: "q1", question: "Tipo?", schema: { type: "string", enum: ["x", "y"] } }]);
  assert.deepEqual(r.properties.q1.properties.value.enum, ["x", "y", null]);
});

test("remove nulls de campos opcionais", () => {
  const schema = { type: "object", properties: { a: { type: "number" }, b: { type: "string" } }, required: ["a"] };
  assert.deepEqual(cleanValue(schema, { a: 1, b: null }), { a: 1 });
});

test("confiança: evidência, valor e schema", () => {
  const index = new SourceIndex("[página 1]\nO valor total do contrato é de R$ 12.500,00, pago em 10 parcelas.");
  const evExact = [{ quote: "valor total do contrato é de R$ 12.500,00", location: "página 1", match: index.match("valor total do contrato é de R$ 12.500,00") }];
  assert.equal(evExact[0].match, "exact");
  const high = assessAnswer({ schema: { type: "number", minimum: 0 }, value: 12500, evidence: evExact });
  assert.equal(high.confidence, "high");

  const wrongValue = assessAnswer({ schema: { type: "number" }, value: 9999, evidence: evExact });
  assert.equal(wrongValue.confidence, "medium");

  const invented = [{ quote: "multa de 20% sobre o saldo", location: "página 1", match: index.match("multa de 20% sobre o saldo") }];
  assert.equal(assessAnswer({ schema: { type: "number" }, value: 20, evidence: invented }).confidence, "low");

  const invalid = assessAnswer({ schema: { type: "number", minimum: 0 }, value: -1, evidence: [] });
  assert.equal(invalid.confidence, "low");

  const diverged = applyConsistency(high, { found: true, value: 12500 }, { found: true, value: 1250 });
  assert.equal(diverged.confidence, "low");
  assert.ok(valuesEqual(["b", "a"], ["A", "b"]));
});
