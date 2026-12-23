"use client";
import { useParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { api, useJson } from "@/components/hooks";
import { ReprocessPanel } from "@/components/reprocess-panel";
import { QuestionnaireBuilder } from "@/components/questionnaire-builder";
import { SchemaForm } from "@/components/schema-form";
import { type BuilderDoc, builderProblems, fromBuilder, stableJson, toBuilder } from "@/lib/builder";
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
  changed: ["yellow", "alterada: será perguntada de novo"],
  condition_changed: ["blue", "só a condição mudou: reaproveita"],
  unchanged: ["gray", "sem mudança"],
};

type Mode = "visual" | "json";

const sameSchema = (a: unknown, b: unknown) => stableJson(a) === stableJson(b);
/** O schema salvo e a forma como o editor visual o reescreve (mesmas perguntas, estrutura normalizada). */
const matchesVersion = (schema: Record<string, unknown>, base: Record<string, unknown>) =>
  sameSchema(schema, base) || sameSchema(schema, fromBuilder(toBuilder(base).doc));

export default function QuestionnairePage() {
  const { id } = useParams<{ id: string }>();
  const { data: project, reload: reloadProject } = useJson<{ active_version_id: string | null }>(`/api/projects/${id}`);
  const { data: versions, reload: reloadVersions } = useJson<Version[]>(`/api/projects/${id}/versions`);
  const [mode, setMode] = useState<Mode>("visual");
  const [doc, setDoc] = useState<BuilderDoc | null>(null);
  const [text, setText] = useState("");
  const [modeError, setModeError] = useState<string | null>(null);
  const [loadedFrom, setLoadedFrom] = useState<string | null>(null);
  const [check, setCheck] = useState<Check | null>(null);
  const [problems, setProblems] = useState<{ message: string; list?: string[] } | null>(null);
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState<"activate" | "only" | null>(null);
  const [saved, setSaved] = useState<{ id: string; version: number; activated: boolean } | null>(null);
  const [versionError, setVersionError] = useState<string | null>(null);
  const [preview, setPreview] = useState<Record<string, unknown>>({});

  const activeId = project?.active_version_id ?? null;
  const loadedVersion = versions?.find((v) => v.id === loadedFrom);

  function open(v: Version) {
    setDoc(toBuilder(v.schema).doc);
    setText(JSON.stringify(v.schema, null, 2));
    setLoadedFrom(v.id);
    setModeError(null);
  }

  // Carrega a versão ativa no editor na primeira vez.
  useEffect(() => {
    if (loadedFrom || !versions?.length) return;
    open(versions.find((x) => x.id === activeId) ?? versions[0]);
  }, [versions, activeId, loadedFrom]);

  const parsed = useMemo((): { schema: Record<string, unknown> | null; error: string | null } => {
    if (mode === "visual") return { schema: doc ? fromBuilder(doc) : null, error: null };
    try {
      const schema = JSON.parse(text);
      if (!schema || typeof schema !== "object" || Array.isArray(schema)) return { schema: null, error: "o questionário precisa ser um objeto { … }" };
      return { schema: schema as Record<string, unknown>, error: null };
    } catch (err) {
      return { schema: null, error: (err as Error).message };
    }
  }, [mode, doc, text]);

  const localProblems = useMemo(() => (mode === "visual" && doc ? builderProblems(doc) : []), [mode, doc]);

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
  const differsFromActive = useMemo(() => {
    const base = versions?.find((v) => v.id === activeId);
    return base && parsed.schema ? !matchesVersion(parsed.schema, base.schema) : true;
  }, [versions, activeId, parsed.schema]);
  const edited = useMemo(
    () => (loadedVersion ? !parsed.schema || !matchesVersion(parsed.schema, loadedVersion.schema) : false),
    [loadedVersion, parsed.schema],
  );

  const removedCount = check?.diff.filter((d) => d.kind === "removed").length ?? 0;
  const diffByKey = useMemo(() => new Map(check?.diff.map((d) => [d.key, d.kind]) ?? []), [check]);
  const savedKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const v of versions ?? []) for (const q of toBuilder(v.schema).doc.questions) keys.add(q.key);
    return keys;
  }, [versions]);
  const titleByKey = useMemo(() => new Map(check?.questions.map((q) => [q.key, q.title]) ?? []), [check]);

  function switchMode(next: Mode) {
    if (next === mode) return;
    setModeError(null);
    if (next === "json") {
      if (doc) setText(JSON.stringify(fromBuilder(doc), null, 2));
      setMode("json");
      return;
    }
    if (!parsed.schema) {
      setModeError("Corrija o JSON antes de voltar ao editor visual.");
      return;
    }
    const { doc: d, warnings } = toBuilder(parsed.schema);
    if (warnings.length && !confirm(`O editor visual não consegue manter tudo deste JSON:\n\n${warnings.join("\n")}\n\nContinuar mesmo assim?`)) return;
    setDoc(d);
    setMode("visual");
  }

  async function save(activate: boolean) {
    if (!parsed.schema) return;
    setSaving(activate ? "activate" : "only");
    setSaved(null);
    try {
      const res = await api(`/api/projects/${id}/versions`, "POST", { schema: parsed.schema, notes, activate });
      setSaved({ id: res.version.id, version: res.version.version, activated: activate });
      setNotes("");
      setLoadedFrom(res.version.id);
      void reloadVersions();
      void reloadProject();
    } catch (err) {
      setProblems({ message: (err as Error).message, list: (err as Error & { problems?: string[] }).problems });
    } finally {
      setSaving(null);
    }
  }

  function load(v: Version) {
    if (v.id === loadedFrom && !edited) return;
    if (edited && !confirm("Descartar as alterações que ainda não foram salvas?")) return;
    open(v);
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

  const blocked = localProblems.length > 0;

  return (
    <div className="grid gap-5 xl:grid-cols-[220px_minmax(0,1.25fr)_minmax(0,1fr)]">
      <Card title="Versões" className="self-start">
        <ul className="grid gap-2 text-sm">
          {versions?.map((v) => (
            <li
              key={v.id}
              aria-current={loadedFrom === v.id ? "true" : undefined}
              className={`rounded-lg border p-2 ${loadedFrom === v.id ? "border-[var(--accent)]" : "border-[var(--border)]"}`}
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
                  <button className="btn btn-sm" onClick={() => activate(v)}>
                    Ativar
                  </button>
                )}
              </div>
              <div className="muted text-xs">
                {plural(v.questions, "pergunta", "perguntas")} · {formatDate(v.created_at)}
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
          Cada vez que você salva, uma nova versão é criada e as anteriores ficam guardadas. Abra uma versão para partir dela.
        </p>
      </Card>

      <Card
        title={
          <span className="grid gap-0.5">
            <span>Questionário</span>
            <span className="muted text-xs font-normal">
              {loadedVersion ? `Editando a partir da v${loadedVersion.version}` : "Carregando…"}
              {edited ? " · alterações não salvas" : ""}
            </span>
          </span>
        }
        actions={
          <div className="flex shrink-0 gap-1" role="group" aria-label="Modo de edição">
            <button className="btn btn-sm" aria-pressed={mode === "visual"} onClick={() => switchMode("visual")}>
              Editor visual
            </button>
            <button className="btn btn-sm" aria-pressed={mode === "json"} onClick={() => switchMode("json")} title="Para quem conhece JSON Schema">
              JSON (avançado)
            </button>
          </div>
        }
      >
        {modeError && (
          <div className="mb-3">
            <ErrorBox message={modeError} />
          </div>
        )}
        {mode === "visual" ? (
          doc ? (
            <QuestionnaireBuilder doc={doc} onChange={setDoc} savedKeys={savedKeys} diffByKey={diffByKey} />
          ) : (
            <p className="muted text-sm">Carregando…</p>
          )
        ) : (
          <>
            <p className="muted mb-2 text-xs">
              O mesmo questionário escrito em JSON Schema. Útil para colar um questionário pronto ou usar recursos que o editor visual não
              oferece.
            </p>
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
              <summary className="cursor-pointer">Como escrever perguntas em JSON Schema</summary>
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
          </>
        )}
      </Card>

      <div className="grid content-start gap-5">
        <Card title="Salvar alterações">
          {problems ? (
            <ErrorBox message={problems.message} problems={problems.list} />
          ) : check ? (
            <div className="grid gap-3 text-sm">
              {changed || differsFromActive ? (
                <>
                  <ul className="grid gap-1.5">
                    {check.diff
                      .filter((d) => d.kind !== "unchanged")
                      .map((d) => {
                        const [tone, label] = DIFF_LABEL[d.kind] ?? ["gray", d.kind];
                        const q = check.questions.find((x) => x.key === d.key);
                        return (
                          <li key={d.key} className="flex flex-wrap items-center gap-2">
                            <span>{d.title}</span>
                            <Badge tone={tone}>{label}</Badge>
                            {q?.conditional && <span className="muted text-xs">depende de {q.dependsOn.map((k) => titleByKey.get(k) ?? k).join(", ")}</span>}
                          </li>
                        );
                      })}
                  </ul>
                  {!changed && <p className="muted">As perguntas são as mesmas da versão ativa; só o nome ou a ordem mudaram.</p>}
                  <ImpactSummary impact={check.impact} removed={removedCount} />
                  {blocked && (
                    <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3">
                      <div className="font-medium text-warn">Falta pouco para poder salvar:</div>
                      <ul className="mt-1 list-disc pl-5">
                        {localProblems.map((p) => (
                          <li key={p}>{p}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <input
                    className="input"
                    aria-label="O que mudou nesta versão"
                    placeholder="O que mudou? (opcional, ex.: incluí a pergunta de multa)"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <button className="btn btn-primary" onClick={() => save(true)} disabled={saving !== null || blocked}>
                      {saving === "activate" ? "Salvando…" : "Salvar e usar esta versão"}
                    </button>
                    <button className="btn" onClick={() => save(false)} disabled={saving !== null || blocked}>
                      {saving === "only" ? "Salvando…" : "Só salvar"}
                    </button>
                  </div>
                  <p className="muted text-xs">
                    &ldquo;Salvar e usar&rdquo; faz os próximos conteúdos serem lidos com esta versão. &ldquo;Só salvar&rdquo; guarda a versão
                    sem trocar a que está em uso.
                  </p>
                </>
              ) : (
                <p className="muted">
                  Nenhuma alteração em relação à versão em uso ({plural(check.questions.length, "pergunta", "perguntas")}). Edite as perguntas ao
                  lado para criar uma nova versão.
                </p>
              )}
            </div>
          ) : (
            <p className="muted text-sm">Conferindo o questionário…</p>
          )}
        </Card>

        {saved && (
          <Card title={saved.activated ? `v${saved.version} salva e em uso` : `v${saved.version} salva, sem trocar a versão em uso`}>
            <p className="muted mb-3 text-sm">
              Os conteúdos já lidos continuam com as respostas atuais até você reprocessar.
            </p>
            <ReprocessPanel projectId={id} activeVersionId={activeId} initialVersionId={saved.id} />
          </Card>
        )}

        <Card title="Testar o formulário">
          <p className="muted mb-3 text-xs">
            É assim que as respostas aparecem na revisão. Preencha para ver as perguntas condicionais surgirem; nada aqui é salvo.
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
