/**
 * Leitura do questionário escrito em JSON Schema.
 *
 * Convenções:
 *  - Cada propriedade (em `properties`, inclusive dentro de `then`/`else`) é uma pergunta.
 *    O texto da pergunta é `description` (ou `title`, ou a própria chave).
 *  - O tipo da resposta é o schema da propriedade (string, number, boolean, enum, array, object...).
 *  - Perguntas condicionais usam o `if/then/else` padrão do JSON Schema, direto na raiz ou dentro de `allOf`:
 *      { "if": { "properties": { "tipo": { "const": "contrato" } }, "required": ["tipo"] },
 *        "then": { "properties": { "multa": { ... } } } }
 *    Condições podem ser aninhadas (um `then` com o seu próprio `allOf`/`if`).
 *  - Extensões opcionais por pergunta: `x-critical: true` (sempre roda a checagem de concordância)
 *    e `x-instructions: "..."` (instruções extras para o modelo).
 *  - O `description` da raiz é usado como contexto geral para todas as perguntas.
 *
 * O mesmo schema alimenta o formulário (react-jsonschema-form), que também entende if/then/else.
 */
import Ajv from "ajv";
import addFormats from "ajv-formats";
import { sha256, stableStringify } from "./stable";
import type { JSONSchema } from "./types";

export interface Condition {
  if: JSONSchema;
  branch: "then" | "else";
}

export interface Question {
  key: string;
  title: string;
  question: string;
  schema: JSONSchema;
  /** OU de cadeias E: a pergunta está ativa se alguma cadeia for verdadeira. Cadeia vazia = sempre ativa. */
  conditions: Condition[][];
  dependsOn: string[];
  critical: boolean;
  definitionHash: string;
  /** hash das condições — mudar só a condição não exige perguntar de novo */
  conditionHash: string;
}

export interface Questionnaire {
  title: string;
  context: string;
  questions: Question[];
  byKey: Map<string, Question>;
}

export class QuestionnaireError extends Error {
  constructor(public readonly problems: string[]) {
    super(problems.join("\n"));
  }
}

export function createAjv() {
  const ajv = new Ajv({ strict: false, allErrors: true });
  addFormats(ajv);
  return ajv;
}

const ajv = createAjv();

function referencedKeys(ifSchema: JSONSchema): string[] {
  const keys = new Set<string>();
  const visit = (s: unknown) => {
    if (!s || typeof s !== "object") return;
    const node = s as JSONSchema;
    Object.keys(node.properties ?? {}).forEach((k) => keys.add(k));
    (node.required ?? []).forEach((k: string) => keys.add(k));
    for (const comb of ["allOf", "anyOf", "oneOf"]) (node[comb] ?? []).forEach(visit);
    if (node.not) visit(node.not);
  };
  visit(ifSchema);
  return [...keys];
}

/** Remove chaves só de apresentação, para que renomear o título não force reprocessamento. */
function definitionOf(prop: JSONSchema): JSONSchema {
  const strip = (s: unknown): unknown => {
    if (Array.isArray(s)) return s.map(strip);
    if (!s || typeof s !== "object") return s;
    const out: JSONSchema = {};
    for (const [k, v] of Object.entries(s as JSONSchema)) {
      if (k === "x-critical" || k === "$comment" || k.startsWith("ui:")) continue;
      if (k === "title" && (s as JSONSchema).description) continue;
      out[k] = strip(v);
    }
    return out;
  };
  return strip(prop) as JSONSchema;
}

export function parseQuestionnaire(root: JSONSchema): Questionnaire {
  const problems: string[] = [];
  if (!root || typeof root !== "object" || Array.isArray(root)) {
    throw new QuestionnaireError(["O questionário precisa ser um objeto JSON Schema."]);
  }
  if (root.type && root.type !== "object") problems.push('A raiz do schema precisa ter "type": "object".');

  try {
    ajv.compile(root);
  } catch (err) {
    problems.push(`JSON Schema inválido: ${(err as Error).message}`);
  }

  const context = typeof root.description === "string" ? root.description : "";
  const found = new Map<string, { schema: JSONSchema; chains: Condition[][] }>();

  const walk = (node: unknown, chain: Condition[], where: string) => {
    if (!node || typeof node !== "object") return;
    const n = node as JSONSchema;
    for (const [key, prop] of Object.entries(n.properties ?? {})) {
      if (!prop || typeof prop !== "object") continue;
      if (where !== "raiz" && chain.length && Object.keys(prop as object).length === 0) continue;
      const entry = found.get(key);
      if (!entry) {
        found.set(key, { schema: prop as JSONSchema, chains: [chain] });
      } else {
        if (stableStringify(entry.schema) !== stableStringify(prop)) {
          problems.push(`A pergunta "${key}" aparece com definições diferentes (${where}). Use a mesma definição.`);
        }
        entry.chains.push(chain);
      }
    }
    (n.allOf ?? []).forEach((sub: unknown, i: number) => walk(sub, chain, `${where} > allOf[${i}]`));
    if (n.if && typeof n.if === "object") {
      if (n.then) walk(n.then, [...chain, { if: n.if, branch: "then" }], `${where} > then`);
      if (n.else) walk(n.else, [...chain, { if: n.if, branch: "else" }], `${where} > else`);
    }
    for (const unsupported of ["oneOf", "anyOf", "dependencies", "dependentSchemas"]) {
      if (n[unsupported] && where === "raiz") {
        problems.push(`"${unsupported}" na raiz não é suportado para condicionais; use if/then/else.`);
      }
    }
  };
  walk(root, [], "raiz");

  if (found.size === 0) problems.push("O questionário não tem nenhuma pergunta (properties).");

  const questions: Question[] = [];
  for (const [key, { schema, chains }] of found) {
    // Se alguma ocorrência é incondicional, a pergunta é sempre ativa.
    const conditions = chains.some((c) => c.length === 0) ? [[]] : chains;
    const dependsOn = [...new Set(conditions.flat().flatMap((c) => referencedKeys(c.if)))];
    for (const dep of dependsOn) {
      if (!found.has(dep)) problems.push(`A condição da pergunta "${key}" usa "${dep}", que não é uma pergunta.`);
      if (dep === key) problems.push(`A pergunta "${key}" depende dela mesma.`);
    }
    const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
    if (type === "object" && !schema.properties) {
      problems.push(`A pergunta "${key}" é do tipo object mas não define "properties".`);
    }
    const definition = definitionOf(schema);
    questions.push({
      key,
      title: schema.title ?? key,
      question: schema.description ?? schema.title ?? key,
      schema,
      conditions,
      dependsOn,
      critical: schema["x-critical"] === true,
      definitionHash: sha256(stableStringify({ context, definition })).slice(0, 32),
      conditionHash: sha256(stableStringify(conditions)).slice(0, 16),
    });
  }

  // Detecta ciclos de dependência.
  const byKey = new Map(questions.map((q) => [q.key, q]));
  const state = new Map<string, 1 | 2>();
  const visit = (k: string, path: string[]): void => {
    if (state.get(k) === 2) return;
    if (state.get(k) === 1) {
      problems.push(`Dependência circular: ${[...path, k].join(" → ")}`);
      return;
    }
    state.set(k, 1);
    for (const d of byKey.get(k)?.dependsOn ?? []) if (byKey.has(d)) visit(d, [...path, k]);
    state.set(k, 2);
  };
  questions.forEach((q) => visit(q.key, []));

  if (problems.length) throw new QuestionnaireError([...new Set(problems)]);
  return { title: root.title ?? "", context, questions, byKey };
}

/** Avalia se a pergunta está ativa dadas as respostas já obtidas. */
export function isActive(q: Question, answered: Record<string, unknown>): boolean {
  return q.conditions.some((chain) =>
    chain.every((cond) => {
      const ok = ajv.validate(cond.if, answered) as boolean;
      return cond.branch === "then" ? ok : !ok;
    }),
  );
}

export type DiffKind = "added" | "removed" | "changed" | "condition_changed" | "unchanged";

export interface QuestionDiff {
  key: string;
  title: string;
  kind: DiffKind;
}

/** Compara duas versões do questionário pergunta a pergunta. */
export function diffQuestionnaires(prev: Questionnaire | null, next: Questionnaire): QuestionDiff[] {
  const out: QuestionDiff[] = [];
  for (const q of next.questions) {
    const old = prev?.byKey.get(q.key);
    let kind: DiffKind = "added";
    if (old) {
      if (old.definitionHash !== q.definitionHash) kind = "changed";
      else if (old.conditionHash !== q.conditionHash) kind = "condition_changed";
      else kind = "unchanged";
    }
    out.push({ key: q.key, title: q.title, kind });
  }
  for (const q of prev?.questions ?? []) {
    if (!next.byKey.has(q.key)) out.push({ key: q.key, title: q.title, kind: "removed" });
  }
  return out;
}

/** Ordem de execução em camadas (perguntas de uma mesma camada vão juntas ao LLM). */
export function layers(qn: Questionnaire): Question[][] {
  const done = new Set<string>();
  const remaining = new Set(qn.questions.map((q) => q.key));
  const result: Question[][] = [];
  while (remaining.size) {
    const layer = [...remaining]
      .map((k) => qn.byKey.get(k)!)
      .filter((q) => q.dependsOn.every((d) => done.has(d)));
    if (!layer.length) throw new QuestionnaireError(["Dependência circular entre perguntas."]);
    layer.forEach((q) => {
      remaining.delete(q.key);
    });
    layer.forEach((q) => done.add(q.key));
    result.push(layer);
  }
  return result;
}
