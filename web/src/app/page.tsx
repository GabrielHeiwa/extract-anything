"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, useJson } from "@/components/hooks";
import { Card, ErrorBox, formatDate } from "@/components/ui";

interface ProjectRow {
  id: string;
  name: string;
  description: string;
  created_at: string;
  source_count: number;
  active_version: number | null;
}

export default function Home() {
  const router = useRouter();
  const { data: projects, error } = useJson<ProjectRow[]>("/api/projects");
  const { data: templates } = useJson<{ id: string; label: string }[]>("/api/templates");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [template, setTemplate] = useState("contratos");
  const [busy, setBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setCreateError(null);
    try {
      const p = await api("/api/projects", "POST", { name, description, template });
      router.push(`/projects/${p.id}/questionnaire`);
    } catch (err) {
      setCreateError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
      <div>
        <h1 className="mb-1 text-2xl font-bold">Projetos</h1>
        <p className="muted mb-4 text-sm">
          Cada projeto tem um questionário (versionado) e os conteúdos que serão analisados com ele.
        </p>
        <ErrorBox message={error} />
        <div className="grid gap-3">
          {projects?.length === 0 && <p className="muted text-sm">Nenhum projeto ainda. Crie o primeiro ao lado.</p>}
          {projects?.map((p) => (
            <Link key={p.id} href={`/projects/${p.id}`} className="panel block p-4 hover:border-[var(--accent)]">
              <div className="flex items-center justify-between">
                <span className="font-semibold">{p.name}</span>
                <span className="muted text-xs">{formatDate(p.created_at)}</span>
              </div>
              {p.description && <p className="muted mt-1 text-sm">{p.description}</p>}
              <div className="muted mt-2 text-xs">
                {p.source_count} conteúdo(s) · questionário {p.active_version ? `v${p.active_version}` : "—"}
              </div>
            </Link>
          ))}
        </div>
      </div>

      <Card title="Novo projeto">
        <form onSubmit={create} className="grid gap-3">
          <label className="grid gap-1 text-sm">
            Nome
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} required />
          </label>
          <label className="grid gap-1 text-sm">
            Descrição
            <textarea className="input" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
          </label>
          <label className="grid gap-1 text-sm">
            Questionário inicial
            <select className="input" value={template} onChange={(e) => setTemplate(e.target.value)}>
              {templates?.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
          <ErrorBox message={createError} />
          <button className="btn btn-primary justify-center" disabled={busy || !name.trim()}>
            Criar projeto
          </button>
        </form>
      </Card>
    </div>
  );
}
