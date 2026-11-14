import { tableData } from "@/lib/dashboard";
import { fail, route, type Params } from "@/lib/http";
import { getProject, getVersion } from "@/lib/repo";

export const dynamic = "force-dynamic";

const cell = (v: unknown) => {
  const s = v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** CSV (separador ";" para abrir direto no Excel em pt-BR). */
export const GET = route(async (req, { params }: Params<"id">) => {
  const { id } = await params;
  const project = getProject(id);
  if (!project) return fail(404, "Projeto não encontrado");
  const versionId = new URL(req.url).searchParams.get("versionId") ?? project.active_version_id;
  if (!versionId) return fail(400, "Projeto sem questionário");
  const { columns, rows } = tableData(id, versionId);
  const header = ["conteudo", "tipo", ...columns.flatMap((c) => [c.key, `${c.key}__confianca`])];
  const lines = rows.map((r) =>
    [
      r.name,
      r.kind,
      ...columns.flatMap((c) => {
        const a = r.values[c.key];
        if (!a) return ["", ""];
        const value = a.status === "answered" ? a.value : a.status === "skipped" ? "(não se aplica)" : "(não encontrado)";
        return [value, a.reviewed ? "revisado" : (a.confidence ?? "")];
      }),
    ]
      .map(cell)
      .join(";"),
  );
  const v = getVersion(versionId);
  const csv = "﻿" + [header.join(";"), ...lines].join("\r\n");
  const filename = `${project.name.replace(/[^\w-]+/g, "_")}_v${v?.version ?? ""}.csv`;
  return new Response(csv, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${filename}"` },
  });
});
