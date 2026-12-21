import fs from "node:fs";
import path from "node:path";
import { UPLOAD_DIR } from "@/lib/config";
import { fail, ok, route, type Params } from "@/lib/http";
import { deleteProject, getProject, getVersion, listSources, updateProject } from "@/lib/repo";

export const dynamic = "force-dynamic";

export const GET = route(async (_req, { params }: Params<"id">) => {
  const { id } = await params;
  const project = getProject(id);
  if (!project) return fail(404, "Projeto não encontrado");
  const active = project.active_version_id ? getVersion(project.active_version_id) : undefined;
  return ok({ ...project, active_version: active?.version ?? null });
});

export const PATCH = route(async (req, { params }: Params<"id">) => {
  const { id } = await params;
  const body = await req.json();
  if (body.active_version_id) {
    const v = getVersion(body.active_version_id);
    if (!v || v.project_id !== id) return fail(400, "Versão inválida");
  }
  const project = updateProject(id, body);
  return project ? ok(project) : fail(404, "Projeto não encontrado");
});

export const DELETE = route(async (_req, { params }: Params<"id">) => {
  const { id } = await params;
  for (const s of listSources(id, { includeSuperseded: true })) fs.rmSync(path.join(UPLOAD_DIR, s.id), { recursive: true, force: true });
  deleteProject(id);
  return ok({ deleted: true });
});
