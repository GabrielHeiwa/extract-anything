"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useMemo, useState } from "react";
import { api, useJson } from "@/components/hooks";
import { SchemaForm } from "@/components/schema-form";
import { Badge, Card, ConfidenceBadge, ErrorBox, StatusBadge, formatDate, formatValue } from "@/components/ui";
import { KIND_LABEL } from "@/lib/kinds";
import type { SourceKind } from "@/lib/types";

interface Answer {
  id: string;
  question_key: string;
  status: string;
  value: unknown;
  original_value: unknown;
  evidence: { quote: string; location: string; match?: string }[];
  confidence: string | null;
  confidence_reasons: string[];
  reused_from: string | null;
  reviewed: boolean;
}

interface RunInfo {
  id: string;
  version: number;
  version_id: string;
  mode: string;
  status: string;
  error: string | null;
  warnings: string[];
  stats: Record<string, number>;
  created_at: string;
  finished_at: string | null;
}

interface Detail {
  source: { id: string; name: string; origin: string; kind: SourceKind; status: string; error: string | null };
  normalization: { segments: { loc: string; text: string }[]; meta: Record<string, unknown> } | null;
  runs: RunInfo[];
  run: RunInfo | null;
  version: { id: string; version: number } | null;
  schema: Record<string, unknown> | null;
  questions: { key: string; title: string; question: string; conditional: boolean }[];
  answers: Answer[];
}

const MATCH: Record<string, ["green" | "yellow" | "red", string]> = {
  exact: ["green", "trecho confere"],
  fuzzy: ["yellow", "trecho aproximado"],
  none: ["red", "trecho não encontrado"],
};

export default function SourceDetailPage() {
  const { id, sourceId } = useParams<{ id: string; sourceId: string }>();
  const [runId, setRunId] = useState<string | null>(null);
  const url = `/api/sources/${sourceId}${runId ? `?runId=${runId}` : ""}`;
  const { data, error, reload } = useJson<Detail>(url, 4000);
  const [tab, setTab] = useState<"answers" | "review" | "content">("answers");
  const [message, setMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const byKey = useMemo(() => new Map((data?.answers ?? []).map((a) => [a.question_key, a])), [data]);
  const formData = useMemo(() => {
    const out: Record<string, unknown> = {};
    data?.answers.forEach((a) => {
      if (a.status === "answered") out[a.question_key] = a.value;
    });
    return out;
  }, [data]);

  async function rerun(mode: "incremental" | "full") {
    setActionError(null);
    try {
      const res = await api(`/api/sources/${sourceId}`, "POST", { action: "rerun", mode });
      setMessage(res.alreadyPending ? "Já existe uma execução na fila." : "Nova execução agendada.");
      setRunId(null);
      void reload();
    } catch (err) {
      setActionError((err as Error).message);
    }
  }

  async function saveReview(next: Record<string, unknown>) {
    if (!data?.run) return;
    const values: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(next)) {
      const old = byKey.get(k);
      const oldValue = old?.status === "answered" ? old.value : undefined;
      if (JSON.stringify(v) !== JSON.stringify(oldValue)) values[k] = v ?? null;
    }
    if (!Object.keys(values).length) {
      setMessage("Nenhuma alteração.");
      return;
    }
    try {
      await api(`/api/runs/${data.run.id}/answers`, "PUT", { values });
      setMessage(
        `${Object.keys(values).length} resposta(s) revisada(s). Se a revisão mudou uma resposta usada em condições, use "Reavaliar" para perguntar o que passou a se aplicar.`,
      );
      void reload();
    } catch (err) {
      setActionError((err as Error).message);
    }
  }

  if (error) return <ErrorBox message={error} />;
  if (!data) return <p className="muted">Carregando…</p>;
  const { source, run, normalization } = data;
  const meta = normalization?.meta ?? {};

  return (
    <div className="grid gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link href={`/projects/${id}`} className="muted text-xs">
            ← Conteúdos
          </Link>
          <h2 className="text-xl font-semibold">{source.name}</h2>
          <div className="muted mt-1 flex flex-wrap items-center gap-2 text-xs">
            <Badge>{KIND_LABEL[source.kind]}</Badge>
            <StatusBadge status={source.status} />
            {source.kind === "web" && (
              <a href={source.origin} target="_blank" rel="noreferrer" className="hover:underline">
                {source.origin}
              </a>
            )}
            {typeof meta.pages === "number" && meta.pages > 0 && <span>{meta.pages} página(s)</span>}
            {typeof meta.duration_seconds === "number" && <span>{Math.round(meta.duration_seconds / 60)} min</span>}
            {typeof meta.language === "string" && <span>idioma: {meta.language}</span>}
            {typeof meta.device === "string" && <span>whisper: {String(meta.model)} ({meta.device})</span>}
            {typeof meta.processing_seconds === "number" && <span>convertido em {meta.processing_seconds}s</span>}
          </div>
          {source.error && <p className="mt-1 text-sm text-red-600">{source.error}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {data.runs.length > 0 && (
            <select className="input w-auto" value={run?.id ?? ""} onChange={(e) => setRunId(e.target.value)}>
              {data.runs.map((r) => (
                <option key={r.id} value={r.id}>
                  v{r.version} · {r.mode === "full" ? "completa" : "incremental"} · {r.status} · {formatDate(r.created_at)}
                </option>
              ))}
            </select>
          )}
          <button className="btn" onClick={() => rerun("incremental")} disabled={source.status !== "ready"} title="Nova execução na versão ativa reaproveitando o que não mudou">
            Reavaliar
          </button>
          <button className="btn" onClick={() => rerun("full")} disabled={source.status !== "ready"}>
            Refazer tudo
          </button>
        </div>
      </div>

      <ErrorBox message={actionError} />
      {message && <p className="text-sm text-emerald-600">{message}</p>}

      {run && (
        <div className="muted flex flex-wrap gap-3 text-xs">
          <span>
            Execução v{run.version}: <StatusBadge status={run.status} />
          </span>
          {run.stats.asked !== undefined && (
            <>
              <span>{run.stats.asked} perguntada(s)</span>
              <span>{run.stats.reused} reaproveitada(s)</span>
              <span>{run.stats.skipped} não se aplica(m)</span>
              <span>{run.stats.consistency_checks} checagem(ns) de concordância</span>
              <span>
                {run.stats.calls} chamada(s) · {(run.stats.input_tokens ?? 0).toLocaleString("pt-BR")} tokens de entrada (
                {(run.stats.cached_tokens ?? 0).toLocaleString("pt-BR")} em cache)
              </span>
            </>
          )}
          {run.error && <span className="text-red-600">{run.error}</span>}
          {run.warnings.map((w) => (
            <span key={w} className="text-amber-600">
              {w}
            </span>
          ))}
        </div>
      )}

      <nav className="flex gap-1 border-b" style={{ borderColor: "var(--border)" }}>
        {(
          [
            ["answers", "Respostas e evidências"],
            ["review", "Revisar (formulário)"],
            ["content", "Conteúdo extraído"],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            onClick={() => setTab(k)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm ${tab === k ? "border-[var(--accent)] font-semibold" : "muted border-transparent"}`}
          >
            {label}
          </button>
        ))}
      </nav>

      {tab === "answers" && (
        <div className="grid gap-3">
          {!run && <p className="muted text-sm">Ainda não há execução para este conteúdo.</p>}
          {run &&
            data.questions.map((q) => {
              const a = byKey.get(q.key);
              return (
                <Card key={q.key}>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="font-semibold">{q.title}</div>
                      <div className="muted text-xs">
                        <code>{q.key}</code> · {q.question}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {q.conditional && <Badge tone="blue">condicional</Badge>}
                      {a?.reused_from && <Badge title="Resposta reaproveitada de uma execução anterior">reaproveitada</Badge>}
                      <StatusBadge status={a?.status ?? (run.status === "done" ? null : "queued")} />
                      {a && <ConfidenceBadge confidence={a.confidence} reasons={a.confidence_reasons} reviewed={a.reviewed} />}
                    </div>
                  </div>
                  {a?.status === "answered" && (
                    <div className="mt-2 whitespace-pre-wrap break-words text-sm font-medium">{formatValue(a.value)}</div>
                  )}
                  {a?.reviewed && a.original_value !== null && a.original_value !== undefined && (
                    <div className="muted mt-1 text-xs">Valor original do modelo: {formatValue(a.original_value)}</div>
                  )}
                  {a && a.confidence_reasons.length > 0 && (
                    <ul className="muted mt-2 list-disc pl-5 text-xs">
                      {a.confidence_reasons.map((r) => (
                        <li key={r}>{r}</li>
                      ))}
                    </ul>
                  )}
                  {a && a.evidence.length > 0 && (
                    <div className="mt-2 grid gap-1.5">
                      {a.evidence.map((e, i) => {
                        const [tone, label] = MATCH[e.match ?? "none"] ?? MATCH.none;
                        return (
                          <blockquote key={i} className="border-l-2 pl-3 text-sm" style={{ borderColor: "var(--border)" }}>
                            “{e.quote}”
                            <div className="mt-0.5 flex items-center gap-2 text-xs">
                              <span className="muted">{e.location}</span>
                              <Badge tone={tone}>{label}</Badge>
                            </div>
                          </blockquote>
                        );
                      })}
                    </div>
                  )}
                </Card>
              );
            })}
        </div>
      )}

      {tab === "review" && (
        <Card title={`Revisão — questionário v${data.version?.version ?? "?"}`}>
          {data.schema && run ? (
            <>
              <p className="muted mb-3 text-xs">
                Corrija as respostas abaixo. O valor original do modelo fica guardado e a resposta passa a contar como revisada
                (e é reaproveitada em reprocessamentos enquanto a pergunta não mudar).
              </p>
              <SchemaForm schema={data.schema} formData={formData} onSubmit={saveReview} submitLabel="Salvar revisão" />
            </>
          ) : (
            <p className="muted text-sm">Sem execução para revisar.</p>
          )}
        </Card>
      )}

      {tab === "content" && (
        <Card title="Texto extraído (o que o modelo lê)">
          {normalization ? (
            <div className="grid max-h-[70vh] gap-4 overflow-y-auto text-sm">
              {normalization.segments.map((s, i) => (
                <div key={i}>
                  <div className="muted mb-1 text-xs font-semibold">[{s.loc}]</div>
                  <div className="whitespace-pre-wrap">{s.text}</div>
                </div>
              ))}
            </div>
          ) : (
            <p className="muted text-sm">Ainda não convertido.</p>
          )}
        </Card>
      )}
    </div>
  );
}
