import { getDestinationRow, listSends } from "@/lib/destinos/repo";
import { fail, ok, route, type Params } from "@/lib/http";

export const dynamic = "force-dynamic";

/** Registro do que foi enviado (ou ficou de fora, e por quê), do mais recente ao mais antigo. */
export const GET = route(async (_req, { params }: Params<"id">) => {
  const { id } = await params;
  if (!getDestinationRow(id)) return fail(404, "Destino não encontrado");
  return ok(listSends(id));
});
