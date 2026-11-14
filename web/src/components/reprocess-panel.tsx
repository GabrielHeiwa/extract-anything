"use client";
import { useEffect, useState } from "react";
import { api, useJson } from "./hooks";
import { ErrorBox } from "./ui";

interface Version {
  id: string;
  version: number;
  notes: string;
  questions: number;
}

/** Reprocessar conteúdos com qualquer versão do questionário (inclusive anteriores). */
export function ReprocessPanel({
  projectId,
  activeVersionId,
  sourceIds,
  initialVersionId,
  onDone,
}: {
  projectId: string;
  activeVersionId: string | null;
  sourceIds?: string[];
  /** Versão pré-selecionada (ex.: a que acabou de ser salva); padrão: a ativa. */
  initialVersionId?: string;
  onDone?: () => void;
}) {
  const { data: versions } = useJson<Version[]>(`/api/projects/${projectId}/versions`);
  const [versionId, setVersionId] = useState<string>(initialVersionId ?? "");
  const [mode, setMode] = useState<"incremental" | "full">("incremental");
  const [activate, setActivate] = useState(true);
  const [estimate, setEstimate] = useState<{ sources: number; questions: number; toAsk: number; reused: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!versionId && (activeVersionId || versions?.[0])) setVersionId(activeVersionId ?? versions![0].id);
  }, [activeVersionId, versions, versionId]);

  const idsParam = sourceIds?.length ? `&sourceIds=${sourceIds.join(",")}` : "";
  useEffect(() => {
    if (!versionId) return;
    setEstimate(null);
    fetch(`/api/projects/${projectId}/reprocess?versionId=${versionId}&mode=${mode}${idsParam}`)
      .then((r) => r.json())
      .then((d) => (d.error ? setError(d.error) : setEstimate(d)))
      .catch(() => {});
  }, [projectId, versionId, mode, idsParam]);

  async function run() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await api(`/api/projects/${projectId}/reprocess`, "POST", {
        versionId,
        mode,
        activate: activate && versionId !== activeVersionId,
        sourceIds,
      });
      setMessage(
        `${res.scheduled} execução(ões) agendada(s)${res.skipped ? ` · ${res.skipped} já estavam na fila` : ""}.`,
      );
      onDone?.();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-3 text-sm">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1">
          Versão do questionário
          <select className="input" value={versionId} onChange={(e) => setVersionId(e.target.value)}>
            {versions?.map((v) => (
              <option key={v.id} value={v.id}>
                v{v.version} · {v.questions} perguntas{v.id === activeVersionId ? " (ativa)" : ""}
                {v.notes ? ` — ${v.notes}` : ""}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1">
          Modo
          <select className="input" value={mode} onChange={(e) => setMode(e.target.value as "incremental" | "full")}>
            <option value="incremental">Incremental — só perguntas novas ou alteradas</option>
            <option value="full">Completo — refaz todas as perguntas</option>
          </select>
        </label>
      </div>
      {versionId && versionId !== activeVersionId && (
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={activate} onChange={(e) => setActivate(e.target.checked)} />
          Tornar esta versão a ativa (novos conteúdos usarão ela)
        </label>
      )}
      {estimate && (
        <p className="muted">
          {sourceIds?.length ? `${estimate.sources} conteúdo(s) selecionado(s)` : `${estimate.sources} conteúdo(s) pronto(s)`} ×{" "}
          {estimate.questions} perguntas: ~<strong>{estimate.toAsk}</strong> pergunta(s) irão ao LLM
          {mode === "incremental" ? `, ${estimate.reused} reaproveitada(s)` : ""}. (Condicionais podem reduzir o total.)
        </p>
      )}
      <ErrorBox message={error} />
      {message && <p className="text-ok">{message}</p>}
      <div>
        <button className="btn btn-primary" onClick={run} disabled={busy || !versionId || estimate?.sources === 0}>
          Reprocessar
        </button>
      </div>
    </div>
  );
}
