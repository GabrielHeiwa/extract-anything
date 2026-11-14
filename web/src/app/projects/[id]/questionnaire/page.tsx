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

interface Impact {
  sources: number;
  questions: number;
  toAsk: number;
  reused: number;
}

interface Check {
  questions: { key: string; title: string; conditional: boolean; dependsOn: string[] }[];
  diff: { key: string; title: string; kind: string }[];
  impact: Impact;
}

const n = (v: number) => v.toLocaleString("pt-BR");
const plural = (v: number, one: string, many: string) => `${n(v)} ${v === 1 ? one : many}`;

/** O que acontece se esta versão for usada: custo do reprocessamento e destino das respostas removidas. */
function ImpactSummary({ impact, removed }: { impact: Impact; removed: number }) {
  return (
    <div className="grid gap-1.5 rounded-lg border border-[var(--border)] p-3">
      <div className="font-semibold">Impacto ao reprocessar</div>
      {impact.sources === 0 ? (
        <p>Ainda não há conteúdos prontos. Nenhuma pergunta será enviada ao LLM por enquanto.</p>
      ) : impact.toAsk === 0 ? (
        <p>
          Nada a perguntar de novo: as {plural(impact.reused, "resposta", "respostas")} dos{" "}
          {plural(impact.sources, "conteúdo pronto", "conteúdos prontos")} serão reaproveitadas.
        </p>
      ) : (
        <p>
          <strong className="tabular-nums">~{plural(impact.toAsk, "pergunta irá", "perguntas irão")} ao LLM</strong> ao reprocessar{" "}
          {plural(impact.sources, "conteúdo pronto", "conteúdos prontos")}
          {impact.reused ? <>, {plural(impact.reused, "reaproveitada", "reaproveitadas")}</> : null}. Perguntas condicionais podem reduzir
          o total.
        </p>
      )}
      {removed > 0 && (
        <p>
          {plural(removed, "pergunta removida", "perguntas removidas")}: as respostas já obtidas continuam nas versões anteriores, mas
          não aparecem no dashboard nem na exportação desta versão.
        </p>
      )}
      <p className="muted text-xs">Salvar não reprocessa nada. Você decide depois de salvar.</p>
    </div>
  );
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
  const [saving, setSaving] = useState<"activate" | "only" | null>(null);
  const [saved, setSaved] = useState<{ id: string; version: number; activated: boolean } | null>(null);
  const [versionError, setVersionError] = useState<string | null>(null);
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

  const removedCount = check?.diff.filter((d) => d.kind === "removed").length ?? 0;

  async function save(activate: boolean) {
    if (!parsed.schema) return;
    setSaving(activate ? "activate" : "only");
    setSaved(null);
    try {
      const res = await api(`/api/projects/${id}/versions`, "POST", { schema: parsed.schema, notes, activate });
      setSaved({ id: res.version.id, version: res.version.version, activated: activate });
      setNotes("");
      setLoadedFrom(res.version.id);
      setViewing(res.version.id);
      void reloadVersions();
      void reloadProject();
    } catch (err) {
      setProblems({ message: (err as Error).message, list: (err as Error & { problems?: string[] }).problems });
    } finally {
      setSaving(null);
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
    const current = versions?.find((x) => x.id === activeId);
    const msg =
      `Ativar a v${v.version}${current ? ` no lugar da v${current.version}` : ""}?\n\n` +
      "Novos conteúdos passarão a ser extraídos com ela. Nada é reprocessado agora.";
    if (!confirm(msg)) return;
    setVersionError(null);
    try {
      await api(`/api/projects/${id}`, "PATCH", { active_version_id: v.id });
      void reloadProject();
    } catch (err) {
      setVersionError(`Não foi possível ativar a v${v.version}: ${(err as Error).message}`);
    }
  }

  return (
    <div className="grid gap-5 xl:grid-cols-[240px_1fr_1fr]">
      <Card title="Versões">
        <ul className="grid gap-2 text-sm">
          {versions?.map((v) => (
            <li
              key={v.id}
              aria-current={viewing === v.id ? "true" : undefined}
              className={`rounded-lg border p-2 ${viewing === v.id ? "border-[var(--accent)]" : "border-[var(--border)]"}`}
            >
              <div className="flex items-center justify-between gap-2">
                <button
                  className="-mx-1 rounded px-1 py-0.5 font-semibold hover:underline"
                  aria-label={`Abrir v${v.version} no editor`}
                  onClick={() => load(v)}
                >
                  v{v.version}
                </button>
                {v.id === activeId ? (
                  <Badge tone="green">ativa</Badge>
                ) : (
                  <button className="btn px-2 py-0.5 text-xs" onClick={() => activate(v)}>
                    Ativar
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
        {versionError && (
          <div className="mt-3">
            <ErrorBox message={versionError} />
          </div>
        )}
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
          aria-label="Questionário em JSON Schema"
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
                <div className="grid gap-3">
                  <ImpactSummary impact={check.impact} removed={removedCount} />
                  <input
                    className="input"
                    aria-label="Notas da versão"
                    placeholder="Notas da versão (opcional)"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <button className="btn btn-primary" onClick={() => save(true)} disabled={saving !== null}>
                      {saving === "activate" ? "Salvando…" : "Salvar e ativar"}
                    </button>
                    <button className="btn" onClick={() => save(false)} disabled={saving !== null}>
                      {saving === "only" ? "Salvando…" : "Só salvar"}
                    </button>
                  </div>
                  <p className="muted text-xs">
                    Ativar faz os novos conteúdos usarem esta versão. &ldquo;Só salvar&rdquo; guarda a versão sem mudar a ativa.
                  </p>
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
          <Card title={saved.activated ? `v${saved.version} salva e ativada` : `v${saved.version} salva, sem ativar`}>
            <p className="muted mb-3 text-sm">
              Os conteúdos já extraídos continuam com as respostas atuais até você reprocessar.
            </p>
            <ReprocessPanel projectId={id} activeVersionId={activeId} initialVersionId={saved.id} />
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
