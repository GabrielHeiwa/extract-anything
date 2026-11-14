import { dashboardData, tableData } from "@/lib/dashboard";
import { fail, ok, route, type Params } from "@/lib/http";
import { getProject } from "@/lib/repo";

export const dynamic = "force-dynamic";

export const GET = route(async (req, { params }: Params<"id">) => {
  const { id } = await params;
  const project = getProject(id);
  if (!project) return fail(404, "Projeto não encontrado");
  const versionId = new URL(req.url).searchParams.get("versionId") ?? project.active_version_id;
  if (!versionId) return fail(400, "Projeto sem questionário");
  return ok({ ...dashboardData(id, versionId), table: tableData(id, versionId) });
});
