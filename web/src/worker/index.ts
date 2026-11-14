/**
 * Worker: consome a fila do SQLite.
 *  - normalize: 1 por vez (GPU/Docling no serviço de ingestão)
 *  - extract: até EXTRACT_CONCURRENCY em paralelo (chamadas à OpenAI)
 */
import path from "node:path";
import type { Job, JobType } from "../lib/queue";

// Imports dinâmicos abaixo: o .env precisa ser carregado antes de lib/config ser avaliado.
try {
  process.loadEnvFile(path.join(process.cwd(), ".env"));
} catch {
  // sem .env: usa variáveis do ambiente
}

const { EXTRACT_CONCURRENCY } = await import("../lib/config");
const { claimNext, completeJob, failJob, requeueStale } = await import("../lib/queue");
const { extract, normalizeSource } = await import("../lib/pipeline");
const { updateSource } = await import("../lib/repo");

const IDLE_MS = 1000;
let stopping = false;

async function handle(job: Job) {
  if (job.type === "normalize") await normalizeSource(String(job.payload.sourceId));
  else if (job.type === "extract") await extract(String(job.payload.runId));
}

async function loop(type: JobType, name: string) {
  while (!stopping) {
    const job = claimNext(type);
    if (!job) {
      await new Promise((r) => setTimeout(r, IDLE_MS));
      continue;
    }
    const started = Date.now();
    try {
      await handle(job);
      completeJob(job.id);
      console.log(`[${name}] ${job.type} ${job.id.slice(0, 8)} ok em ${((Date.now() - started) / 1000).toFixed(1)}s`);
    } catch (err) {
      const msg = (err as Error).message;
      const retry = failJob(job, msg);
      console.error(`[${name}] ${job.type} ${job.id.slice(0, 8)} falhou${retry ? " (vai tentar de novo)" : ""}: ${msg}`);
      if (!retry && job.type === "normalize") {
        updateSource(String(job.payload.sourceId), { status: "error", error: msg });
      }
      if (retry) await new Promise((r) => setTimeout(r, 2000 * job.attempts));
    }
  }
}

const requeued = requeueStale();
console.log(`worker iniciado (extract x${EXTRACT_CONCURRENCY})${requeued ? `, ${requeued} job(s) retomados` : ""}`);
process.on("SIGINT", () => (stopping = true));
process.on("SIGTERM", () => (stopping = true));

await Promise.all([
  loop("normalize", "normalize"),
  ...Array.from({ length: EXTRACT_CONCURRENCY }, (_, i) => loop("extract", `extract-${i + 1}`)),
]);
