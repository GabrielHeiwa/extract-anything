import { fail, ok, route, type Params } from "@/lib/http";
import { estimateReprocess, reprocess } from "@/lib/pipeline";
import { getProject, getVersion, updateProject } from "@/lib/repo";
import type { RunMode } from "@/lib/types";

export const dynamic = "force-dynamic";

function parseMode(v: unknown): RunMode {
  return v === "full" ? "full" : "incremental";
}

/** Estimativa: ?versionId=&mode=&sourceIds=a,b */
export const GET = route(async (req, { params }: Params<"id">) => {
  const { id } = await params;
  const url = new URL(req.url);
  const project = getProject(id);
  if (!project) return fail(404, "Projeto não encontrado");
  const versionId = url.searchParams.get("versionId") ?? project.active_version_id;
  if (!versionId) return fail(400, "Projeto sem questionário");
  const ids = url.searchParams.get("sourceIds");
  return ok(estimateReprocess(id, versionId, parseMode(url.searchParams.get("mode")), ids ? ids.split(",") : undefined));
});

/** Body: { versionId?, mode?, sourceIds?, activate? } */
export const POST = route(async (req, { params }: Params<"id">) => {
  const { id } = await params;
  const project = getProject(id);
  if (!project) return fail(404, "Projeto não encontrado");
  const body = await req.json();
  const versionId: string | null = body.versionId ?? project.active_version_id;
  if (!versionId || getVersion(versionId)?.project_id !== id) return fail(400, "Versão inválida");
  if (body.activate) updateProject(id, { active_version_id: versionId });
  return ok(reprocess(id, versionId, parseMode(body.mode), Array.isArray(body.sourceIds) ? body.sourceIds : undefined));
});
