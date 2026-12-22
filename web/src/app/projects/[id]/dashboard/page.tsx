"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { EscopoDoConteudo } from "@/components/escopo-do-conteudo";
import { useJson } from "@/components/hooks";
import { Badge, Card, ConfidenceBadge, ErrorBox, formatValue, statusLabel } from "@/components/ui";
import type { Escopo } from "@/lib/connections/escopo";
import type { QuestionStats } from "@/lib/dashboard";
import { byAttention, filterRows, needsReview, type RowFilter } from "@/lib/review";

interface Dashboard {
  version: { id: string; version: number };
  totals: {
    sources: number;
    extracted: number;
    pendingRuns: number;
    sourceStatus: Record<string, number>;
    tokens: { input: number; output: number };
    review: { low: number; medium: number; total: number };
    semEscopo: number;
  };
  questions: QuestionStats[];
  table: {
    columns: { key: string; title: string }[];
    rows: {
      sourceId: string;
      name: string;
      kind: string;
      escopo: Escopo | null;
      escopoEstado: string | null;
      values: Record<string, { status: string; value: unknown; confidence: string | null; reviewed: boolean } | null>;
    }[];
  };
}

const ACCENT = "#6366f1"; // atributos SVG não aceitam var() de forma confiável
const BOOL_COLORS: Record<string, string> = { Sim: "#10b981", Não: "#f43f5e" };

function Stat({ label, value, hint, onClick }: { label: string; value: React.ReactNode; hint?: string; onClick?: () => void }) {
  const body = (
    <>
      <div className="muted text-xs uppercase tracking-wide">{label}</div>
      <div className="mt-1 text-2xl font-bold tabular-nums">{value}</div>
      {hint && <div className="muted mt-0.5 text-xs">{hint}</div>}
    </>
  );
  if (!onClick) return <div className="panel p-4">{body}</div>;
  return (
    <button
      type="button"
      onClick={onClick}
      className="panel p-4 text-left transition-colors hover:border-[var(--accent)]"
    >
      {body}
      <div className="mt-1 text-xs font-medium" style={{ color: "var(--accent)" }}>
        Ver na tabela
      </div>
    </button>
  );
}

const FILTERS: { value: RowFilter; label: string }[] = [
  { value: "all", label: "Todos" },
  { value: "review", label: "Precisam de revisão" },
  { value: "reviewed", label: "Revisados" },
];

function RowFilterTabs({ value, counts, onChange }: { value: RowFilter; counts: Record<RowFilter, number>; onChange: (f: RowFilter) => void }) {
  return (
    <div role="group" aria-label="Filtrar conteúdos" className="flex flex-wrap gap-1">
      {FILTERS.map((f) => (
        <button
          key={f.value}
          type="button"
          aria-pressed={value === f.value}
          onClick={() => onChange(f.value)}
          className="btn text-xs"
        >
          {f.label} <span className="muted tabular-nums">{counts[f.value]}</span>
        </button>
      ))}
    </div>
  );
}

function CountsChart({ data, horizontal }: { data: { label: string; count: number }[]; horizontal?: boolean }) {
  if (!data.length) return <p className="muted text-sm">Sem respostas ainda.</p>;
  if (horizontal) {
    return (
      <ResponsiveContainer width="100%" height={Math.max(120, data.length * 32)}>
        <BarChart data={data} layout="vertical" margin={{ left: 8, right: 16 }}>
          <CartesianGrid horizontal={false} strokeOpacity={0.15} />
          <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11 }} />
          <YAxis type="category" dataKey="label" width={120} tick={{ fontSize: 12 }} />
          <Tooltip cursor={{ fillOpacity: 0.08 }} />
          <Bar dataKey="count" name="conteúdos" radius={[0, 4, 4, 0]}>
            {data.map((d) => (
              <Cell key={d.label} fill={BOOL_COLORS[d.label] ?? ACCENT} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    );
  }
  return (
    <ResponsiveContainer width="100%" height={200}>
      <BarChart data={data} margin={{ left: -16, right: 8 }}>
        <CartesianGrid vertical={false} strokeOpacity={0.15} />
        <XAxis dataKey="label" tick={{ fontSize: 11 }} />
        <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
        <Tooltip cursor={{ fillOpacity: 0.08 }} />
        <Bar dataKey="count" name="conteúdos" fill={ACCENT} radius={[4, 4, 0, 0]} />
      </BarChart>
    </ResponsiveContainer>
  );
}

function ConfidenceBar({ c }: { c: QuestionStats["confidence"] }) {
  const total = c.high + c.medium + c.low;
  if (!total) return null;
  const seg = (n: number, color: string, label: string) =>
    n ? <div title={`${n} ${label}`} style={{ width: `${(n / total) * 100}%`, background: color }} /> : null;
  return (
    <div className="flex h-1.5 w-full overflow-hidden rounded-full" style={{ background: "var(--border)" }}>
      {seg(c.high, "#10b981", "alta")}
      {seg(c.medium, "#f59e0b", "média")}
      {seg(c.low, "#f43f5e", "baixa")}
    </div>
  );
}

function QuestionCard({ q, projectId }: { q: QuestionStats; projectId: string }) {
  const fmt = (n: number) => n.toLocaleString("pt-BR", { maximumFractionDigits: 2 });
  return (
    <Card>
      <div className="mb-2 flex items-start justify-between gap-2">
        <div>
          <div className="font-semibold">{q.title}</div>
          <div className="muted text-xs">{q.question}</div>
        </div>
        {q.conditional && (
          <Badge tone="blue" title="Pergunta condicional: só é feita quando a condição é satisfeita">
            aplica-se a {q.applicable} de {q.total}
          </Badge>
        )}
      </div>
      <div className="muted mb-2 flex flex-wrap gap-3 text-xs">
        <span>{q.answered} respondida(s)</span>
        {q.notFound > 0 && <span>{q.notFound} não encontrada(s)</span>}
        {q.reviewed > 0 && <span>{q.reviewed} revisada(s)</span>}
      </div>
      {(q.confidence.low > 0 || q.confidence.medium > 0) && (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {q.confidence.low > 0 && <Badge tone="red">{q.confidence.low} com confiança baixa</Badge>}
          {q.confidence.medium > 0 && <Badge tone="yellow">{q.confidence.medium} com confiança média</Badge>}
        </div>
      )}
      <div className="mb-3">
        <ConfidenceBar c={q.confidence} />
      </div>

      {(q.widget === "category" || q.widget === "boolean" || q.widget === "multi") && (
        <CountsChart data={q.counts ?? []} horizontal />
      )}
      {q.widget === "date" && <CountsChart data={q.counts ?? []} />}
      {q.widget === "number" &&
        (q.numeric ? (
          <>
            <div className="mb-2 grid grid-cols-4 gap-2 text-center text-xs">
              {(
                [
                  ["mín", q.numeric.min],
                  ["média", q.numeric.avg],
                  ["máx", q.numeric.max],
                  ["soma", q.numeric.sum],
                ] as const
              ).map(([l, v]) => (
                <div key={l}>
                  <div className="muted">{l}</div>
                  <div className="text-sm font-semibold">{fmt(v)}</div>
                </div>
              ))}
            </div>
            <CountsChart data={q.numeric.histogram} />
          </>
        ) : (
          <p className="muted text-sm">Sem respostas ainda.</p>
        ))}
      {q.widget === "text" && (
        <ul className="grid max-h-56 gap-1 overflow-y-auto text-sm">
          {(q.counts ?? []).map((c) => (
            <li key={c.label} className="flex justify-between gap-2">
              <span className="truncate" title={c.label}>
                {c.label}
              </span>
              <span className="muted">{c.count}</span>
            </li>
          ))}
          {!q.counts?.length && <li className="muted">Sem respostas ainda.</li>}
        </ul>
      )}
      {q.widget === "table" && (
        <ul className="grid max-h-56 gap-1 overflow-y-auto text-xs">
          {(q.samples ?? []).map((s, i) => (
            <li key={i} className="truncate">
              <Link href={`/projects/${projectId}/sources/${s.sourceId}`} className="hover:underline">
                {formatValue(s.value)}
              </Link>
            </li>
          ))}
          {!q.samples?.length && <li className="muted">Sem respostas ainda.</li>}
        </ul>
      )}
    </Card>
  );
}

export default function DashboardPage() {
  const { id } = useParams<{ id: string }>();
  const { data: versions } = useJson<{ id: string; version: number }[]>(`/api/projects/${id}/versions`);
  const { data: project } = useJson<{ active_version_id: string | null }>(`/api/projects/${id}`);
  const [versionId, setVersionId] = useState<string | null>(null);
  useEffect(() => {
    if (!versionId && project?.active_version_id) setVersionId(project.active_version_id);
  }, [project, versionId]);
  const { data, error } = useJson<Dashboard>(versionId ? `/api/projects/${id}/dashboard?versionId=${versionId}` : null, 5000);
  const [filter, setFilter] = useState<RowFilter>("all");
  const tableRef = useRef<HTMLElement>(null);

  if (error) return <ErrorBox message={error} />;
  if (!data) return <p className="muted">Carregando…</p>;
  const t = data.totals;
  const rows = filterRows(data.table.rows, filter);
  const filterCounts: Record<RowFilter, number> = {
    all: data.table.rows.length,
    review: filterRows(data.table.rows, "review").length,
    reviewed: filterRows(data.table.rows, "reviewed").length,
  };
  const questions = byAttention(data.questions);

  function showReview() {
    setFilter("review");
    tableRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="flex items-center gap-2 text-sm">
          Versão do questionário
          <select className="input w-auto" value={versionId ?? ""} onChange={(e) => setVersionId(e.target.value)}>
            {versions?.map((v) => (
              <option key={v.id} value={v.id}>
                v{v.version}
                {v.id === project?.active_version_id ? " (ativa)" : ""}
              </option>
            ))}
          </select>
        </label>
        <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
          {t.semEscopo > 0 && (
            <p className="text-xs text-warn" id="aviso-sem-escopo">
              {t.semEscopo === 1 ? "1 conteúdo sem escopo fica fora" : `${t.semEscopo} conteúdos sem escopo ficam fora`} da exportação.{" "}
              <Link href={`/projects/${id}/connections#precisam-de-escopo`} className="underline underline-offset-2">
                Decidir o escopo
              </Link>
            </p>
          )}
          <a
            className="btn"
            href={`/api/projects/${id}/export?versionId=${versionId}`}
            aria-describedby={t.semEscopo > 0 ? "aviso-sem-escopo" : undefined}
          >
            Exportar CSV
          </a>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <Stat label="Conteúdos" value={t.sources} hint={Object.entries(t.sourceStatus).map(([k, n]) => `${n} ${statusLabel(k)}`).join(" · ")} />
        <Stat label="Extraídos nesta versão" value={t.extracted} hint={t.sources ? `${Math.round((t.extracted / t.sources) * 100)}% do total` : undefined} />
        <Stat label="Na fila" value={t.pendingRuns} />
        <Stat
          label="Para revisar"
          value={t.review.total}
          hint={t.review.total ? `${t.review.low} baixa · ${t.review.medium} média` : "nenhuma resposta pendente"}
          onClick={t.review.total ? showReview : undefined}
        />
        <Stat label="Tokens" value={(t.tokens.input + t.tokens.output).toLocaleString("pt-BR")} hint={`${t.tokens.input.toLocaleString("pt-BR")} entrada`} />
      </div>

      {t.extracted === 0 ? (
        <Card>
          <p className="muted text-sm">
            Nenhum conteúdo foi extraído com a v{data.version.version} ainda. Envie conteúdos na aba Conteúdos ou reprocesse com esta versão.
          </p>
        </Card>
      ) : (
        <div className="grid gap-2">
          {t.review.total > 0 && <p className="muted text-xs">Perguntas com mais respostas a revisar aparecem primeiro.</p>}
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {questions.map((q) => (
              <QuestionCard key={q.key} q={q} projectId={id} />
            ))}
          </div>
        </div>
      )}

      <section ref={tableRef} className="scroll-mt-4">
        <Card
          title="Dados por conteúdo"
          actions={data.table.rows.length > 0 && <RowFilterTabs value={filter} counts={filterCounts} onChange={setFilter} />}
        >
          <div className="overflow-x-auto">
            <table className="grid-table">
              <thead>
                <tr>
                  <th>Conteúdo</th>
                  {data.table.columns.map((c) => (
                    <th key={c.key}>{c.title}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={data.table.columns.length + 1} className="muted">
                      {filter === "review"
                        ? "Nenhum conteúdo precisa de revisão nesta versão."
                        : filter === "reviewed"
                          ? "Nenhuma resposta foi revisada ainda."
                          : "Nenhum conteúdo extraído com esta versão ainda."}
                    </td>
                  </tr>
                )}
                {rows.map((r) => (
                  <tr key={r.sourceId}>
                    <td className="max-w-xs">
                      <Link href={`/projects/${id}/sources/${r.sourceId}`} className="font-medium hover:underline">
                        {r.name}
                      </Link>
                      <EscopoDoConteudo escopo={r.escopo} estado={r.escopoEstado} />
                    </td>
                    {data.table.columns.map((c) => {
                      const a = r.values[c.key];
                      return (
                        <td key={c.key} className="max-w-xs">
                          {!a ? (
                            <span className="muted">—</span>
                          ) : a.status === "answered" ? (
                            <div className="flex flex-col items-start gap-1">
                              <span className="line-clamp-3 break-words">{formatValue(a.value)}</span>
                              {(needsReview(a) || a.reviewed) && (
                                <ConfidenceBadge confidence={a.confidence} reviewed={a.reviewed} />
                              )}
                            </div>
                          ) : (
                            <span className="muted text-xs">{a.status === "skipped" ? "não se aplica" : "não encontrado"}</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      </section>
    </div>
  );
}
