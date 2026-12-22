import { listarPendentesDeEscopo } from "@/lib/connections/repo";
import { fail, ok, route, type Params } from "@/lib/http";
import { getProject } from "@/lib/repo";

export const dynamic = "force-dynamic";

/** Itens de fontes conectadas que ficaram sem escopo e esperam uma decisão (não saem na exportação). */
export const GET = route(async (_req, { params }: Params<"id">) => {
  const { id } = await params;
  if (!getProject(id)) return fail(404, "Projeto não encontrado");
  return ok(listarPendentesDeEscopo(id));
});
