/** Cliente do serviço de ingestão (Python). Envia o job e consulta o resultado por polling. */
import fs from "node:fs/promises";
import path from "node:path";
import { INGEST_URL } from "./config";
import type { Segment, SourceKind } from "./types";

export interface IngestResult {
  kind: SourceKind;
  segments: Segment[];
  meta: Record<string, unknown>;
}

async function check(res: Response) {
  if (!res.ok) {
    let detail = await res.text();
    try {
      detail = JSON.parse(detail).detail ?? detail;
    } catch {}
    throw new Error(`Serviço de ingestão respondeu ${res.status}: ${detail}`);
  }
  return res.json();
}

async function waitFor(jobId: string, timeoutMs = 6 * 3600 * 1000): Promise<IngestResult> {
  const started = Date.now();
  let delay = 1000;
  while (Date.now() - started < timeoutMs) {
    await new Promise((r) => setTimeout(r, delay));
    delay = Math.min(delay * 1.5, 5000);
    const job = await check(await fetch(`${INGEST_URL}/jobs/${jobId}`));
    if (job.status === "done") return job.result as IngestResult;
    if (job.status === "error") throw new Error(job.error ?? "erro na ingestão");
  }
  throw new Error("Tempo esgotado aguardando a ingestão");
}

export async function ingestFile(filePath: string, kind: Exclude<SourceKind, "web">): Promise<IngestResult> {
  const form = new FormData();
  form.append("kind", kind);
  const buf = await fs.readFile(filePath);
  form.append("file", new Blob([buf]), path.basename(filePath));
  const { id } = await check(await fetch(`${INGEST_URL}/jobs/file`, { method: "POST", body: form }));
  return waitFor(id);
}

export async function ingestUrl(url: string): Promise<IngestResult> {
  const { id } = await check(
    await fetch(`${INGEST_URL}/jobs/url`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url }),
    }),
  );
  return waitFor(id);
}

export async function ingestHealth(): Promise<Record<string, unknown>> {
  try {
    const res = await fetch(`${INGEST_URL}/health`, { signal: AbortSignal.timeout(15000) });
    return await check(res);
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}
