/**
 * Modelo do editor visual do questionário e a conversão de ida e volta com o JSON Schema.
 *
 * O JSON Schema continua sendo a fonte da verdade salva nas versões; o editor visual só o apresenta como
 * uma lista de perguntas. Para não forçar reprocessamento à toa, a conversão preserva tudo o que o editor não
 * entende: cada pergunta guarda o próprio schema bruto e as edições só alteram as chaves tocadas.
 *
 * Condições: cada pergunta tem uma cadeia de condições (E). Na volta para o schema, perguntas com o mesmo
 * prefixo de cadeia ficam no mesmo `allOf: [{ if, then }]`, aninhado como no original.
 * Sem dependência de Node (roda no navegador).
 */
import type { JSONSchema } from "./types";

export type AnswerKind = "text" | "number" | "boolean" | "date" | "choice" | "multi" | "list" | "group" | "table" | "custom";

export type SubKind = "text" | "number" | "boolean" | "date" | "choice";

export interface Cond {
  if: JSONSchema;
  branch: "then" | "else";
}

export interface BuilderQuestion {
  /** identificador estável só da interface */
  uid: string;
  key: string;
  schema: JSONSchema;
  /** cadeias de condições (OU de E). `[[]]` = sempre perguntada. */
  chains: Cond[][];
  required: boolean;
}

export interface BuilderDoc {
  title: string;
  description: string;
  /** chaves da raiz que o editor não usa, preservadas como estão */
  extra: JSONSchema;
  questions: BuilderQuestion[];
}

/** JSON com chaves ordenadas (igual a `stableStringify`, sem depender de Node). */
export function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableJson(obj[k])}`)
    .join(",")}}`;
}

let seq = 0;
export const newUid = () => `q${Date.now().toString(36)}${(seq++).toString(36)}`;

const ROOT_KEYS = new Set(["title", "description", "type", "properties", "required", "allOf", "if", "then", "else"]);
const NODE_KEYS = new Set(["properties", "required", "allOf", "if", "then", "else"]);

/** JSON Schema → modelo do editor. `warnings` lista o que não pôde ser preservado. */
export function toBuilder(root: JSONSchema): { doc: BuilderDoc; warnings: string[] } {
  const warnings: string[] = [];
  const order: string[] = [];
  const found = new Map<string, BuilderQuestion>();

  const walk = (node: JSONSchema, chain: Cond[]) => {
    if (!node || typeof node !== "object") return;
    const required: string[] = Array.isArray(node.required) ? node.required : [];
    for (const [key, prop] of Object.entries((node.properties ?? {}) as Record<string, JSONSchema>)) {
      if (!prop || typeof prop !== "object") continue;
      if (chain.length && Object.keys(prop).length === 0) continue;
      const q = found.get(key);
      if (q) {
        q.chains.push(chain);
        q.required ||= required.includes(key);
      } else {
        found.set(key, { uid: newUid(), key, schema: prop, chains: [chain], required: required.includes(key) });
        order.push(key);
      }
    }
    const lost = Object.keys(node).filter((k) => !NODE_KEYS.has(k) && !(chain.length === 0 && ROOT_KEYS.has(k)));
    if (chain.length && lost.length) warnings.push(`Chaves ignoradas dentro de uma condição: ${lost.join(", ")}`);
    (node.allOf ?? []).forEach((sub: JSONSchema) => walk(sub, chain));
    if (node.if && typeof node.if === "object") {
      if (node.then) walk(node.then, [...chain, { if: node.if, branch: "then" }]);
      if (node.else) walk(node.else, [...chain, { if: node.if, branch: "else" }]);
    }
  };
  walk(root, []);

  const questions = order.map((k) => {
    const q = found.get(k)!;
    // Uma ocorrência sem condição torna a pergunta sempre ativa (mesma regra do parseQuestionnaire).
    if (q.chains.some((c) => c.length === 0)) q.chains = [[]];
    return q;
  });

  const extra: JSONSchema = {};
  for (const [k, v] of Object.entries(root ?? {})) if (!ROOT_KEYS.has(k)) extra[k] = v;
  return {
    doc: {
      title: typeof root?.title === "string" ? root.title : "",
      description: typeof root?.description === "string" ? root.description : "",
      extra,
      questions,
    },
    warnings,
  };
}

interface Node {
  cond: Cond | null;
  properties: [string, JSONSchema][];
  required: string[];
  children: Node[];
}

/** Modelo do editor → JSON Schema. */
export function fromBuilder(doc: BuilderDoc): JSONSchema {
  const root: Node = { cond: null, properties: [], required: [], children: [] };
  const child = (parent: Node, cond: Cond) => {
    const id = stableJson(cond);
    let c = parent.children.find((n) => stableJson(n.cond) === id);
    if (!c) {
      c = { cond, properties: [], required: [], children: [] };
      parent.children.push(c);
    }
    return c;
  };
  for (const q of doc.questions) {
    for (const chain of q.chains) {
      let node = root;
      for (const cond of chain) node = child(node, cond);
      node.properties.push([q.key, q.schema]);
      if (q.required && !node.required.includes(q.key)) node.required.push(q.key);
    }
  }
  const body = (n: Node): JSONSchema => {
    const out: JSONSchema = {};
    if (n.required.length) out.required = n.required;
    if (n.properties.length) out.properties = Object.fromEntries(n.properties);
    if (n.children.length) out.allOf = n.children.map((c) => ({ if: c.cond!.if, [c.cond!.branch]: body(c) }));
    return out;
  };
  const { required, properties, allOf } = body(root);
  return {
    title: doc.title,
    description: doc.description,
    ...doc.extra,
    type: "object",
    ...(required ? { required } : {}),
    properties: properties ?? {},
    ...(allOf ? { allOf } : {}),
  };
}

// ---------------------------------------------------------------- tipos de resposta

const typeOf = (s: JSONSchema): string | undefined => (Array.isArray(s?.type) ? s.type.find((t: string) => t !== "null") : s?.type);

const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

export function subKindOf(s: JSONSchema): SubKind | null {
  const t = typeOf(s);
  if (t === "string" && isStrings(s.enum)) return "choice";
  if (t === "string" && s.format === "date") return "date";
  if (t === "string" && !s.enum && !s.format) return "text";
  if (t === "number" || t === "integer") return "number";
  if (t === "boolean") return "boolean";
  return null;
}

const simpleObject = (s: JSONSchema) =>
  typeOf(s) === "object" &&
  s.properties &&
  typeof s.properties === "object" &&
  Object.values(s.properties as Record<string, JSONSchema>).every((p) => subKindOf(p) !== null);

export function kindOf(s: JSONSchema): AnswerKind {
  const t = typeOf(s);
  if (t === "array") {
    const it = s.items ?? {};
    if (typeOf(it) === "string" && isStrings(it.enum)) return "multi";
    if (typeOf(it) === "string" && !it.enum) return "list";
    if (simpleObject(it)) return "table";
    return "custom";
  }
  if (t === "object") return simpleObject(s) ? "group" : "custom";
  return subKindOf(s) ?? "custom";
}

export const KIND_LABEL: Record<AnswerKind, string> = {
  text: "Texto",
  number: "Número",
  boolean: "Sim ou não",
  date: "Data",
  choice: "Uma opção da lista",
  multi: "Várias opções da lista",
  list: "Lista de textos",
  group: "Grupo de campos",
  table: "Tabela (vários itens)",
  custom: "Personalizado",
};

export const KIND_HINT: Record<AnswerKind, string> = {
  text: "Uma resposta livre, como um nome, um resumo ou uma descrição.",
  number: "Valores, quantidades, percentuais. A IA devolve só o número.",
  boolean: "Para perguntas cuja resposta é sim ou não.",
  date: "Uma data, como a de assinatura ou de emissão.",
  choice: "A IA escolhe exatamente uma das opções que você definir.",
  multi: "A IA marca todas as opções que se aplicam.",
  list: "Vários textos livres, como uma lista de nomes.",
  group: "Várias informações sobre um mesmo assunto, como percentual e base de cálculo de uma multa.",
  table: "Uma lista de itens com as mesmas colunas, como decisões com responsável e prazo.",
  custom: "Definido no modo JSON. Edite pelo modo JSON (avançado).",
};

export const SUB_LABEL: Record<SubKind, string> = {
  text: "Texto",
  number: "Número",
  boolean: "Sim ou não",
  date: "Data",
  choice: "Opção da lista",
};

/** Chaves que descrevem a pergunta (não o formato) e sobrevivem à troca de tipo. */
const META_KEYS = ["title", "description", "x-critical", "x-instructions", "$comment"];

export function schemaForSub(kind: SubKind, prev: JSONSchema = {}): JSONSchema {
  const keep: JSONSchema = {};
  for (const k of ["title", "description"]) if (prev[k] !== undefined) keep[k] = prev[k];
  switch (kind) {
    case "text":
      return { type: "string", ...keep };
    case "number":
      return { type: "number", ...keep };
    case "boolean":
      return { type: "boolean", ...keep };
    case "date":
      return { type: "string", format: "date", ...keep };
    case "choice":
      return { type: "string", ...keep, enum: isStrings(prev.enum) ? prev.enum : isStrings(prev.items?.enum) ? prev.items.enum : [] };
  }
}

/** Novo schema para a pergunta ao trocar o tipo de resposta, mantendo o texto e as opções quando fizer sentido. */
export function schemaForKind(kind: AnswerKind, prev: JSONSchema): JSONSchema {
  const meta: JSONSchema = {};
  for (const k of META_KEYS) if (prev[k] !== undefined) meta[k] = prev[k];
  const prevOptions: string[] = isStrings(prev.enum) ? prev.enum : isStrings(prev.items?.enum) ? prev.items.enum : [];
  const prevFields: Record<string, JSONSchema> | null = prev.properties ?? prev.items?.properties ?? null;
  const fields = prevFields && Object.keys(prevFields).length ? prevFields : { campo: { type: "string", title: "Campo" } };
  switch (kind) {
    case "text":
    case "number":
    case "boolean":
    case "date":
      return { ...schemaForSub(kind), ...meta };
    case "choice":
      return { type: "string", ...meta, enum: prevOptions };
    case "multi":
      return { type: "array", ...meta, items: { type: "string", enum: prevOptions } };
    case "list":
      return { type: "array", ...meta, items: { type: "string" } };
    case "group":
      return { type: "object", ...meta, properties: fields };
    case "table":
      return { type: "array", ...meta, items: { type: "object", properties: fields } };
    case "custom":
      return prev;
  }
}

/** Identificador a partir do texto: sem acentos, minúsculo, com sublinhado, único entre `taken`. */
export function slugKey(text: string, taken: Iterable<string>, fallback = "pergunta"): string {
  const base =
    text
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 40)
      .replace(/_+$/, "") || fallback;
  const used = new Set(taken);
  const start = /^[0-9]/.test(base) ? `${fallback}_${base}` : base;
  if (!used.has(start)) return start;
  for (let i = 2; ; i++) if (!used.has(`${start}_${i}`)) return `${start}_${i}`;
}

// ---------------------------------------------------------------- condições em linguagem simples

export type RuleOp = "is" | "isNot" | "includes" | "eq" | "gt" | "lt";

export interface Rule {
  field: string;
  op: RuleOp;
  values: (string | number | boolean)[];
}

/** Tenta ler uma condição como uma regra simples sobre uma pergunta. `null` = condição avançada. */
export function readRule(cond: Cond): Rule | null {
  if (cond.branch !== "then") return null;
  const c = cond.if;
  if (!c || typeof c !== "object" || Object.keys(c).some((k) => k !== "properties" && k !== "required")) return null;
  const props = Object.entries((c.properties ?? {}) as Record<string, JSONSchema>);
  if (props.length !== 1) return null;
  const [field, s] = props[0];
  if (!Array.isArray(c.required) || c.required.length !== 1 || c.required[0] !== field) return null;
  if (!s || typeof s !== "object") return null;
  const keys = Object.keys(s);
  if (keys.length !== 1) return null;
  if ("const" in s) return { field, op: "is", values: [s.const] };
  if (Array.isArray(s.enum)) return { field, op: "is", values: s.enum };
  if (s.not && typeof s.not === "object") {
    const n = s.not;
    if (Object.keys(n).length !== 1) return null;
    if ("const" in n) return { field, op: "isNot", values: [n.const] };
    if (Array.isArray(n.enum)) return { field, op: "isNot", values: n.enum };
    return null;
  }
  if (s.contains && typeof s.contains === "object" && Object.keys(s.contains).length === 1) {
    if ("const" in s.contains) return { field, op: "includes", values: [s.contains.const] };
    if (Array.isArray(s.contains.enum)) return { field, op: "includes", values: s.contains.enum };
  }
  if (typeof s.exclusiveMinimum === "number") return { field, op: "gt", values: [s.exclusiveMinimum] };
  if (typeof s.exclusiveMaximum === "number") return { field, op: "lt", values: [s.exclusiveMaximum] };
  return null;
}

const oneOrMany = (values: Rule["values"]) => (values.length === 1 ? { const: values[0] } : { enum: values });

export function writeRule(rule: Rule): Cond {
  let s: JSONSchema;
  switch (rule.op) {
    case "is":
    case "eq":
      s = oneOrMany(rule.values);
      break;
    case "isNot":
      s = { not: oneOrMany(rule.values) };
      break;
    case "includes":
      s = { contains: oneOrMany(rule.values) };
      break;
    case "gt":
      s = { exclusiveMinimum: Number(rule.values[0] ?? 0) };
      break;
    case "lt":
      s = { exclusiveMaximum: Number(rule.values[0] ?? 0) };
      break;
  }
  return { if: { properties: { [rule.field]: s }, required: [rule.field] }, branch: "then" };
}

/** Perguntas citadas por uma condição (qualquer forma). */
export function condFields(cond: Cond): string[] {
  const keys = new Set<string>();
  const visit = (s: unknown) => {
    if (!s || typeof s !== "object") return;
    const n = s as JSONSchema;
    Object.keys(n.properties ?? {}).forEach((k) => keys.add(k));
    (n.required ?? []).forEach((k: string) => keys.add(k));
    for (const comb of ["allOf", "anyOf", "oneOf"]) (n[comb] ?? []).forEach(visit);
    if (n.not) visit(n.not);
  };
  visit(cond.if);
  return [...keys];
}

/** Perguntas que podem ser usadas numa condição: as de resposta fechada (sim/não, opções, número). */
export function canDriveCondition(s: JSONSchema): boolean {
  return ["boolean", "choice", "multi", "number"].includes(kindOf(s));
}

/** Operadores oferecidos para cada tipo de pergunta usada na condição. */
export function opsFor(s: JSONSchema): { op: RuleOp; label: string }[] {
  switch (kindOf(s)) {
    case "boolean":
      return [{ op: "is", label: "for" }];
    case "choice":
      return [
        { op: "is", label: "for" },
        { op: "isNot", label: "não for" },
      ];
    case "multi":
      return [{ op: "includes", label: "incluir" }];
    case "number":
      return [
        { op: "gt", label: "for maior que" },
        { op: "lt", label: "for menor que" },
        { op: "eq", label: "for igual a" },
      ];
    default:
      return [{ op: "is", label: "for" }];
  }
}

/** Valores possíveis da pergunta usada numa condição (vazio = valor livre). */
export function optionsOf(s: JSONSchema): (string | boolean)[] {
  const k = kindOf(s);
  if (k === "boolean") return [true, false];
  if (k === "choice") return s.enum;
  if (k === "multi") return s.items.enum;
  return [];
}

export const formatOption = (v: unknown) => (v === true ? "Sim" : v === false ? "Não" : String(v));

/** Frase curta da condição, para o resumo da pergunta. */
export function describeCond(cond: Cond, titles: Map<string, string>): string {
  const rule = readRule(cond);
  if (!rule) {
    const fields = condFields(cond).map((k) => titles.get(k) ?? k);
    return `condição avançada${fields.length ? ` sobre ${fields.join(", ")}` : ""}`;
  }
  const name = titles.get(rule.field) ?? rule.field;
  const vals = rule.values.map(formatOption);
  const list = vals.length > 1 ? `${vals.slice(0, -1).join(", ")} ou ${vals.at(-1)}` : (vals[0] ?? "…");
  switch (rule.op) {
    case "is":
    case "eq":
      return `${name} = ${list}`;
    case "isNot":
      return `${name} ≠ ${list}`;
    case "includes":
      return `${name} inclui ${list}`;
    case "gt":
      return `${name} > ${vals[0]}`;
    case "lt":
      return `${name} < ${vals[0]}`;
  }
}

/** Problemas que impedem salvar, em linguagem simples (checados antes do servidor). */
export function builderProblems(doc: BuilderDoc): string[] {
  const out: string[] = [];
  if (!doc.questions.length) out.push("Adicione pelo menos uma pergunta.");
  doc.questions.forEach((q, i) => {
    const name = (q.schema.title as string) || `Pergunta ${i + 1}`;
    const s = q.schema;
    if (!s.description && !s.title) out.push(`${name}: escreva o texto da pergunta.`);
    const kind = kindOf(s);
    const opts = kind === "choice" ? s.enum : kind === "multi" ? s.items.enum : null;
    if (opts && opts.length < 2) out.push(`${name}: adicione pelo menos duas opções.`);
    if (kind === "group" || kind === "table") {
      const fields = Object.values((kind === "group" ? s.properties : s.items.properties) as Record<string, JSONSchema>);
      if (fields.some((f) => !f.title)) out.push(`${name}: dê um nome a todos os campos.`);
      if (fields.some((f) => Array.isArray(f.enum) && f.enum.length < 2)) out.push(`${name}: campos de opção precisam de pelo menos duas opções.`);
    }
    for (const chain of q.chains)
      for (const cond of chain) {
        const rule = readRule(cond);
        if (rule && (rule.values.length === 0 || rule.values.some((v) => typeof v === "number" && Number.isNaN(v))))
          out.push(`${name}: escolha o valor da condição.`);
      }
  });
  const keys = doc.questions.map((q) => q.key);
  if (new Set(keys).size !== keys.length) out.push("Há duas perguntas com o mesmo identificador; mude o nome curto de uma delas.");
  return [...new Set(out)];
}
