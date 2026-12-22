/** Agregações do dashboard, geradas automaticamente a partir do tipo de cada pergunta. */
import { db, parseJson } from "./db";
import type { Question } from "./questionnaire";
import { getVersion, latestDoneRuns, listSources, loadQuestionnaire, scopeOf } from "./repo";
import { countReview } from "./review";
import type { AnswerRow, JSONSchema } from "./types";

export type WidgetKind = "category" | "boolean" | "number" | "date" | "multi" | "text" | "table";

export interface QuestionStats {
  key: string;
  title: string;
  question: string;
  widget: WidgetKind;
  conditional: boolean;
  total: number;
  applicable: number;
  answered: number;
  notFound: number;
  skipped: number;
  reviewed: number;
  confidence: { high: number; medium: number; low: number };
  counts?: { label: string; count: number }[];
  numeric?: { min: number; max: number; avg: number; sum: number; histogram: { label: string; count: number }[] };
  samples?: { sourceId: string; value: unknown }[];
}

export function widgetFor(schema: JSONSchema): WidgetKind {
  const type = Array.isArray(schema.type) ? schema.type.find((t: string) => t !== "null") : schema.type;
  if (Array.isArray(schema.enum)) return "category";
  if (type === "boolean") return "boolean";
  if (type === "number" || type === "integer") return "number";
  if (type === "string" && (schema.format === "date" || schema.format === "date-time")) return "date";
  if (type === "array" && (Array.isArray(schema.items?.enum) || schema.items?.type === "string")) return "multi";
  if (type === "string") return "text";
  return "table";
}

function countBy(values: string[], limit = 20) {
  const m = new Map<string, number>();
  values.forEach((v) => m.set(v, (m.get(v) ?? 0) + 1));
  return [...m.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, limit);
}

function histogram(nums: number[], bins = 8) {
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  if (min === max) return [{ label: fmt(min), count: nums.length }];
  const step = (max - min) / bins;
  const out = Array.from({ length: bins }, (_, i) => ({ label: `${fmt(min + i * step)}–${fmt(min + (i + 1) * step)}`, count: 0 }));
  nums.forEach((n) => out[Math.min(bins - 1, Math.floor((n - min) / step))].count++);
  return out;
}

const fmt = (n: number) => (Math.abs(n) >= 1000 ? n.toLocaleString("pt-BR", { maximumFractionDigits: 0 }) : String(+n.toFixed(2)));

function statsFor(q: Question, rows: AnswerRow[], total: number): QuestionStats {
  const widget = widgetFor(q.schema);
  const answered = rows.filter((r) => r.status === "answered");
  const values = answered.map((r) => parseJson<unknown>(r.value, null));
  const s: QuestionStats = {
    key: q.key,
    title: q.title,
    question: q.question,
    widget,
    conditional: !q.conditions.some((c) => c.length === 0),
    total,
    applicable: rows.filter((r) => r.status !== "skipped").length,
    answered: answered.length,
    notFound: rows.filter((r) => r.status === "not_found").length,
    skipped: rows.filter((r) => r.status === "skipped").length,
    reviewed: rows.filter((r) => r.reviewed).length,
    // Respostas revisadas por humano saem das faixas de confiança (contam em "reviewed").
    confidence: {
      high: answered.filter((r) => !r.reviewed && r.confidence === "high").length,
      medium: answered.filter((r) => !r.reviewed && r.confidence === "medium").length,
      low: answered.filter((r) => !r.reviewed && r.confidence === "low").length,
    },
  };

  if (widget === "category" || widget === "text") s.counts = countBy(values.map((v) => String(v)));
  if (widget === "boolean") s.counts = countBy(values.map((v) => (v ? "Sim" : "Não")));
  if (widget === "date") s.counts = countBy(values.map((v) => String(v).slice(0, 7))).sort((a, b) => a.label.localeCompare(b.label));
  if (widget === "multi") s.counts = countBy(values.flatMap((v) => (Array.isArray(v) ? v.map(String) : [])));
  if (widget === "number") {
    const nums = values.filter((v): v is number => typeof v === "number");
    if (nums.length) {
      const sum = nums.reduce((a, b) => a + b, 0);
      s.numeric = { min: Math.min(...nums), max: Math.max(...nums), avg: sum / nums.length, sum, histogram: histogram(nums) };
    }
  }
  if (widget === "table") s.samples = answered.slice(0, 50).map((r, i) => ({ sourceId: r.source_id, value: values[i] }));
  return s;
}

export function dashboardData(projectId: string, versionId: string) {
  const version = getVersion(versionId);
  if (!version || version.project_id !== projectId) throw new Error("Versão não encontrada");
  const qn = loadQuestionnaire(version);
  const runs = latestDoneRuns(versionId);
  const runIds = runs.map((r) => r.id);
  const answers: AnswerRow[] = runIds.length
    ? (db()
        .prepare(`SELECT * FROM answers WHERE run_id IN (${runIds.map(() => "?").join(",")})`)
        .all(...runIds) as AnswerRow[])
    : [];
  const sources = listSources(projectId);
  const byKey = new Map<string, AnswerRow[]>();
  answers.forEach((a) => byKey.set(a.question_key, [...(byKey.get(a.question_key) ?? []), a]));

  const sourceStatus = sources.reduce<Record<string, number>>((acc, s) => {
    acc[s.status] = (acc[s.status] ?? 0) + 1;
    return acc;
  }, {});
  const pending = db()
    .prepare("SELECT COUNT(*) AS n FROM runs WHERE version_id = ? AND status IN ('queued','running')")
    .get(versionId) as { n: number };

  const tokens = runs.reduce(
    (acc, r) => {
      const st = parseJson<Record<string, number>>(r.stats, {});
      acc.input += st.input_tokens ?? 0;
      acc.output += st.output_tokens ?? 0;
      return acc;
    },
    { input: 0, output: 0 },
  );

  return {
    version: { id: version.id, version: version.version },
    totals: {
      sources: sources.length,
      extracted: runs.length,
      pendingRuns: pending.n,
      sourceStatus,
      tokens,
      review: countReview(answers),
      // Conteúdos de fontes conectadas que esperam uma decisão de escopo (não saem na exportação).
      semEscopo: sources.filter((s) => s.scope_status === "needs_scope").length,
    },
    questions: qn.questions.map((q) => statsFor(q, byKey.get(q.key) ?? [], runs.length)),
  };
}

/** Linhas da tabela/CSV: um conteúdo por linha, uma pergunta por coluna. */
export function tableData(projectId: string, versionId: string) {
  const version = getVersion(versionId);
  if (!version || version.project_id !== projectId) throw new Error("Versão não encontrada");
  const qn = loadQuestionnaire(version);
  const runs = latestDoneRuns(versionId);
  const sources = new Map(listSources(projectId).map((s) => [s.id, s]));
  const rows = runs.filter((run) => sources.has(run.source_id)).map((run) => {
    const answers = db().prepare("SELECT * FROM answers WHERE run_id = ?").all(run.id) as AnswerRow[];
    const byKey = new Map(answers.map((a) => [a.question_key, a]));
    const src = sources.get(run.source_id);
    return {
      sourceId: run.source_id,
      runId: run.id,
      name: src?.name ?? run.source_id,
      kind: src?.kind ?? "",
      // Escopo do conteúdo (gravado antes do modelo). null + estado null = enviado à mão, fora das regras de escopo.
      escopo: src ? scopeOf(src) : null,
      escopoEstado: src?.scope_status ?? null,
      values: Object.fromEntries(
        qn.questions.map((q) => {
          const a = byKey.get(q.key);
          return [
            q.key,
            a
              ? { status: a.status, value: parseJson<unknown>(a.value, null), confidence: a.confidence, reviewed: Boolean(a.reviewed) }
              : null,
          ];
        }),
      ),
    };
  });
  return { columns: qn.questions.map((q) => ({ key: q.key, title: q.title })), rows };
}
