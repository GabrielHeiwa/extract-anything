/** Orquestração: normalizar conteúdo → criar execuções → reprocessar. */
import { runExtraction } from "./extraction/engine";
import { ingestFile, ingestUrl } from "./ingest";
import type { Questionnaire } from "./questionnaire";
import { enqueue } from "./queue";
import {
  createRun,
  getNormalization,
  getProject,
  getSource,
  getVersion,
  hasPendingRun,
  listSources,
  loadQuestionnaire,
  reusableHashes,
  saveNormalization,
  updateSource,
} from "./repo";
import { sha256, stableStringify } from "./stable";
import type { RunMode } from "./types";

export async function normalizeSource(sourceId: string) {
  const source = getSource(sourceId);
  if (!source) return;

  // Mesmo arquivo já normalizado antes (em qualquer projeto)? Reaproveita.
  if (!getNormalization(source.sha256)) {
    updateSource(sourceId, { status: "normalizing", error: null });
    if (source.kind === "web") {
      const result = await ingestUrl(source.origin);
      // Sites mudam: o hash é do conteúdo extraído, não da URL.
      const hash = sha256(stableStringify(result.segments));
      saveNormalization({ sha256: hash, kind: "web", segments: result.segments, meta: result.meta });
      const title = typeof result.meta.title === "string" && result.meta.title ? result.meta.title : undefined;
      updateSource(sourceId, { sha256: hash, name: title });
    } else {
      if (!source.file_path || !source.sha256) throw new Error("Arquivo do conteúdo não encontrado");
      const result = await ingestFile(source.file_path, source.kind);
      if (!result.segments.some((s) => s.text.trim())) {
        throw new Error("Nenhum texto foi extraído do conteúdo (áudio sem fala ou documento vazio?).");
      }
      saveNormalization({ sha256: source.sha256, kind: source.kind, segments: result.segments, meta: result.meta });
    }
  }

  updateSource(sourceId, { status: "ready", error: null });
  const project = getProject(source.project_id);
  if (project?.active_version_id) scheduleRun(sourceId, project.active_version_id, "incremental");
}

export function scheduleRun(sourceId: string, versionId: string, mode: RunMode) {
  if (hasPendingRun(sourceId, versionId)) return null;
  const run = createRun(sourceId, versionId, mode);
  enqueue("extract", { runId: run.id });
  return run;
}

export async function extract(runId: string) {
  await runExtraction(runId);
}

/** Estimativa do reprocessamento: quantas perguntas precisarão do LLM (ignora condições). */
export function estimateReprocess(projectId: string, versionId: string, mode: RunMode, sourceIds?: string[]) {
  const version = getVersion(versionId);
  if (!version || version.project_id !== projectId) throw new Error("Versão não encontrada");
  return estimateForQuestionnaire(projectId, loadQuestionnaire(version), mode, sourceIds);
}

/** Estimativa para um questionário qualquer, inclusive um rascunho ainda não salvo (reaproveitamento é por hash). */
export function estimateForQuestionnaire(projectId: string, qn: Questionnaire, mode: RunMode, sourceIds?: string[]) {
  const sources = listSources(projectId).filter(
    (s) => s.status === "ready" && (!sourceIds || sourceIds.includes(s.id)),
  );
  let toAsk = 0;
  let reused = 0;
  for (const s of sources) {
    if (mode === "full") {
      toAsk += qn.questions.length;
      continue;
    }
    const hashes = reusableHashes(s.id);
    for (const q of qn.questions) {
      if (hashes.has(q.definitionHash)) reused++;
      else toAsk++;
    }
  }
  return { sources: sources.length, questions: qn.questions.length, toAsk, reused };
}

export function reprocess(projectId: string, versionId: string, mode: RunMode, sourceIds?: string[]) {
  const version = getVersion(versionId);
  if (!version || version.project_id !== projectId) throw new Error("Versão não encontrada");
  const sources = listSources(projectId).filter(
    (s) => s.status === "ready" && (!sourceIds || sourceIds.includes(s.id)),
  );
  let scheduled = 0;
  for (const s of sources) if (scheduleRun(s.id, versionId, mode)) scheduled++;
  return { scheduled, skipped: sources.length - scheduled };
}
