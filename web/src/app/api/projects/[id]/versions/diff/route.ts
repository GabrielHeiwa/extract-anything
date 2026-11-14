import { fail, ok, route, type Params } from "@/lib/http";
import { diffQuestionnaires, parseQuestionnaire } from "@/lib/questionnaire";
import { getProject, getVersion, loadQuestionnaire } from "@/lib/repo";

/** Valida um schema e mostra o que mudaria em relação a uma versão (padrão: a ativa). */
export const POST = route(async (req, { params }: Params<"id">) => {
  const { id } = await params;
  const project = getProject(id);
  if (!project) return fail(404, "Projeto não encontrado");
  const body = await req.json();
  const next = parseQuestionnaire(body.schema);
  const baseId = body.baseVersionId ?? project.active_version_id;
  const base = baseId ? getVersion(baseId) : undefined;
  return ok({
    valid: true,
    questions: next.questions.map((q) => ({ key: q.key, title: q.title, conditional: !q.conditions.some((c) => c.length === 0), dependsOn: q.dependsOn })),
    diff: diffQuestionnaires(base ? loadQuestionnaire(base) : null, next),
  });
});
