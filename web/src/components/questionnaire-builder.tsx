"use client";
import { useId, useState, type ReactNode } from "react";
import {
  type AnswerKind,
  type BuilderDoc,
  type BuilderQuestion,
  canDriveCondition,
  type Cond,
  condFields,
  describeCond,
  formatOption,
  KIND_HINT,
  KIND_LABEL,
  kindOf,
  newUid,
  opsFor,
  optionsOf,
  readRule,
  type Rule,
  type RuleOp,
  schemaForKind,
  schemaForSub,
  slugKey,
  SUB_LABEL,
  type SubKind,
  subKindOf,
  writeRule,
} from "@/lib/builder";
import type { JSONSchema } from "@/lib/types";
import { IconBranch, IconChevron, IconCopy, IconDown, IconPlus, IconTrash, IconUp, IconX } from "./icons";
import { Badge, type Tone } from "./ui";

const KINDS: AnswerKind[] = ["text", "number", "boolean", "date", "choice", "multi", "list", "group", "table"];
const SUBS: SubKind[] = ["text", "number", "boolean", "date", "choice"];

const DIFF_BADGE: Record<string, [Tone, string] | undefined> = {
  added: ["green", "nova"],
  changed: ["yellow", "será perguntada de novo"],
  condition_changed: ["blue", "condição alterada"],
};

/** Regra inicial sobre uma pergunta: já com um valor marcado, para nunca gerar um schema inválido. */
const firstRule = (q: BuilderQuestion): Rule => ({ field: q.key, op: opsFor(q.schema)[0].op, values: optionsOf(q.schema).slice(0, 1) });

const titleOf = (q: BuilderQuestion) => (q.schema.title as string) || (q.schema.description as string) || "Nova pergunta";

/** Todas as perguntas citadas nas condições aparecem antes? (a ordem define a sequência de perguntas) */
function orderOk(questions: BuilderQuestion[]) {
  const seen = new Set<string>();
  for (const q of questions) {
    const deps = q.chains.flat().flatMap(condFields);
    if (deps.some((d) => !seen.has(d) && questions.some((o) => o.key === d))) return false;
    seen.add(q.key);
  }
  return true;
}

function Field({ label, hint, children, htmlFor }: { label: string; hint?: ReactNode; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="grid gap-1">
      <label htmlFor={htmlFor} className="text-sm font-semibold">
        {label}
      </label>
      {children}
      {hint && <p className="muted text-xs">{hint}</p>}
    </div>
  );
}

function IconButton({ label, onClick, disabled, children, danger }: { label: string; onClick: () => void; disabled?: boolean; children: ReactNode; danger?: boolean }) {
  return (
    <button type="button" className={`btn btn-icon ${danger ? "btn-danger" : ""}`} aria-label={label} title={label} onClick={onClick} disabled={disabled}>
      {children}
    </button>
  );
}

// ---------------------------------------------------------------- opções de lista

function OptionsEditor({ options, onChange, label }: { options: string[]; onChange: (o: string[]) => void; label: string }) {
  const [draft, setDraft] = useState("");
  const id = useId();
  const add = (raw: string) => {
    const items = raw
      .split(/\n|;/)
      .map((s) => s.trim())
      .filter((s) => s && !options.includes(s));
    if (items.length) onChange([...options, ...new Set(items)]);
    setDraft("");
  };
  return (
    <div className="grid gap-2">
      <span id={id} className="text-sm font-semibold">
        {label}
      </span>
      {options.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5" aria-labelledby={id}>
          {options.map((o, i) => (
            <li key={o} className="chip">
              <span>{o}</span>
              <button type="button" className="chip-remove" aria-label={`Remover a opção ${o}`} onClick={() => onChange(options.filter((_, j) => j !== i))}>
                <IconX width={12} height={12} />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-warn">Adicione pelo menos duas opções para a IA escolher.</p>
      )}
      <div className="flex gap-2">
        <input
          className="input"
          aria-label={`Nova opção para ${label.toLowerCase()}`}
          placeholder="Digite uma opção e tecle Enter"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onPaste={(e) => {
            const text = e.clipboardData.getData("text");
            if (text.includes("\n")) {
              e.preventDefault();
              add(text);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add(draft);
            }
          }}
        />
        <button type="button" className="btn shrink-0" onClick={() => add(draft)} disabled={!draft.trim()}>
          Adicionar
        </button>
      </div>
      <p className="muted text-xs">Dica: cole uma lista (uma opção por linha) para adicionar várias de uma vez.</p>
    </div>
  );
}

// ---------------------------------------------------------------- campos de grupo/tabela

function FieldsEditor({ fields, onChange, table }: { fields: Record<string, JSONSchema>; onChange: (f: Record<string, JSONSchema>) => void; table: boolean }) {
  const entries = Object.entries(fields);
  const set = (i: number, key: string, s: JSONSchema) => onChange(Object.fromEntries(entries.map((e, j) => (j === i ? [key, s] : e))));
  return (
    <div className="grid gap-2">
      <span className="text-sm font-semibold">{table ? "Colunas de cada item" : "Campos do grupo"}</span>
      <ul className="grid gap-2">
        {entries.map(([key, s], i) => {
          const sub = subKindOf(s) ?? "text";
          return (
            <li key={i} className="grid gap-2 rounded-lg border border-[var(--border)] p-2 sm:grid-cols-[1fr_auto_auto]">
              <input
                className="input"
                aria-label={`Nome do campo ${i + 1}`}
                placeholder="Nome do campo, ex.: Responsável"
                value={(s.title as string) ?? ""}
                onChange={(e) => set(i, key, { ...s, title: e.target.value })}
                onBlur={(e) => {
                  // Campo recém-criado: o identificador acompanha o nome.
                  if (/^campo(_\d+)?$/.test(key) && e.target.value.trim()) {
                    const others = entries.filter((_, j) => j !== i).map(([k]) => k);
                    set(i, slugKey(e.target.value, others, "campo"), s);
                  }
                }}
              />
              <select
                className="input w-auto"
                aria-label={`Tipo do campo ${(s.title as string) || i + 1}`}
                value={sub}
                onChange={(e) => set(i, key, schemaForSub(e.target.value as SubKind, s))}
              >
                {SUBS.map((k) => (
                  <option key={k} value={k}>
                    {SUB_LABEL[k]}
                  </option>
                ))}
              </select>
              <IconButton label={`Remover o campo ${(s.title as string) || i + 1}`} danger disabled={entries.length <= 1} onClick={() => onChange(Object.fromEntries(entries.filter((_, j) => j !== i)))}>
                <IconTrash />
              </IconButton>
              {sub === "choice" && (
                <input
                  className="input sm:col-span-3"
                  aria-label={`Opções do campo ${(s.title as string) || i + 1}`}
                  placeholder="Opções separadas por vírgula, ex.: alta, média, baixa"
                  defaultValue={((s.enum as string[]) ?? []).join(", ")}
                  onBlur={(e) =>
                    set(i, key, {
                      ...s,
                      enum: [
                        ...new Set(
                          e.target.value
                            .split(",")
                            .map((x) => x.trim())
                            .filter(Boolean),
                        ),
                      ],
                    })
                  }
                />
              )}
            </li>
          );
        })}
      </ul>
      <div>
        <button
          type="button"
          className="btn"
          onClick={() => {
            const key = slugKey("campo", Object.keys(fields), "campo");
            onChange({ ...fields, [key]: { type: "string", title: "" } });
          }}
        >
          <IconPlus /> {table ? "Adicionar coluna" : "Adicionar campo"}
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- condições

function RuleEditor({
  rule,
  candidates,
  onChange,
  onRemove,
}: {
  rule: Rule;
  candidates: BuilderQuestion[];
  onChange: (r: Rule) => void;
  onRemove: () => void;
}) {
  const source = candidates.find((q) => q.key === rule.field);
  const ops = source ? opsFor(source.schema) : [];
  const options = source ? optionsOf(source.schema) : [];
  const single = source ? kindOf(source.schema) === "boolean" : false;
  const toggle = (v: string | boolean) => {
    if (single) return onChange({ ...rule, values: [v] });
    const has = rule.values.includes(v);
    if (has && rule.values.length === 1) return; // ao menos um valor marcado
    onChange({ ...rule, values: has ? rule.values.filter((x) => x !== v) : [...rule.values, v] });
  };
  return (
    <div className="grid gap-2 rounded-lg border border-[var(--border)] p-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm">Quando</span>
        <select
          className="input w-auto max-w-full"
          aria-label="Pergunta usada na condição"
          value={rule.field}
          onChange={(e) => {
            const q = candidates.find((c) => c.key === e.target.value)!;
            onChange(firstRule(q));
          }}
        >
          {!source && <option value={rule.field}>{rule.field} (não está antes desta pergunta)</option>}
          {candidates.map((c) => (
            <option key={c.uid} value={c.key}>
              {titleOf(c)}
            </option>
          ))}
        </select>
        {ops.length > 1 ? (
          <select
            className="input w-auto"
            aria-label="Comparação"
            value={rule.op}
            onChange={(e) => onChange({ ...rule, op: e.target.value as RuleOp, values: ["gt", "lt", "eq"].includes(e.target.value) ? rule.values.slice(0, 1) : rule.values })}
          >
            {ops.map((o) => (
              <option key={o.op} value={o.op}>
                {o.label}
              </option>
            ))}
          </select>
        ) : (
          <span className="text-sm">{ops[0]?.label ?? "for"}</span>
        )}
        {source && options.length === 0 && (
          <input
            type="number"
            className="input w-32"
            aria-label="Valor da condição"
            value={rule.values[0] === undefined ? "" : String(rule.values[0])}
            onChange={(e) => onChange({ ...rule, values: e.target.value === "" ? [] : [Number(e.target.value)] })}
          />
        )}
        <span className="ml-auto">
          <IconButton label="Remover esta condição" onClick={onRemove} danger>
            <IconX />
          </IconButton>
        </span>
      </div>
      {options.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Valores que ativam a pergunta">
          {options.map((o) => (
            <button key={String(o)} type="button" className="btn btn-sm" aria-pressed={rule.values.includes(o)} onClick={() => toggle(o)}>
              {formatOption(o)}
            </button>
          ))}
          {!single && options.length > 1 && <span className="muted text-xs">marque um ou mais</span>}
        </div>
      )}
      {source && rule.values.length === 0 && <p className="text-xs text-warn">Escolha o valor que faz esta pergunta aparecer.</p>}
    </div>
  );
}

function ConditionEditor({
  question,
  candidates,
  titles,
  onChange,
}: {
  question: BuilderQuestion;
  candidates: BuilderQuestion[];
  titles: Map<string, string>;
  onChange: (chains: Cond[][]) => void;
}) {
  if (question.chains.length > 1) {
    return (
      <p className="muted text-sm">
        Esta pergunta tem condições alternativas ({question.chains.map((c) => c.map((x) => describeCond(x, titles)).join(" e ")).join("; ou ")}).
        Para alterá-las, use o modo JSON.
      </p>
    );
  }
  const chain = question.chains[0];
  const always = chain.length === 0;
  const addRule = () => {
    const q = candidates[0];
    if (!q) return;
    onChange([[...chain, writeRule(firstRule(q))]]);
  };
  const name = `quando-${question.uid}`;
  return (
    <fieldset className="grid gap-2">
      <legend className="mb-1 text-sm font-semibold">Quando perguntar</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        <label className="flex items-center gap-1.5">
          <input type="radio" name={name} checked={always} onChange={() => onChange([[]])} /> Sempre
        </label>
        <label className="flex items-center gap-1.5">
          <input type="radio" name={name} checked={!always} disabled={!candidates.length} onChange={() => addRule()} /> Só em certos casos
        </label>
      </div>
      {!candidates.length && always && (
        <p className="muted text-xs">Para perguntar só em certos casos, coloque antes desta uma pergunta de sim ou não, de opções da lista ou de número.</p>
      )}
      {!always && (
        <div className="grid gap-2">
          {chain.map((cond, i) => {
            const rule = readRule(cond);
            const remove = () => onChange([chain.filter((_, j) => j !== i)]);
            return (
              <div key={i} className="grid gap-2">
                {i > 0 && <span className="muted text-xs font-semibold">e também</span>}
                {rule ? (
                  <RuleEditor rule={rule} candidates={candidates} onRemove={remove} onChange={(r) => onChange([chain.map((c, j) => (j === i ? writeRule(r) : c))])} />
                ) : (
                  <div className="flex items-center gap-2 rounded-lg border border-[var(--border)] p-2 text-sm">
                    <span className="flex-1">Regra avançada: {describeCond(cond, titles)}. Edite no modo JSON.</span>
                    <IconButton label="Remover esta condição" onClick={remove} danger>
                      <IconX />
                    </IconButton>
                  </div>
                )}
              </div>
            );
          })}
          <div>
            <button type="button" className="btn btn-sm" onClick={addRule}>
              <IconPlus /> Adicionar outra condição
            </button>
          </div>
          <p className="muted text-xs">Com mais de uma condição, a pergunta só é feita quando todas forem verdadeiras.</p>
        </div>
      )}
    </fieldset>
  );
}

// ---------------------------------------------------------------- pergunta

function NumberSettings({ schema, onChange }: { schema: JSONSchema; onChange: (s: JSONSchema) => void }) {
  const setBound = (k: "minimum" | "maximum", v: string) => {
    const next = { ...schema };
    if (v === "") delete next[k];
    else next[k] = Number(v);
    onChange(next);
  };
  return (
    <div className="flex flex-wrap items-end gap-3">
      <label className="flex items-center gap-1.5 text-sm">
        <input type="checkbox" checked={schema.type === "integer"} onChange={(e) => onChange({ ...schema, type: e.target.checked ? "integer" : "number" })} />
        Só números inteiros
      </label>
      <label className="grid gap-1 text-sm">
        <span className="muted text-xs">Mínimo</span>
        <input type="number" className="input w-28" value={schema.minimum ?? ""} onChange={(e) => setBound("minimum", e.target.value)} />
      </label>
      <label className="grid gap-1 text-sm">
        <span className="muted text-xs">Máximo</span>
        <input type="number" className="input w-28" value={schema.maximum ?? ""} onChange={(e) => setBound("maximum", e.target.value)} />
      </label>
      <p className="muted w-full text-xs">Mínimo e máximo são opcionais: respostas fora da faixa recebem confiança menor.</p>
    </div>
  );
}

function QuestionEditor({
  question,
  isNew,
  candidates,
  titles,
  otherKeys,
  onChange,
}: {
  question: BuilderQuestion;
  isNew: boolean;
  candidates: BuilderQuestion[];
  titles: Map<string, string>;
  otherKeys: string[];
  onChange: (q: BuilderQuestion) => void;
}) {
  const s = question.schema;
  const kind = kindOf(s);
  const uid = question.uid;
  const set = (patch: JSONSchema) => {
    const schema = { ...s, ...patch };
    for (const [k, v] of Object.entries(patch)) if (v === undefined || v === "") delete schema[k];
    onChange({ ...question, schema });
  };
  const setTitle = (title: string) => {
    const schema: JSONSchema = { ...s, title };
    if (!title) delete schema.title;
    // Pergunta que ainda não existe em nenhuma versão: o identificador acompanha o nome curto.
    const key = isNew ? slugKey(title || "pergunta", otherKeys) : question.key;
    onChange({ ...question, key, schema });
  };

  return (
    <div className="grid gap-4 border-t border-[var(--border)] p-3 pt-4">
      <Field label="Pergunta para a IA" htmlFor={`${uid}-q`} hint="Escreva como faria a uma pessoa: claro e específico. A IA lê este texto para procurar a resposta no conteúdo.">
        <textarea
          id={`${uid}-q`}
          className="input"
          rows={2}
          autoFocus={isNew && !s.description}
          placeholder="Ex.: Qual é o valor total do contrato, em reais?"
          value={(s.description as string) ?? ""}
          onChange={(e) => set({ description: e.target.value })}
        />
      </Field>

      <Field label="Nome curto" htmlFor={`${uid}-t`} hint="Aparece nas tabelas, no dashboard e na exportação. Mudar o nome curto não faz a pergunta ser refeita.">
        <input id={`${uid}-t`} className="input" placeholder="Ex.: Valor total" value={(s.title as string) ?? ""} onChange={(e) => setTitle(e.target.value)} />
      </Field>

      <div className="grid gap-2">
        <span className="text-sm font-semibold" id={`${uid}-k`}>
          Tipo de resposta
        </span>
        <div role="radiogroup" aria-labelledby={`${uid}-k`} className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
          {(kind === "custom" ? [...KINDS, "custom" as const] : KINDS).map((k) => (
            <button
              key={k}
              type="button"
              role="radio"
              aria-checked={kind === k}
              className="btn kind-option"
              disabled={k === "custom"}
              onClick={() => kind !== k && onChange({ ...question, schema: schemaForKind(k, s) })}
            >
              {KIND_LABEL[k]}
            </button>
          ))}
        </div>
        <p className="muted text-xs">{KIND_HINT[kind]}</p>
      </div>

      {(kind === "choice" || kind === "multi") && (
        <OptionsEditor
          label="Opções"
          options={kind === "choice" ? s.enum : s.items.enum}
          onChange={(o) => onChange({ ...question, schema: kind === "choice" ? { ...s, enum: o } : { ...s, items: { ...s.items, enum: o } } })}
        />
      )}
      {kind === "number" && <NumberSettings schema={s} onChange={(schema) => onChange({ ...question, schema })} />}
      {kind === "group" && <FieldsEditor fields={s.properties} table={false} onChange={(properties) => onChange({ ...question, schema: { ...s, properties } })} />}
      {kind === "table" && (
        <FieldsEditor fields={s.items.properties} table onChange={(properties) => onChange({ ...question, schema: { ...s, items: { ...s.items, properties } } })} />
      )}

      <ConditionEditor question={question} candidates={candidates} titles={titles} onChange={(chains) => onChange({ ...question, chains })} />

      <details className="group">
        <summary className="cursor-pointer text-sm font-semibold">Opções avançadas</summary>
        <div className="mt-3 grid gap-4">
          <Field label="Instruções extras para a IA" htmlFor={`${uid}-i`} hint="Regras de como responder, ex.: “considere só o valor sem impostos”.">
            <textarea id={`${uid}-i`} className="input" rows={2} value={(s["x-instructions"] as string) ?? ""} onChange={(e) => set({ "x-instructions": e.target.value })} />
          </Field>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={s["x-critical"] === true} onChange={(e) => set({ "x-critical": e.target.checked ? true : undefined })} />
            <span>
              <span className="font-semibold">Pergunta importante: conferir duas vezes</span>
              <span className="muted block text-xs">A IA responde duas vezes de forma independente; se as respostas divergirem, a confiança cai e ela vai para revisão. Custa mais.</span>
            </span>
          </label>
          <p className="muted text-xs">
            Identificador interno: <code>{question.key}</code>
            {isNew ? " (gerado a partir do nome curto)" : " (fixo: trocá-lo faria a pergunta ser tratada como nova)"}
          </p>
        </div>
      </details>
    </div>
  );
}

// ---------------------------------------------------------------- editor completo

export function QuestionnaireBuilder({
  doc,
  onChange,
  savedKeys,
  diffByKey,
}: {
  doc: BuilderDoc;
  onChange: (d: BuilderDoc) => void;
  /** perguntas que já existem na versão de origem: o identificador delas não muda */
  savedKeys: Set<string>;
  diffByKey: Map<string, string>;
}) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const qs = doc.questions;
  const titles = new Map(qs.map((q) => [q.key, titleOf(q)]));
  const toggle = (uid: string) => setOpen((o) => (o.has(uid) ? new Set([...o].filter((x) => x !== uid)) : new Set([...o, uid])));
  const setQuestions = (questions: BuilderQuestion[]) => onChange({ ...doc, questions });

  const update = (i: number, q: BuilderQuestion) => {
    const old = qs[i];
    let next = qs.map((x, j) => (j === i ? q : x));
    if (old.key !== q.key) {
      // Renomeou o identificador (pergunta nova): atualiza as condições que a citam.
      next = next.map((x) => ({
        ...x,
        chains: x.chains.map((c) => c.map((cond) => (condFields(cond).includes(old.key) ? JSON.parse(JSON.stringify(cond).replaceAll(`"${old.key}"`, `"${q.key}"`)) : cond))),
      }));
    }
    setQuestions(next);
  };

  const move = (i: number, dir: -1 | 1) => {
    const next = [...qs];
    [next[i], next[i + dir]] = [next[i + dir], next[i]];
    setQuestions(next);
  };
  const canMove = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= qs.length) return false;
    const next = [...qs];
    [next[i], next[j]] = [next[j], next[i]];
    return orderOk(next);
  };

  const remove = (i: number) => {
    const q = qs[i];
    const dependents = qs.filter((x) => x.chains.some((c) => c.some((cond) => condFields(cond).includes(q.key))));
    const msg = dependents.length
      ? `Excluir “${titleOf(q)}”?\n\n${dependents.length === 1 ? "A pergunta" : "As perguntas"} ${dependents.map((d) => `“${titleOf(d)}”`).join(", ")} ${dependents.length === 1 ? "depende" : "dependem"} dela e passará a ser feita sempre.`
      : `Excluir “${titleOf(q)}”?`;
    if (!confirm(msg)) return;
    setQuestions(
      qs
        .filter((_, j) => j !== i)
        .map((x) => {
          const chains = x.chains.map((c) => c.filter((cond) => !condFields(cond).includes(q.key)));
          return { ...x, chains: chains.some((c) => c.length === 0) ? [[]] : chains };
        }),
    );
  };

  const add = (after?: number) => {
    const uid = newUid();
    const q: BuilderQuestion = { uid, key: slugKey("pergunta", qs.map((x) => x.key)), schema: { type: "string" }, chains: [[]], required: false };
    const at = after === undefined ? qs.length : after + 1;
    setQuestions([...qs.slice(0, at), q, ...qs.slice(at)]);
    setOpen((o) => new Set([...o, uid]));
  };

  const duplicate = (i: number) => {
    const src = qs[i];
    const title = `${titleOf(src)} (cópia)`;
    const uid = newUid();
    const copy: BuilderQuestion = { ...structuredClone(src), uid, key: slugKey(title, qs.map((x) => x.key)), schema: { ...structuredClone(src.schema), title } };
    setQuestions([...qs.slice(0, i + 1), copy, ...qs.slice(i + 1)]);
    setOpen((o) => new Set([...o, uid]));
  };

  return (
    <div className="grid gap-5">
      <div className="grid gap-4">
        <Field label="Nome do questionário" htmlFor="qn-title">
          <input id="qn-title" className="input" value={doc.title} onChange={(e) => onChange({ ...doc, title: e.target.value })} />
        </Field>
        <Field
          label="Sobre o que são os conteúdos?"
          htmlFor="qn-context"
          hint="Contexto que a IA recebe em todas as perguntas. Atenção: mudar este texto faz todas as perguntas serem refeitas ao reprocessar."
        >
          <textarea
            id="qn-context"
            className="input"
            rows={2}
            placeholder="Ex.: Contratos de prestação de serviço assinados com fornecedores."
            value={doc.description}
            onChange={(e) => onChange({ ...doc, description: e.target.value })}
          />
        </Field>
      </div>

      <section className="grid gap-2" aria-labelledby="qn-questions">
        <div className="flex items-baseline justify-between gap-2">
          <h3 id="qn-questions" className="font-semibold">
            Perguntas <span className="muted font-normal tabular-nums">({qs.length})</span>
          </h3>
          {qs.length > 1 && (
            <button type="button" className="muted text-xs hover:underline" onClick={() => setOpen(open.size ? new Set() : new Set(qs.map((q) => q.uid)))}>
              {open.size ? "Recolher todas" : "Abrir todas"}
            </button>
          )}
        </div>
        <p className="muted text-xs">A IA responde cada pergunta para cada conteúdo enviado, nesta ordem, citando o trecho de onde tirou a resposta.</p>

        {qs.length === 0 ? (
          <div className="grid justify-items-start gap-2 rounded-lg border border-dashed border-[var(--border)] p-4 text-sm">
            <p className="font-semibold">Nenhuma pergunta ainda</p>
            <p className="muted">Comece pelo que você mais precisa saber de cada conteúdo, por exemplo “Qual é a empresa contratada?”.</p>
            <button type="button" className="btn btn-primary" onClick={() => add()}>
              <IconPlus /> Adicionar a primeira pergunta
            </button>
          </div>
        ) : (
          <ol className="grid gap-2">
            {qs.map((q, i) => {
              const isOpen = open.has(q.uid);
              const depth = q.chains.length === 1 ? q.chains[0].length : 1;
              const conds = q.chains.map((c) => c.map((x) => describeCond(x, titles)).join(" e ")).filter(Boolean);
              const badge = DIFF_BADGE[diffByKey.get(q.key) ?? ""];
              const candidates = qs.slice(0, i).filter((c) => canDriveCondition(c.schema));
              const headId = `${q.uid}-head`;
              return (
                <li key={q.uid} className="question" style={{ marginLeft: `calc(var(--indent) * ${Math.min(depth, 3)})` }} data-open={isOpen || undefined}>
                  <div className="flex items-start gap-2 p-2">
                    <button type="button" id={headId} className="question-head" aria-expanded={isOpen} aria-controls={`${q.uid}-body`} onClick={() => toggle(q.uid)}>
                      <IconChevron className="question-chevron mt-0.5 shrink-0" />
                      <span className="muted w-5 shrink-0 text-right text-sm tabular-nums">{i + 1}</span>
                      <span className="grid min-w-0 gap-0.5 text-left">
                        <span className="text-sm font-semibold">{titleOf(q)}</span>
                        {q.schema.description && q.schema.title ? <span className="muted line-clamp-2 text-xs">{q.schema.description as string}</span> : null}
                        <span className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          <Badge>{KIND_LABEL[kindOf(q.schema)]}</Badge>
                          {conds.length > 0 && (
                            <span className="muted inline-flex items-start gap-1 text-xs">
                              <IconBranch width={13} height={13} className="mt-px shrink-0" />
                              só quando {conds.join("; ou ")}
                            </span>
                          )}
                          {q.schema["x-critical"] === true && <Badge>conferida duas vezes</Badge>}
                          {badge && <Badge tone={badge[0]}>{badge[1]}</Badge>}
                        </span>
                      </span>
                    </button>
                    <div className="flex shrink-0 flex-col gap-1 sm:flex-row">
                      <IconButton label={`Mover “${titleOf(q)}” para cima`} onClick={() => move(i, -1)} disabled={!canMove(i, -1)}>
                        <IconUp />
                      </IconButton>
                      <IconButton label={`Mover “${titleOf(q)}” para baixo`} onClick={() => move(i, 1)} disabled={!canMove(i, 1)}>
                        <IconDown />
                      </IconButton>
                      <IconButton label={`Duplicar “${titleOf(q)}”`} onClick={() => duplicate(i)}>
                        <IconCopy />
                      </IconButton>
                      <IconButton label={`Excluir “${titleOf(q)}”`} onClick={() => remove(i)} danger>
                        <IconTrash />
                      </IconButton>
                    </div>
                  </div>
                  {isOpen && (
                    <div id={`${q.uid}-body`} role="region" aria-labelledby={headId}>
                      <QuestionEditor
                        question={q}
                        isNew={!savedKeys.has(q.key)}
                        candidates={candidates}
                        titles={titles}
                        otherKeys={qs.filter((x) => x.uid !== q.uid).map((x) => x.key)}
                        onChange={(nq) => update(i, nq)}
                      />
                      <div className="flex justify-end gap-2 border-t border-[var(--border)] p-2">
                        <button type="button" className="btn btn-sm" onClick={() => add(i)}>
                          <IconPlus /> Nova pergunta abaixo
                        </button>
                        <button type="button" className="btn btn-sm" onClick={() => toggle(q.uid)}>
                          Concluir
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
        )}
        {qs.length > 0 && (
          <div>
            <button type="button" className="btn" onClick={() => add()}>
              <IconPlus /> Adicionar pergunta
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
