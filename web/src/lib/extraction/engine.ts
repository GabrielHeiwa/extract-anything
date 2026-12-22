/**
 * Motor de extração: executa o questionário (uma versão) sobre um conteúdo normalizado.
 *
 * - Perguntas rodam em camadas, respeitando as dependências das condições (if/then/else).
 * - Antes de cada camada, avalia as condições com as respostas já obtidas; perguntas
 *   inativas ficam como "skipped" (aparecem no funil do dashboard).
 * - Modo incremental: reaproveita respostas anteriores do mesmo conteúdo cuja definição
 *   (hash) não mudou — inclusive revisões humanas. Só o que mudou vai para o LLM.
 * - Cada resposta recebe evidência verificada e um nível de confiança.
 */
import { MAX_CONTENT_CHARS, QUESTIONS_PER_CALL } from "../config";
import { now, parseJson } from "../db";
import { avaliarEnviosDaExecucao } from "../destinos/envio";
import { isActive, layers, type Question } from "../questionnaire";
import {
  findReusableAnswer,
  getNormalization,
  getRun,
  getSource,
  getVersion,
  insertAnswer,
  loadQuestionnaire,
  updateRun,
} from "../repo";
import type { Evidence, JSONSchema, Normalization } from "../types";
import { applyConsistency, assessAnswer, SourceIndex, type ConfidenceResult } from "./confidence";
import { askQuestions, consistencyTemperature, type AskQuestion, type RawAnswer } from "./llm";

export function buildContent(n: Normalization): { content: string; truncated: boolean } {
  const full = n.segments.map((s) => `[${s.loc}]\n${s.text.trim()}`).join("\n\n");
  if (full.length <= MAX_CONTENT_CHARS) return { content: full, truncated: false };
  return { content: full.slice(0, MAX_CONTENT_CHARS), truncated: true };
}

/** Remove nulls de campos opcionais (o modo strict obriga a mandar todos os campos). */
export function cleanValue(schema: JSONSchema, value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map((v) => cleanValue(schema.items ?? {}, v));
  if (typeof value === "object") {
    const props: Record<string, JSONSchema> = schema.properties ?? {};
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === null && !(schema.required ?? []).includes(k)) continue;
      out[k] = cleanValue(props[k] ?? {}, v);
    }
    return out;
  }
  return value;
}

interface Resolved {
  status: "answered" | "not_found" | "skipped";
  value?: unknown;
}

async function askInChunks(content: string, context: string, qs: Question[], temperature?: number) {
  const answers: Record<string, RawAnswer> = {};
  const usage = { input: 0, output: 0, cached: 0, calls: 0 };
  for (let i = 0; i < qs.length; i += QUESTIONS_PER_CALL) {
    const chunk = qs.slice(i, i + QUESTIONS_PER_CALL);
    const asks: AskQuestion[] = chunk.map((q, j) => ({ id: `q${j + 1}`, key: q.key, question: q.question, schema: q.schema }));
    const res = await askQuestions({ content, context, questions: asks, temperature });
    asks.forEach((a) => {
      const raw = res.answers[a.id];
      if (raw) answers[a.key] = raw;
    });
    usage.input += res.usage.input;
    usage.output += res.usage.output;
    usage.cached += res.usage.cached;
    usage.calls += 1;
  }
  return { answers, usage };
}

export async function runExtraction(runId: string): Promise<void> {
  const run = getRun(runId);
  if (!run) throw new Error(`Execução ${runId} não encontrada`);
  const source = getSource(run.source_id);
  const version = getVersion(run.version_id);
  if (!source || !version) throw new Error("Conteúdo ou versão removidos");
  const norm = getNormalization(source.sha256);
  if (!norm) throw new Error("Conteúdo ainda não foi normalizado");

  updateRun(runId, { status: "running", started_at: now(), error: null });
  const warnings: string[] = [];
  const stats = { asked: 0, reused: 0, skipped: 0, consistency_checks: 0, calls: 0, input_tokens: 0, output_tokens: 0, cached_tokens: 0 };

  try {
    const qn = loadQuestionnaire(version);
    const { content, truncated } = buildContent(norm);
    if (truncated) {
      warnings.push(`Conteúdo maior que ${MAX_CONTENT_CHARS} caracteres: apenas o início foi analisado.`);
    }
    const index = new SourceIndex(content);
    const resolved = new Map<string, Resolved>();
    const answeredValues = (): Record<string, unknown> => {
      const out: Record<string, unknown> = {};
      for (const [k, r] of resolved) if (r.status === "answered") out[k] = r.value;
      return out;
    };
    const base = { run_id: runId, source_id: source.id, version_id: version.id };

    for (const layer of layers(qn)) {
      const current = answeredValues();
      const toAsk: Question[] = [];

      for (const q of layer) {
        if (!isActive(q, current)) {
          resolved.set(q.key, { status: "skipped" });
          stats.skipped++;
          insertAnswer({
            ...base, question_key: q.key, definition_hash: q.definitionHash, status: "skipped", value: null,
            original_value: null, evidence: "[]", confidence: null, confidence_reasons: "[]", reused_from: null, reviewed: 0,
          });
          continue;
        }
        const prev = run.mode === "incremental" ? findReusableAnswer(source.id, q.definitionHash) : undefined;
        if (prev) {
          const value = parseJson<unknown>(prev.value, null);
          resolved.set(q.key, { status: prev.status as Resolved["status"], value });
          stats.reused++;
          insertAnswer({
            ...base, question_key: q.key, definition_hash: q.definitionHash, status: prev.status, value: prev.value,
            original_value: prev.original_value, evidence: prev.evidence, confidence: prev.confidence,
            confidence_reasons: prev.confidence_reasons, reused_from: prev.id, reviewed: prev.reviewed,
          });
          continue;
        }
        toAsk.push(q);
      }

      if (!toAsk.length) continue;
      const first = await askInChunks(content, qn.context, toAsk);
      stats.asked += toAsk.length;
      stats.calls += first.usage.calls;
      stats.input_tokens += first.usage.input;
      stats.output_tokens += first.usage.output;
      stats.cached_tokens += first.usage.cached;

      const assessed = new Map<string, { raw: RawAnswer; value: unknown; evidence: Evidence[]; conf: ConfidenceResult | null }>();
      for (const q of toAsk) {
        const raw = first.answers[q.key] ?? { found: false, value: null, evidence: [] };
        const found = raw.found && raw.value !== null && raw.value !== undefined;
        const value = found ? cleanValue(q.schema, raw.value) : null;
        const evidence: Evidence[] = (raw.evidence ?? []).map((e) => ({ ...e, match: index.match(e.quote) }));
        const conf = found ? assessAnswer({ schema: q.schema, value, evidence }) : null;
        assessed.set(q.key, { raw: { ...raw, found }, value, evidence, conf });
      }

      // Checagem de concordância: perguntas críticas ou com algum sinal ruim.
      const recheck = toAsk.filter((q) => {
        const a = assessed.get(q.key)!;
        return q.critical || a.conf?.suspicious;
      });
      if (recheck.length) {
        const second = await askInChunks(content, qn.context, recheck, consistencyTemperature);
        stats.consistency_checks += recheck.length;
        stats.calls += second.usage.calls;
        stats.input_tokens += second.usage.input;
        stats.output_tokens += second.usage.output;
        stats.cached_tokens += second.usage.cached;
        for (const q of recheck) {
          const a = assessed.get(q.key)!;
          const raw2 = second.answers[q.key];
          if (!raw2) continue;
          const found2 = raw2.found && raw2.value !== null && raw2.value !== undefined;
          const value2 = found2 ? cleanValue(q.schema, raw2.value) : null;
          if (a.conf) {
            a.conf = applyConsistency(a.conf, { found: true, value: a.value }, { found: found2, value: value2 });
          } else if (found2) {
            // A primeira não achou, a segunda achou: mantém "não encontrado" mas sinaliza.
            a.conf = {
              confidence: "low",
              reasons: [`não encontrado na primeira execução, mas a segunda respondeu ${JSON.stringify(value2)}`],
              suspicious: true,
            };
          }
        }
      }

      for (const q of toAsk) {
        const a = assessed.get(q.key)!;
        const status = a.raw.found ? "answered" : "not_found";
        resolved.set(q.key, { status, value: a.value });
        insertAnswer({
          ...base,
          question_key: q.key,
          definition_hash: q.definitionHash,
          status,
          value: a.raw.found ? JSON.stringify(a.value) : null,
          original_value: null,
          evidence: JSON.stringify(a.evidence),
          confidence: a.conf?.confidence ?? null,
          confidence_reasons: JSON.stringify(a.conf?.reasons ?? []),
          reused_from: null,
          reviewed: 0,
        });
      }
    }

    updateRun(runId, {
      status: "done",
      finished_at: now(),
      warnings: JSON.stringify(warnings),
      stats: JSON.stringify(stats),
    });
  } catch (err) {
    updateRun(runId, {
      status: "error",
      error: (err as Error).message,
      finished_at: now(),
      warnings: JSON.stringify(warnings),
      stats: JSON.stringify(stats),
    });
    throw err;
  }
  // Fora do try: um problema ao decidir o envio aos destinos não desfaz a execução.
  try {
    avaliarEnviosDaExecucao(runId);
  } catch (err) {
    console.error(`envio aos destinos da execução ${runId.slice(0, 8)}: ${(err as Error).message}`);
  }
}
