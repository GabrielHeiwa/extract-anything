"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useRef, useState } from "react";
import { EscopoDoConteudo } from "@/components/escopo-do-conteudo";
import { api, useJson } from "@/components/hooks";
import { ReprocessPanel } from "@/components/reprocess-panel";
import { Badge, Card, ErrorBox, StatusBadge, formatBytes, formatDate } from "@/components/ui";
import { ACCEPT, KIND_LABEL } from "@/lib/kinds";
import type { SourceKind } from "@/lib/types";

interface SourceRow {
  id: string;
  kind: SourceKind;
  name: string;
  origin: string;
  size: number | null;
  status: string;
  error: string | null;
  created_at: string;
  last_run_status: string | null;
  last_run_version: number | null;
  scope: string | null;
  scope_status: string | null;
  scope_note: string | null;
}

export default function SourcesPage() {
  const { id } = useParams<{ id: string }>();
  const { data: sources, reload } = useJson<SourceRow[]>(`/api/projects/${id}/sources`, 3000);
  const { data: project } = useJson<{ active_version_id: string | null }>(`/api/projects/${id}`);
  const fileRef = useRef<HTMLInputElement>(null);
  const [urls, setUrls] = useState("");
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [showReprocess, setShowReprocess] = useState(false);

  async function upload(files: FileList | File[]) {
    const list = Array.from(files);
    if (!list.length) return;
    setUploading(true);
    setError(null);
    setNotice(null);
    try {
      const form = new FormData();
      list.forEach((f) => form.append("files", f));
      const res = await api(`/api/projects/${id}/sources`, "POST", form);
      setNotice(
        `${res.created.length} arquivo(s) enviado(s).` +
          (res.rejected.length ? ` Recusados: ${res.rejected.map((r: { name: string }) => r.name).join(", ")}` : ""),
      );
      void reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function addUrls(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const list = urls.split(/\s+/).filter(Boolean);
      const res = await api(`/api/projects/${id}/sources`, "POST", { urls: list });
      setNotice(`${res.created.length} site(s) adicionado(s).`);
      setUrls("");
      void reload();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function action(sourceId: string, body: Record<string, unknown>) {
    setError(null);
    try {
      await api(`/api/sources/${sourceId}`, "POST", body);
      void reload();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function remove(sourceId: string, name: string) {
    if (!confirm(`Excluir "${name}" e todas as respostas dele?`)) return;
    setError(null);
    try {
      await api(`/api/sources/${sourceId}`, "DELETE");
      void reload();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const toggle = (sid: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(sid)) next.delete(sid);
      else next.add(sid);
      return next;
    });

  const counts = (sources ?? []).reduce<Record<string, number>>((acc, s) => {
    acc[s.status] = (acc[s.status] ?? 0) + 1;
    return acc;
  }, {});

  return (
    <div className="grid grid-cols-1 gap-5">
      <div className="grid gap-4 md:grid-cols-2">
        <div
          className={`panel flex cursor-pointer flex-col items-center justify-center gap-2 border-dashed p-6 text-center ${
            dragging ? "border-[var(--accent)]" : ""
          }`}
          onClick={() => fileRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            void upload(e.dataTransfer.files);
          }}
        >
          <div className="font-semibold">{uploading ? "Enviando…" : "Arraste arquivos ou clique para enviar"}</div>
          <div className="muted text-xs">PDF, Office, imagens, texto, áudio (mp3, wav, m4a…) e vídeo (mp4, mov, mkv…)</div>
          <input ref={fileRef} type="file" multiple accept={ACCEPT} className="hidden" onChange={(e) => e.target.files && upload(e.target.files)} />
        </div>
        <Card title="Adicionar sites">
          <form onSubmit={addUrls} className="grid gap-2">
            <textarea
              className="input"
              rows={3}
              placeholder="https://exemplo.com/pagina (uma URL por linha)"
              value={urls}
              onChange={(e) => setUrls(e.target.value)}
            />
            <div>
              <button className="btn" disabled={!urls.trim()}>
                Adicionar
              </button>
            </div>
          </form>
        </Card>
      </div>

      <ErrorBox message={error} />
      {notice && <p className="text-sm text-ok">{notice}</p>}

      <Card
        title={
          <span>
            Conteúdos{" "}
            <span className="muted text-sm font-normal">
              {sources?.length ?? 0} no total
              {Object.entries(counts).map(([k, n]) => ` · ${n} ${k === "ready" ? "pronto(s)" : k === "error" ? "com erro" : "em processamento"}`)}
            </span>
          </span>
        }
        actions={
          <button className="btn" onClick={() => setShowReprocess((v) => !v)}>
            {showReprocess ? "Fechar" : selected.size ? `Reprocessar ${selected.size} selecionado(s)` : "Reprocessar"}
          </button>
        }
      >
        {showReprocess && (
          <div className="panel mb-4 p-4">
            <ReprocessPanel
              projectId={id}
              activeVersionId={project?.active_version_id ?? null}
              sourceIds={selected.size ? [...selected] : undefined}
              onDone={reload}
            />
          </div>
        )}
        <div className="overflow-x-auto">
          <table className="grid-table">
            <thead>
              <tr>
                <th className="w-8">
                  <input
                    type="checkbox"
                    checked={!!sources?.length && selected.size === sources.length}
                    onChange={(e) => setSelected(e.target.checked ? new Set(sources?.map((s) => s.id)) : new Set())}
                  />
                </th>
                <th>Conteúdo</th>
                <th>Tipo</th>
                <th>Conversão</th>
                <th>Extração</th>
                <th>Adicionado</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {sources?.map((s) => (
                <tr key={s.id}>
                  <td>
                    <input type="checkbox" checked={selected.has(s.id)} onChange={() => toggle(s.id)} />
                  </td>
                  <td className="max-w-md">
                    <Link href={`/projects/${id}/sources/${s.id}`} className="font-medium hover:underline">
                      {s.name}
                    </Link>
                    {s.kind === "web" && s.name !== s.origin && <div className="muted truncate text-xs">{s.origin}</div>}
                    <EscopoDoConteudo escopo={s.scope} estado={s.scope_status} motivo={s.scope_note} />
                    {s.error && <div className="text-xs text-fault">{s.error}</div>}
                  </td>
                  <td>
                    <Badge>{KIND_LABEL[s.kind]}</Badge> <span className="muted text-xs">{formatBytes(s.size)}</span>
                  </td>
                  <td>
                    <StatusBadge status={s.status} />
                  </td>
                  <td>
                    <StatusBadge status={s.last_run_status} />
                    {s.last_run_version && <span className="muted ml-1 text-xs">v{s.last_run_version}</span>}
                  </td>
                  <td className="muted text-xs">{formatDate(s.created_at)}</td>
                  <td className="whitespace-nowrap text-right">
                    {s.status === "error" && (
                      <button className="btn mr-1" onClick={() => action(s.id, { action: "retry" })}>
                        Tentar de novo
                      </button>
                    )}
                    <button className="btn btn-danger" onClick={() => remove(s.id, s.name)}>
                      Excluir
                    </button>
                  </td>
                </tr>
              ))}
              {sources?.length === 0 && (
                <tr>
                  <td colSpan={7} className="muted py-6 text-center">
                    Nenhum conteúdo ainda. Envie arquivos ou adicione sites acima.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
