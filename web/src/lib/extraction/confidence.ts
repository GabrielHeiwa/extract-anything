/**
 * Confiança calculada a partir de sinais verificáveis (não da "opinião" do modelo):
 *  1. A evidência citada existe de verdade na fonte? (exata / aproximada / não encontrada)
 *  2. O valor aparece na evidência? (para textos curtos e números)
 *  3. O valor respeita o schema original (min/max/format/pattern...)?
 *  4. Uma segunda execução independente concorda? (perguntas críticas ou suspeitas)
 */
import type { ValidateFunction } from "ajv";
import { createAjv } from "../questionnaire";
import { normalizeText, stableStringify } from "../stable";
import type { Confidence, Evidence, JSONSchema } from "../types";

const ajv = createAjv();
const validators = new Map<string, ValidateFunction>();

function validatorFor(schema: JSONSchema): ValidateFunction {
  const key = stableStringify(schema);
  let v = validators.get(key);
  if (!v) {
    v = ajv.compile(schema);
    validators.set(key, v);
  }
  return v;
}

export class SourceIndex {
  readonly normalized: string;
  private readonly shingles: Set<string>;

  constructor(text: string) {
    this.normalized = ` ${normalizeText(text)} `;
    this.shingles = new Set(SourceIndex.shingle(this.normalized.trim().split(" ")));
  }

  static shingle(words: string[], n = 3): string[] {
    const out: string[] = [];
    for (let i = 0; i + n <= words.length; i++) out.push(words.slice(i, i + n).join(" "));
    return out;
  }

  match(quote: string): "exact" | "fuzzy" | "none" {
    const nq = normalizeText(quote);
    if (nq.length < 3) return "none";
    if (this.normalized.includes(` ${nq} `) || this.normalized.includes(nq)) return "exact";
    const words = nq.split(" ");
    if (words.length < 4) return "none";
    const sh = SourceIndex.shingle(words);
    const hits = sh.filter((s) => this.shingles.has(s)).length;
    return hits / sh.length >= 0.7 ? "fuzzy" : "none";
  }
}

function parseNumbers(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(/-?\d[\d.,]*/g)) {
    const raw = m[0].replace(/[.,]$/, "");
    const candidates = [
      raw.replace(/\./g, "").replace(",", "."), // 1.234,56 (pt-BR)
      raw.replace(/,/g, ""), // 1,234.56 (en)
    ];
    for (const c of candidates) {
      const n = Number(c);
      if (Number.isFinite(n)) out.push(n);
    }
  }
  return out;
}

function valueAppearsInEvidence(schema: JSONSchema, value: unknown, evidence: Evidence[]): boolean | undefined {
  const joined = evidence.map((e) => e.quote).join(" ");
  if (typeof value === "number") {
    const nums = parseNumbers(joined);
    return nums.some((n) => Math.abs(n - value) <= 1e-6 * Math.max(1, Math.abs(value)));
  }
  if (typeof value === "string" && !schema.enum && !schema.format && value.length <= 80) {
    const nv = normalizeText(value);
    if (!nv) return undefined;
    return normalizeText(joined).includes(nv);
  }
  return undefined; // classificações, datas, listas e objetos: não se espera o valor literal
}

export function valuesEqual(a: unknown, b: unknown): boolean {
  const canon = (v: unknown): unknown => {
    if (typeof v === "string") return normalizeText(v);
    if (typeof v === "number") return Math.round(v * 1e6) / 1e6;
    if (Array.isArray(v)) return v.map(canon).map((x) => stableStringify(x)).sort();
    if (v && typeof v === "object") {
      return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, canon(x)]));
    }
    return v;
  };
  return stableStringify(canon(a)) === stableStringify(canon(b));
}

export interface ConfidenceResult {
  confidence: Confidence;
  reasons: string[];
  /** true quando vale rodar a checagem de concordância */
  suspicious: boolean;
}

export function assessAnswer(params: {
  schema: JSONSchema;
  value: unknown;
  evidence: Evidence[];
}): ConfidenceResult {
  const { schema, value, evidence } = params;
  const reasons: string[] = [];
  let level = 3;

  if (!evidence.length) {
    reasons.push("o modelo não citou nenhuma evidência");
    level = 1;
  } else {
    const best = evidence.some((e) => e.match === "exact")
      ? "exact"
      : evidence.some((e) => e.match === "fuzzy")
        ? "fuzzy"
        : "none";
    if (best === "none") {
      reasons.push("trecho citado não foi encontrado na fonte");
      level = 1;
    } else if (best === "fuzzy") {
      reasons.push("trecho citado bate apenas aproximadamente com a fonte");
      level = Math.min(level, 2);
    }
  }

  const inEvidence = valueAppearsInEvidence(schema, value, evidence);
  if (inEvidence === false) {
    reasons.push("o valor não aparece literalmente na evidência");
    level = Math.min(level, 2);
  }

  const validate = validatorFor(schema);
  if (!validate(value)) {
    const msg = ajv.errorsText(validate.errors, { dataVar: "valor" });
    reasons.push(`valor não respeita o schema: ${msg}`);
    level = 1;
  }

  const confidence: Confidence = level === 3 ? "high" : level === 2 ? "medium" : "low";
  return { confidence, reasons, suspicious: level < 3 };
}

/** Ajusta a confiança com o resultado da segunda execução. */
export function applyConsistency(
  base: ConfidenceResult,
  first: { found: boolean; value: unknown },
  second: { found: boolean; value: unknown },
): ConfidenceResult {
  const agree = first.found === second.found && (!first.found || valuesEqual(first.value, second.value));
  if (agree) {
    return { ...base, reasons: [...base.reasons, "confirmado por uma segunda execução"] };
  }
  const shown = second.found ? JSON.stringify(second.value) : "não encontrado";
  return {
    confidence: "low",
    reasons: [...base.reasons, `segunda execução divergiu (respondeu ${shown})`],
    suspicious: true,
  };
}
