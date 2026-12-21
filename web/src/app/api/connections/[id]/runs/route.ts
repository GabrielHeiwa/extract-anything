import { getConnectionRow, listRuns, toColeta } from "@/lib/connections/repo";
import { fail, ok, route, type Params } from "@/lib/http";

export const dynamic = "force-dynamic";

const limite = (v: string | null) => Math.min(Math.max(Number.parseInt(v ?? "", 10) || 20, 1), 200);

/** Histórico de coletas (?limit=20), da mais nova para a mais antiga. Coleta em andamento: fim = null, ok = null. */
export const GET = route(async (req, { params }: Params<"id">) => {
  const { id } = await params;
  if (!getConnectionRow(id)) return fail(404, "Fonte conectada não encontrada");
  return ok(listRuns(id, limite(new URL(req.url).searchParams.get("limit"))).map(toColeta));
});
