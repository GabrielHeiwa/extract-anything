import { fail, ok, route, type Params } from "@/lib/http";
import { getRun, getVersion, loadQuestionnaire, reviewAnswer } from "@/lib/repo";
import { db } from "@/lib/db";
import { avaliarEnviosDaExecucao } from "@/lib/destinos/envio";

export const dynamic = "force-dynamic";

/** Revisão humana. Body: { values: { [questionKey]: valor | null } } — só as perguntas alteradas. */
export const PUT = route(async (req, { params }: Params<"id">) => {
  const { id } = await params;
  const run = getRun(id);
  if (!run) return fail(404, "Execução não encontrada");
  const qn = loadQuestionnaire(getVersion(run.version_id)!);
  const { values } = (await req.json()) as { values: Record<string, unknown> };
  const unknownKeys = Object.keys(values ?? {}).filter((k) => !qn.byKey.has(k));
  if (unknownKeys.length) return fail(400, `Perguntas desconhecidas: ${unknownKeys.join(", ")}`);
  const tx = db().transaction(() => {
    for (const [key, value] of Object.entries(values)) {
      reviewAnswer(id, key, qn.byKey.get(key)!.definitionHash, value === "" ? null : value);
    }
  });
  tx();
  // Destino "depois da revisão": a resposta sai quando nada mais espera revisão.
  avaliarEnviosDaExecucao(id);
  return ok({ updated: Object.keys(values).length });
});
