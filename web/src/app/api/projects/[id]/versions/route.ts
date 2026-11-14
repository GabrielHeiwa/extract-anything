import { fail, ok, route, type Params } from "@/lib/http";
import { diffQuestionnaires, parseQuestionnaire } from "@/lib/questionnaire";
import { createVersion, getProject, getVersion, listVersions, loadQuestionnaire } from "@/lib/repo";

export const dynamic = "force-dynamic";

export const GET = route(async (_req, { params }: Params<"id">) => {
  const { id } = await params;
  return ok(
    listVersions(id).map((v) => {
      let questions = 0;
      try {
        questions = loadQuestionnaire(v).questions.length;
      } catch {}
      return { ...v, schema: JSON.parse(v.schema), questions };
    }),
  );
});

/** Cria nova versão (imutável). Body: { schema, notes?, activate? } */
export const POST = route(async (req, { params }: Params<"id">) => {
  const { id } = await params;
  const project = getProject(id);
  if (!project) return fail(404, "Projeto não encontrado");
  const body = await req.json();
  const next = parseQuestionnaire(body.schema);
  const prevVersion = project.active_version_id ? getVersion(project.active_version_id) : undefined;
  const diff = diffQuestionnaires(prevVersion ? loadQuestionnaire(prevVersion) : null, next);
  if (prevVersion && diff.every((d) => d.kind === "unchanged") && JSON.stringify(JSON.parse(prevVersion.schema)) === JSON.stringify(body.schema)) {
    return fail(400, "Nenhuma alteração em relação à versão ativa");
  }
  const version = createVersion(id, body.schema, String(body.notes ?? ""), body.activate !== false);
  return ok({ version: { ...version, schema: body.schema }, diff }, { status: 201 });
});
