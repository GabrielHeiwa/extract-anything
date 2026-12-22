import { deleteDestination, getDestinationRow, toDestino, updateDestination, validarDestino } from "@/lib/destinos/repo";
import { fail, ok, route, type Params } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = route(async (_req, { params }: Params<"id">) => {
  const { id } = await params;
  const d = getDestinationRow(id);
  return d ? ok(toDestino(d)) : fail(404, "Destino não encontrado");
});

/** Edita, pausa ou retoma: { nome?, enviar_quando?, pausado? }. */
export const PATCH = route(async (req, { params }: Params<"id">) => {
  const { id } = await params;
  const d = getDestinationRow(id);
  if (!d) return fail(404, "Destino não encontrado");
  return ok(toDestino(updateDestination(id, validarDestino(await req.json(), true, d.type))!));
});

/** Remove o destino, os mapas e o registro de envios. O que já chegou ao destino continua lá. */
export const DELETE = route(async (_req, { params }: Params<"id">) => {
  const { id } = await params;
  if (!getDestinationRow(id)) return fail(404, "Destino não encontrado");
  deleteDestination(id);
  return ok({ deleted: true });
});
