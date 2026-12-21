import {
  deleteConnection,
  getConnectionRow,
  toConexao,
  updateConnection,
  validarEntrada,
} from "@/lib/connections/repo";
import { fail, ok, route, type Params } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = route(async (_req, { params }: Params<"id">) => {
  const { id } = await params;
  const c = getConnectionRow(id);
  return c ? ok(toConexao(c)) : fail(404, "Fonte conectada não encontrada");
});

/** Edita e pausa/retoma: { nome?, config?, agenda_min?, pausada? }. Mudar o filtro (config) recomeça do início. */
export const PATCH = route(async (req, { params }: Params<"id">) => {
  const { id } = await params;
  const c = getConnectionRow(id);
  if (!c) return fail(404, "Fonte conectada não encontrada");
  const e = validarEntrada(await req.json(), true, c.type);
  return ok(toConexao(updateConnection(id, e)!));
});

/** Remove a fonte e o histórico de coletas. Os conteúdos já criados continuam no projeto. */
export const DELETE = route(async (_req, { params }: Params<"id">) => {
  const { id } = await params;
  if (!getConnectionRow(id)) return fail(404, "Fonte conectada não encontrada");
  deleteConnection(id);
  return ok({ deleted: true });
});
