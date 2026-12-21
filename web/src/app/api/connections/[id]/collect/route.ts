import { getConnectionRow, requestCollection, toConexao } from "@/lib/connections/repo";
import { fail, ok, route, type Params } from "@/lib/http";

export const dynamic = "force-dynamic";

/** Coletar agora: a coleta sai na próxima volta da agenda do worker (alguns segundos). */
export const POST = route(async (_req, { params }: Params<"id">) => {
  const { id } = await params;
  const r = requestCollection(id);
  if (r === "nao_encontrada") return fail(404, "Fonte conectada não encontrada");
  if (r === "coletando") return fail(409, "Esta fonte já está coletando");
  if (r === "pausada") return fail(409, "Fonte pausada: retome antes de coletar");
  return ok(toConexao(getConnectionRow(id)!), { status: 202 });
});
