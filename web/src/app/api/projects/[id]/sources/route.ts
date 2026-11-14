import fs from "node:fs/promises";
import path from "node:path";
import { UPLOAD_DIR } from "@/lib/config";
import { fail, ok, route, type Params } from "@/lib/http";
import { kindFromFilename } from "@/lib/kinds";
import { enqueue } from "@/lib/queue";
import { getProject, insertSource, listSources } from "@/lib/repo";
import { sha256 } from "@/lib/stable";
import { newId } from "@/lib/db";

export const dynamic = "force-dynamic";

export const GET = route(async (_req, { params }: Params<"id">) => {
  const { id } = await params;
  return ok(listSources(id));
});

const safeName = (name: string) => path.basename(name).replace(/[^\p{L}\p{N}._ -]+/gu, "_").slice(0, 180) || "arquivo";

/**
 * Adiciona conteúdos.
 *  - multipart/form-data com um ou mais campos "files"
 *  - JSON { urls: string[] } para sites
 */
export const POST = route(async (req, { params }: Params<"id">) => {
  const { id } = await params;
  if (!getProject(id)) return fail(404, "Projeto não encontrado");
  const created = [];
  const rejected: { name: string; reason: string }[] = [];

  if ((req.headers.get("content-type") ?? "").includes("multipart/form-data")) {
    const form = await req.formData();
    for (const entry of form.getAll("files")) {
      if (typeof entry === "string") continue;
      const file = entry as File;
      const kind = kindFromFilename(file.name, file.type);
      if (!kind) {
        rejected.push({ name: file.name, reason: "formato não suportado" });
        continue;
      }
      const sourceId = newId();
      const dir = path.join(UPLOAD_DIR, sourceId);
      await fs.mkdir(dir, { recursive: true });
      const buf = Buffer.from(await file.arrayBuffer());
      const filePath = path.join(dir, safeName(file.name));
      await fs.writeFile(filePath, buf);
      const source = insertSource({
        id: sourceId,
        projectId: id,
        kind,
        name: file.name,
        origin: file.name,
        filePath,
        mime: file.type || null,
        size: buf.length,
        sha256: sha256(buf),
      });
      enqueue("normalize", { sourceId: source.id });
      created.push(source);
    }
  } else {
    const body = await req.json();
    const urls: string[] = (body.urls ?? (body.url ? [body.url] : [])).map((u: string) => String(u).trim()).filter(Boolean);
    for (const url of urls) {
      try {
        const u = new URL(url);
        if (!["http:", "https:"].includes(u.protocol)) throw new Error();
      } catch {
        rejected.push({ name: url, reason: "URL inválida" });
        continue;
      }
      const source = insertSource({ projectId: id, kind: "web", name: url, origin: url });
      enqueue("normalize", { sourceId: source.id });
      created.push(source);
    }
  }

  if (!created.length && !rejected.length) return fail(400, "Nenhum arquivo ou URL enviado");
  return ok({ created, rejected }, { status: created.length ? 201 : 400 });
});
