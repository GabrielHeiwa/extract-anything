import { csvDoBooster, jsonDoBooster } from "@/lib/destinos/booster";
import { TIPOS } from "@/lib/destinos/catalogo";
import { arquivosDoDestino, planilhaDoEscopo } from "@/lib/destinos/dataset";
import { getDestinationRow } from "@/lib/destinos/repo";
import { fail, ok, route, type Params } from "@/lib/http";

export const dynamic = "force-dynamic";

const nomeDoArquivo = (texto: string) =>
  texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\w-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 80);

/**
 * Arquivos de um destino do Booster Reports.
 *  - sem `escopo`: a lista dos arquivos, um por escopo (só contagens, e se algo impede a saída);
 *  - `?escopo=<escopo>&formato=csv|json`: o arquivo daquele escopo, no formato que o Booster lê. Só ele é montado.
 */
export const GET = route(async (req, { params }: Params<"id">) => {
  const { id } = await params;
  const d = getDestinationRow(id);
  if (!d) return fail(404, "Destino não encontrado");
  const modelo = TIPOS[d.type]?.booster;
  if (!modelo) return fail(400, "Este destino não gera arquivo: ele grava direto no banco");
  const url = new URL(req.url);
  const escopo = url.searchParams.get("escopo");
  if (escopo === null) return ok(arquivosDoDestino(d));

  const formato = url.searchParams.get("formato") ?? "csv";
  if (formato !== "csv" && formato !== "json") return fail(400, "formato: csv ou json");
  const r = planilhaDoEscopo(d, escopo);
  if ("erro" in r) return fail(r.status, r.erro);
  const arquivo = `booster-${modelo.modelo}-${nomeDoArquivo(escopo) || "escopo"}.${formato}`;
  return new Response(formato === "csv" ? csvDoBooster(r.planilha) : jsonDoBooster(r.planilha), {
    headers: {
      "content-type": formato === "csv" ? "text/csv; charset=utf-8" : "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="${arquivo}"`,
      "x-registros": String(r.planilha.linhas.length),
      "x-nomes-trocados": String(r.planilha.trocas),
    },
  });
});
