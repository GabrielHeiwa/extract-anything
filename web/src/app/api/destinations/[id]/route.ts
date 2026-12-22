import { avaliarEnviosDoDestino } from "@/lib/destinos/envio";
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
  const e = validarDestino(await req.json(), true, d.type);
  const atualizado = updateDestination(id, e)!;
  // Retomado ou mudou "quando enviar": o que estava esperando pode sair.
  if (e.pausado === false || e.enviar_quando) avaliarEnviosDoDestino(id);
  return ok(toDestino(atualizado));
});

/** Remove o destino, os mapas e o registro de envios. O que já chegou ao destino continua lá. */
export const DELETE = route(async (_req, { params }: Params<"id">) => {
  const { id } = await params;
  if (!getDestinationRow(id)) return fail(404, "Destino não encontrado");
  deleteDestination(id);
  return ok({ deleted: true });
});
