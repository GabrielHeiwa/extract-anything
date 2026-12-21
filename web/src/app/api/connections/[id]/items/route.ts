import { getConnectionRow, listItems } from "@/lib/connections/repo";
import { fail, ok, route, type Params } from "@/lib/http";

export const dynamic = "force-dynamic";

const limite = (v: string | null) => Math.min(Math.max(Number.parseInt(v ?? "", 10) || 50, 1), 200);

/**
 * Versões de itens coletados (?limit=50), das mais recentes para as mais antigas, com o conteúdo criado
 * (source_id) e a coleta que trouxe cada uma (coleta_id).
 */
export const GET = route(async (req, { params }: Params<"id">) => {
  const { id } = await params;
  if (!getConnectionRow(id)) return fail(404, "Fonte conectada não encontrada");
  return ok(listItems(id, limite(new URL(req.url).searchParams.get("limit"))));
});
