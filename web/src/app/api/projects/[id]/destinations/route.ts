import { createDestination, listDestinationRows, toDestino, validarDestino } from "@/lib/destinos/repo";
import { fail, ok, route, type Params } from "@/lib/http";
import { getProject } from "@/lib/repo";

export const dynamic = "force-dynamic";

/** Destinos do projeto, com o estado do mapa da versão ativa e a contagem de envios. */
export const GET = route(async (_req, { params }: Params<"id">) => {
  const { id } = await params;
  if (!getProject(id)) return fail(404, "Projeto não encontrado");
  return ok(listDestinationRows(id).map(toDestino));
});

/** Cria um destino: { tipo, nome, enviar_quando?, pausado? }. Nada é enviado antes de uma pessoa conferir o mapa. */
export const POST = route(async (req, { params }: Params<"id">) => {
  const { id } = await params;
  if (!getProject(id)) return fail(404, "Projeto não encontrado");
  return ok(toDestino(createDestination(id, validarDestino(await req.json(), false))), { status: 201 });
});
