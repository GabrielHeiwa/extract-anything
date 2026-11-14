/**
 * Converte o schema de cada pergunta para o subconjunto aceito pelo modo `strict`
 * dos Structured Outputs da OpenAI (todas as propriedades obrigatórias,
 * additionalProperties=false, opcionais viram nullable). Restrições que o modo
 * strict não garante (minimum, format, pattern...) viram texto na descrição e são
 * validadas depois com Ajv contra o schema original.
 */
import type { JSONSchema } from "../types";

const CONSTRAINT_LABELS: Record<string, string> = {
  minimum: "mínimo",
  maximum: "máximo",
  exclusiveMinimum: "maior que",
  exclusiveMaximum: "menor que",
  minLength: "tamanho mínimo",
  maxLength: "tamanho máximo",
  pattern: "padrão (regex)",
  format: "formato",
  minItems: "mínimo de itens",
  maxItems: "máximo de itens",
  multipleOf: "múltiplo de",
};

const FORMAT_HINTS: Record<string, string> = {
  date: "AAAA-MM-DD",
  "date-time": "ISO 8601, ex. 2024-05-31T14:00:00Z",
  time: "HH:MM:SS",
  email: "e-mail",
  uri: "URL completa",
};

function describe(s: JSONSchema): string | undefined {
  const parts: string[] = [];
  if (typeof s.description === "string") parts.push(s.description);
  else if (typeof s.title === "string") parts.push(s.title);
  for (const [k, label] of Object.entries(CONSTRAINT_LABELS)) {
    if (s[k] === undefined) continue;
    const hint = k === "format" && FORMAT_HINTS[s[k]] ? ` (${FORMAT_HINTS[s[k]]})` : "";
    parts.push(`${label}: ${s[k]}${hint}`);
  }
  if (typeof s["x-instructions"] === "string") parts.push(s["x-instructions"]);
  return parts.length ? parts.join(". ") : undefined;
}

function primaryType(s: JSONSchema): string {
  if (Array.isArray(s.type)) return s.type.find((t: string) => t !== "null") ?? "string";
  if (typeof s.type === "string") return s.type;
  const sample = s.enum?.[0] ?? s.const;
  if (sample !== undefined) {
    if (typeof sample === "number") return Number.isInteger(sample) ? "integer" : "number";
    if (typeof sample === "boolean") return "boolean";
    return "string";
  }
  if (s.properties) return "object";
  if (s.items) return "array";
  return "string";
}

export function nullable(s: JSONSchema): JSONSchema {
  if (s.anyOf) return { ...s, anyOf: [...s.anyOf, { type: "null" }] };
  if (s.enum) return { ...s, type: [s.type, "null"], enum: [...s.enum, null] };
  return { ...s, type: [s.type, "null"] };
}

export function toStrict(s: JSONSchema): JSONSchema {
  const base: JSONSchema = {};
  const description = describe(s);
  if (description) base.description = description;

  const variants = s.anyOf ?? s.oneOf;
  if (Array.isArray(variants)) {
    const nonNull = variants.filter((v: JSONSchema) => v.type !== "null");
    return { ...base, anyOf: nonNull.map(toStrict) };
  }

  const type = primaryType(s);
  if (s.const !== undefined) return { ...base, type, enum: [s.const] };
  if (Array.isArray(s.enum)) return { ...base, type, enum: s.enum.filter((v: unknown) => v !== null) };

  switch (type) {
    case "object": {
      const props: Record<string, JSONSchema> = s.properties ?? {};
      const required = new Set<string>(s.required ?? []);
      const properties: Record<string, JSONSchema> = {};
      for (const [k, v] of Object.entries(props)) {
        const converted = toStrict(v);
        properties[k] = required.has(k) ? converted : nullable(converted);
      }
      return { ...base, type: "object", additionalProperties: false, required: Object.keys(properties), properties };
    }
    case "array":
      return { ...base, type: "array", items: s.items ? toStrict(s.items) : { type: "string" } };
    case "string":
    case "number":
    case "integer":
    case "boolean":
      return { ...base, type };
    default:
      return { ...base, type: "string" };
  }
}

/** Schema de resposta de uma chamada: uma entrada por pergunta (q1, q2, ...). */
export function buildResponseSchema(questions: { id: string; schema: JSONSchema; question: string }[]): JSONSchema {
  const properties: Record<string, JSONSchema> = {};
  for (const q of questions) {
    const valueSchema = toStrict(q.schema);
    properties[q.id] = {
      type: "object",
      description: q.question,
      additionalProperties: false,
      required: ["found", "value", "evidence"],
      properties: {
        found: { type: "boolean", description: "true se o conteúdo responde à pergunta; false caso contrário" },
        value: { ...nullable(valueSchema), description: `${valueSchema.description ?? q.question} (null se found=false)` },
        evidence: {
          type: "array",
          description: "Trechos copiados literalmente do conteúdo que sustentam a resposta",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["quote", "location"],
            properties: {
              quote: { type: "string", description: "Cópia exata de um trecho do conteúdo (curto, até ~300 caracteres)" },
              location: { type: "string", description: "Marcador de localização entre colchetes mais próximo, ex. 'página 3'" },
            },
          },
        },
      },
    };
  }
  return { type: "object", additionalProperties: false, required: Object.keys(properties), properties };
}
