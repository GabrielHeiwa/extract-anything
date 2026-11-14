import { fail, ok, route } from "@/lib/http";
import { createProject, listProjects } from "@/lib/repo";
import { TEMPLATES } from "@/lib/templates";

export const dynamic = "force-dynamic";

export const GET = route(() => ok(listProjects()));

export const POST = route(async (req) => {
  const body = await req.json();
  const name = String(body.name ?? "").trim();
  if (!name) return fail(400, "Informe o nome do projeto");
  const schema = body.schema ?? TEMPLATES[body.template ?? "blank"]?.schema ?? TEMPLATES.blank.schema;
  return ok(createProject(name, String(body.description ?? ""), schema), { status: 201 });
});
