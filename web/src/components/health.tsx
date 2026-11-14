"use client";
import { useJson } from "./hooks";

interface Health {
  openai: { configured: boolean; model: string };
  ingest: { ok: boolean; cuda?: boolean; gpu?: string; error?: string; whisper?: Record<string, unknown> };
  queue: { type: string; status: string; n: number }[];
}

export function HealthIndicator() {
  const { data } = useJson<Health>("/api/health", 15000);
  if (!data) return null;
  const pending = data.queue.filter((q) => q.status === "queued" || q.status === "running").reduce((a, q) => a + q.n, 0);
  const dot = (okay: boolean) => (
    <span className={`inline-block h-2 w-2 rounded-full ${okay ? "bg-emerald-500" : "bg-red-500"}`} />
  );
  return (
    <div className="flex items-center gap-4 text-xs muted">
      <span className="flex items-center gap-1.5" title={data.openai.configured ? data.openai.model : "Configure OPENAI_API_KEY em web/.env"}>
        {dot(data.openai.configured)} OpenAI
      </span>
      <span
        className="flex items-center gap-1.5"
        title={data.ingest.ok ? (data.ingest.cuda ? `GPU: ${data.ingest.gpu}` : "sem GPU (CPU)") : data.ingest.error}
      >
        {dot(Boolean(data.ingest.ok))} Ingestão {data.ingest.ok ? (data.ingest.cuda ? "· GPU" : "· CPU") : ""}
      </span>
      <span>{pending ? `${pending} job(s) na fila` : "fila vazia"}</span>
    </div>
  );
}
