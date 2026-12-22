import { csvDoProjeto } from "@/lib/export";
import { fail, route, type Params } from "@/lib/http";
import { getProject, getVersion } from "@/lib/repo";

export const dynamic = "force-dynamic";

/**
 * CSV (separador ";" para abrir direto no Excel em pt-BR). O escopo é coluna obrigatória; itens que precisam
 * de escopo ficam fora, e o cabeçalho `x-fora-sem-escopo` diz quantos.
 */
export const GET = route(async (req, { params }: Params<"id">) => {
  const { id } = await params;
  const project = getProject(id);
  if (!project) return fail(404, "Projeto não encontrado");
  const versionId = new URL(req.url).searchParams.get("versionId") ?? project.active_version_id;
  if (!versionId) return fail(400, "Projeto sem questionário");
  const { csv, foraSemEscopo } = csvDoProjeto(id, versionId);
  const v = getVersion(versionId);
  const filename = `${project.name.replace(/[^\w-]+/g, "_")}_v${v?.version ?? ""}.csv`;
  return new Response(csv, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${filename}"`,
      "x-fora-sem-escopo": String(foraSemEscopo),
    },
  });
});
