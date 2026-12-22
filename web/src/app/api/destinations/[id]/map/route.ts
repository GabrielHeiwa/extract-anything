import { avaliarEnviosDoDestino } from "@/lib/destinos/envio";
import { getDestinationRow, mapaDaVersao, salvarMapa } from "@/lib/destinos/repo";
import { fail, ok, route, type Params } from "@/lib/http";
import { getProject } from "@/lib/repo";

export const dynamic = "force-dynamic";

/** Versão pedida (?versao=) ou a ativa do projeto. */
function versaoDe(req: Request, projectId: string) {
  return new URL(req.url).searchParams.get("versao") || getProject(projectId)?.active_version_id || null;
}

/** Mapa de/para de uma versão: o conferido (se houver), a sugestão e o que ficou sem par. */
export const GET = route(async (req, { params }: Params<"id">) => {
  const { id } = await params;
  const d = getDestinationRow(id);
  if (!d) return fail(404, "Destino não encontrado");
  const versao = versaoDe(req, d.project_id);
  const mapa = versao ? mapaDaVersao(d, versao) : null;
  return mapa ? ok(mapa) : fail(404, "Versão do questionário não encontrada");
});

/** Grava o mapa conferido: { itens: [{ destino, origens }], fixos }. 400 com a lista de problemas. */
export const PUT = route(async (req, { params }: Params<"id">) => {
  const { id } = await params;
  const d = getDestinationRow(id);
  if (!d) return fail(404, "Destino não encontrado");
  const versao = versaoDe(req, d.project_id);
  if (!versao) return fail(404, "Versão do questionário não encontrada");
  salvarMapa(d, versao, await req.json());
  // Mapa conferido: as respostas prontas desta versão (e as que esperavam o mapa) entram na fila.
  avaliarEnviosDoDestino(d.id);
  return ok(mapaDaVersao(d, versao));
});
