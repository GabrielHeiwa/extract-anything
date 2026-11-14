"use client";
import { useParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { api, useJson } from "@/components/hooks";
import { ReprocessPanel } from "@/components/reprocess-panel";
import { SchemaForm } from "@/components/schema-form";
import { Badge, Card, ErrorBox, formatDate, type Tone } from "@/components/ui";

interface Version {
  id: string;
  version: number;
  notes: string;
  created_at: string;
  questions: number;
  schema: Record<string, unknown>;
}

interface Check {
  questions: { key: string; title: string; conditional: boolean; dependsOn: string[] }[];
  diff: { key: string; title: string; kind: string }[];
}

const DIFF_LABEL: Record<string, [Tone, string]> = {
  added: ["green", "nova"],
  removed: ["red", "removida"],
  changed: ["yellow", "alterada — será perguntada de novo"],
  condition_changed: ["blue", "só a condição mudou — reaproveita"],
  unchanged: ["gray", "sem mudança"],
};

export default function QuestionnairePage() {
  const { id } = useParams<{ id: string }>();
  const { data: project, reload: reloadProject } = useJson<{ active_version_id: string | null }>(`/api/projects/${id}`);
  const { data: versions, reload: reloadVersions } = useJson<Version[]>(`/api/projects/${id}/versions`);
  const [viewing, setViewing] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [loadedFrom, setLoadedFrom] = useState<string | null>(null);
  const [check, setCheck] = useState<Check | null>(null);
  const [problems, setProblems] = useState<{ message: string; list?: string[] } | null>(null);
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<{ version: number } | null>(null);
  const [preview, setPreview] = useState<Record<string, unknown>>({});

  const activeId = project?.active_version_id ?? null;

  // Carrega a versão ativa no editor na primeira vez.
  useEffect(() => {
    if (loadedFrom || !versions?.length) return;
    const v = versions.find((x) => x.id === activeId) ?? versions[0];
    setText(JSON.stringify(v.schema, null, 2));
    setLoadedFrom(v.id);
    setViewing(v.id);
  }, [versions, activeId, loadedFrom]);

  const parsed = useMemo(() => {
    try {
      return { schema: JSON.parse(text) as Record<string, unknown>, error: null };
    } catch (err) {
      return { schema: null, error: (err as Error).message };
    }
  }, [text]);

  // Validação + diff em relação à versão ativa (com debounce).
  useEffect(() => {
    if (!parsed.schema) {
      setCheck(null);
      setProblems(parsed.error && text ? { message: `JSON inválido: ${parsed.error}` } : null);
      return;
    }
    const t = setTimeout(() => void validate(), 400);
    async function validate() {
      try {
        const res = await api<Check>(`/api/projects/${id}/versions/diff`, "POST", { schema: parsed.schema });
        setCheck(res);
        setProblems(null);
      } catch (err) {
        setCheck(null);
        setProblems({ message: (err as Error).message, list: (err as Error & { problems?: string[] }).problems });
      }
    }
    return () => clearTimeout(t);
  }, [parsed, id, text]);

  const changed = check?.diff.some((d) => d.kind !== "unchanged") ?? false;
  const textChanged = useMemo(() => {
    const base = versions?.find((v) => v.id === activeId);
    return base && parsed.schema ? JSON.stringify(base.schema) !== JSON.stringify(parsed.schema) : true;
  }, [versions, activeId, parsed.schema]);

  async function save() {
    if (!parsed.schema) return;
    setSaving(true);
    setSaved(null);
    try {
      const res = await api(`/api/projects/${id}/versions`, "POST", { schema: parsed.schema, notes, activate: true });
      setSaved({ version: res.version.version });
      setNotes("");
      setLoadedFrom(res.version.id);
      setViewing(res.version.id);
      void reloadVersions();
      void reloadProject();
    } catch (err) {
      setProblems({ message: (err as Error).message, list: (err as Error & { problems?: string[] }).problems });
    } finally {
      setSaving(false);
    }
  }

  function load(v: Version) {
    if (textChanged && loadedFrom && !confirm("Descartar as alterações não salvas do editor?")) return;
    setText(JSON.stringify(v.schema, null, 2));
    setLoadedFrom(v.id);
    setViewing(v.id);
    setSaved(null);
  }

  async function activate(v: Version) {
    try {
      await api(`/api/projects/${id}`, "PATCH", { active_version_id: v.id });
      void reloadProject();
    } catch (err) {
      setProblems({ message: (err as Error).message });
    }
  }

  return (
    <div className="grid gap-5 xl:grid-cols-[240px_1fr_1fr]">
      <Card title="Versões">
        <ul className="grid gap-2 text-sm">
          {versions?.map((v) => (
            <li
              key={v.id}
              className={`rounded-lg border p-2 ${viewing === v.id ? "border-[var(--accent)]" : "border-[var(--border)]"}`}
            >
              <div className="flex items-center justify-between">
                <button className="font-semibold hover:underline" onClick={() => load(v)}>
                  v{v.version}
                </button>
                {v.id === activeId ? (
                  <Badge tone="green">ativa</Badge>
                ) : (
                  <button className="muted text-xs hover:underline" onClick={() => activate(v)}>
                    ativar
                  </button>
                )}
              </div>
              <div className="muted text-xs">
                {v.questions} perguntas · {formatDate(v.created_at)}
              </div>
              {v.notes && <div className="mt-1 text-xs">{v.notes}</div>}
            </li>
          ))}
        </ul>
        <p className="muted mt-3 text-xs">
          Versões são imutáveis. Clique numa versão para usá-la como base de uma nova, ou ative uma versão anterior.
        </p>
      </Card>

      <Card
        title="Questionário (JSON Schema)"
        actions={
          <span className="muted text-xs">
            editando a partir de v{versions?.find((v) => v.id === loadedFrom)?.version ?? "?"}
          </span>
        }
      >
        <textarea
          className="input font-mono"
          style={{ minHeight: 520, fontSize: 12.5, lineHeight: 1.5 }}
          spellCheck={false}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setSaved(null);
          }}
        />
        <details className="muted mt-2 text-xs">
          <summary className="cursor-pointer">Como escrever perguntas</summary>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            <li>
              Cada propriedade é uma pergunta: <code>description</code> é o texto da pergunta, o <code>type</code>/<code>enum</code> é o formato da resposta.
            </li>
            <li>
              Condicionais: <code>{`{"if": {"properties": {"campo": {"const": "x"}}, "required": ["campo"]}, "then": {"properties": {...}}}`}</code>{" "}
              na raiz ou dentro de <code>allOf</code> (podem ser aninhadas).
            </li>
            <li>
              <code>&quot;x-critical&quot;: true</code> força a checagem por segunda execução; <code>&quot;x-instructions&quot;</code> dá instruções extras ao modelo.
            </li>
            <li>
              Restrições como <code>minimum</code>, <code>format: &quot;date&quot;</code> e <code>pattern</code> são validadas e afetam a confiança.
            </li>
          </ul>
        </details>
      </Card>

      <div className="grid content-start gap-5">
        <Card title="Validação e mudanças">
          {problems ? (
            <ErrorBox message={problems.message} problems={problems.list} />
          ) : check ? (
            <div className="grid gap-3 text-sm">
              <ul className="grid gap-1">
                {check.diff.map((d) => {
                  const [tone, label] = DIFF_LABEL[d.kind] ?? ["gray", d.kind];
                  const q = check.questions.find((x) => x.key === d.key);
                  return (
                    <li key={d.key} className="flex flex-wrap items-center gap-2">
                      <code className="text-xs">{d.key}</code>
                      <span>{d.title}</span>
                      <Badge tone={tone}>{label}</Badge>
                      {q?.conditional && <Badge tone="blue">condicional: {q.dependsOn.join(", ")}</Badge>}
                    </li>
                  );
                })}
              </ul>
              {changed || textChanged ? (
                <div className="grid gap-2">
                  <input className="input" placeholder="Notas da versão (opcional)" value={notes} onChange={(e) => setNotes(e.target.value)} />
                  <div>
                    <button className="btn btn-primary" onClick={save} disabled={saving}>
                      Salvar como nova versão e ativar
                    </button>
                  </div>
                </div>
              ) : (
                <p className="muted">Igual à versão ativa.</p>
              )}
            </div>
          ) : (
            <p className="muted text-sm">Validando…</p>
          )}
        </Card>

        {saved && (
          <Card title={`v${saved.version} salva — reprocessar conteúdos?`}>
            <ReprocessPanel projectId={id} activeVersionId={activeId} />
          </Card>
        )}

        <Card title="Pré-visualização do formulário">
          <p className="muted mb-3 text-xs">
            Gerado a partir do schema. Teste as condicionais preenchendo os campos. O mesmo formulário é usado para revisar as respostas.
          </p>
          {parsed.schema ? (
            <SchemaForm schema={parsed.schema} formData={preview} onChange={setPreview} />
          ) : (
            <p className="muted text-sm">Corrija o JSON para ver o formulário.</p>
          )}
        </Card>
      </div>
    </div>
  );
}
