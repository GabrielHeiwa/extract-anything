import { getConnectionRow, listItems, listRuns, toColeta } from "@/lib/connections/repo";
import { fail, ok, route, type Params } from "@/lib/http";

export const dynamic = "force-dynamic";

const limite = (v: string | null, padrao: number) => Math.min(Math.max(Number.parseInt(v ?? "", 10) || padrao, 1), 200);

/** Histórico de coletas (?limit=20) e as versões de itens mais recentes (?itens=50), com o conteúdo criado. */
export const GET = route(async (req, { params }: Params<"id">) => {
  const { id } = await params;
  if (!getConnectionRow(id)) return fail(404, "Fonte conectada não encontrada");
  const q = new URL(req.url).searchParams;
  return ok({
    coletas: listRuns(id, limite(q.get("limit"), 20)).map(toColeta),
    itens: listItems(id, limite(q.get("itens"), 50)),
  });
});
