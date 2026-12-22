import { tentarDeNovo } from "@/lib/destinos/envio";
import { getDestinationRow, listSends } from "@/lib/destinos/repo";
import { fail, ok, route, type Params } from "@/lib/http";

export const dynamic = "force-dynamic";

/** Registro do que foi enviado (ou ficou de fora, e por quê), do mais recente ao mais antigo. */
export const GET = route(async (_req, { params }: Params<"id">) => {
  const { id } = await params;
  if (!getDestinationRow(id)) return fail(404, "Destino não encontrado");
  return ok(listSends(id));
});

/** { action: "retry", envio } põe de novo na fila um envio que deu erro. */
export const POST = route(async (req, { params }: Params<"id">) => {
  const { id } = await params;
  if (!getDestinationRow(id)) return fail(404, "Destino não encontrado");
  const body = await req.json();
  if (body?.action !== "retry" || typeof body.envio !== "string") return fail(400, "Ação desconhecida");
  return tentarDeNovo(id, body.envio) ? ok({ queued: true }) : fail(409, "Este envio não está com erro");
});
