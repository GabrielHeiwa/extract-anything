import fs from "node:fs";
import path from "node:path";
import { UPLOAD_DIR } from "@/lib/config";
import { validarEscopo } from "@/lib/connections/escopo";
import { parseJson } from "@/lib/db";
import { avaliarEnviosDoConteudo, recusaDeSigiloPublico } from "@/lib/destinos/envio";
import { fail, ok, route, type Params } from "@/lib/http";
import { scheduleRun } from "@/lib/pipeline";
import { enqueue } from "@/lib/queue";
import {
  answersForRun,
  decideScope,
  deleteSource,
  getNormalization,
  getProject,
  getSource,
  getVersion,
  listRunsForSource,
  loadQuestionnaire,
  updateSource,
} from "@/lib/repo";

export const dynamic = "force-dynamic";

/** Conteúdo + texto normalizado + execuções + respostas da execução escolhida (?runId=) ou da mais recente. */
export const GET = route(async (req, { params }: Params<"id">) => {
  const { id } = await params;
  const source = getSource(id);
  if (!source) return fail(404, "Conteúdo não encontrado");
  const norm = getNormalization(source.sha256);
  const runs = listRunsForSource(id);
  const runId = new URL(req.url).searchParams.get("runId");
  const project = getProject(source.project_id);
  const run =
    runs.find((r) => r.id === runId) ??
    runs.find((r) => r.version_id === project?.active_version_id && r.status === "done") ??
    runs.find((r) => r.status === "done") ??
    runs[0];
  const version = run ? getVersion(run.version_id) : undefined;
  let questions: { key: string; title: string; question: string; conditional: boolean }[] = [];
  if (version) {
    try {
      questions = loadQuestionnaire(version).questions.map((q) => ({
        key: q.key,
        title: q.title,
        question: q.question,
        conditional: !q.conditions.some((c) => c.length === 0),
      }));
    } catch {}
  }
  return ok({
    questions,
    version: version ? { id: version.id, version: version.version } : null,
    source,
    normalization: norm ? { segments: norm.segments, meta: norm.meta } : null,
    runs: runs.map((r) => ({ ...r, warnings: parseJson(r.warnings, []), stats: parseJson(r.stats, {}) })),
    run: run ? { ...run, warnings: parseJson(run.warnings, []), stats: parseJson(run.stats, {}) } : null,
    schema: version ? JSON.parse(version.schema) : null,
    answers: run
      ? answersForRun(run.id).map((a) => ({
          ...a,
          value: parseJson(a.value, null),
          original_value: parseJson(a.original_value, null),
          evidence: parseJson(a.evidence, []),
          confidence_reasons: parseJson(a.confidence_reasons, []),
          reviewed: Boolean(a.reviewed),
        }))
      : [],
  });
});

/**
 * Ações: { action: "retry" } refaz a normalização; { action: "rerun", mode? } nova execução na versão ativa;
 * { action: "scope", escopo: { chave: valor } } decide o escopo de um item que ficou em "precisa de escopo".
 */
export const POST = route(async (req, { params }: Params<"id">) => {
  const { id } = await params;
  const source = getSource(id);
  if (!source) return fail(404, "Conteúdo não encontrado");
  const body = await req.json();
  if (body.action === "retry") {
    updateSource(id, { status: "queued", error: null });
    enqueue("normalize", { sourceId: id });
    return ok({ queued: true });
  }
  if (body.action === "rerun") {
    const project = getProject(source.project_id);
    const versionId = body.versionId ?? project?.active_version_id;
    if (!versionId) return fail(400, "Projeto sem questionário");
    if (source.status !== "ready") return fail(400, "Conteúdo ainda não está pronto");
    const run = scheduleRun(id, versionId, body.mode === "full" ? "full" : "incremental");
    return ok({ run, alreadyPending: !run });
  }
  if (body.action === "scope") {
    const { escopo, problemas } = validarEscopo(body.escopo, "escopo");
    if (!problemas.length && !Object.keys(escopo).length) problemas.push("escopo: pelo menos um par chave=valor");
    if (problemas.length) return fail(400, "Escopo inválido", problemas);
    const recusa = recusaDeSigiloPublico(source, escopo);
    if (recusa) return fail(400, "Escopo inválido", [`escopo.sigilo: ${recusa}`]);
    if (!decideScope(id, escopo, "decidido por uma pessoa na tela")) return fail(409, "Este conteúdo não está esperando escopo");
    // Com escopo, as respostas que esperavam por ele podem ir aos destinos.
    avaliarEnviosDoConteudo(id);
    return ok({ source: getSource(id) });
  }
  return fail(400, "Ação desconhecida");
});

export const DELETE = route(async (_req, { params }: Params<"id">) => {
  const { id } = await params;
  fs.rmSync(path.join(UPLOAD_DIR, id), { recursive: true, force: true });
  deleteSource(id);
  return ok({ deleted: true });
});
