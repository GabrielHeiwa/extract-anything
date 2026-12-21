"use client";
import type { ItemSemEscopo as PendingItem } from "@/lib/connections/types";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Fragment, useEffect, useState, useSyncExternalStore } from "react";
import { ConnectionForm, agendaLabel, type ConnectionDraft, type IssueState } from "@/components/connection-form";
import { api, useJson } from "@/components/hooks";
import { Badge, Card, ErrorBox, formatDate, type Tone } from "@/components/ui";
import { formatarEscopo, lerEscopo, type Escopo, type RegraDeEscopo } from "@/lib/connections/escopo";

type ConnectionState = "ativa" | "na_fila" | "pausada" | "coletando" | "erro";

interface Collection {
  id: string;
  inicio: string;
  fim: string | null;
  ok: boolean | null;
  novos: number;
  atualizados: number;
  iguais: number;
  erro: string | null;
}

interface ConnectionRow {
  id: string;
  tipo: "github-issues";
  nome: string;
  config: { repo: string; labels: string[]; estado: IssueState };
  agenda_min: number;
  estado: ConnectionState;
  proxima_coleta: string | null;
  ultima_coleta: Collection | null;
  itens_total: number;
  escopo_padrao: Escopo;
  regras_escopo: RegraDeEscopo[];
  sem_escopo: number;
}

const ESTADO: Record<ConnectionState, [Tone, string]> = {
  ativa: ["green", "ativa"],
  na_fila: ["blue", "na fila"],
  pausada: ["gray", "pausada"],
  coletando: ["blue", "coletando"],
  erro: ["red", "erro"],
};

const ISSUES: Record<IssueState, string> = { open: "abertas", closed: "fechadas", all: "todas" };

/** "há 12 min", "em 3 h"; acima de um dia, a data. */
function quando(iso: string | null | undefined) {
  if (!iso) return "—";
  const diff = Date.now() - new Date(iso).getTime();
  const min = Math.round(Math.abs(diff) / 60000);
  const futuro = diff < 0;
  if (min < 1) return futuro ? "em instantes" : "agora há pouco";
  if (min < 60) return futuro ? `em ${min} min` : `há ${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return futuro ? `em ${h} h` : `há ${h} h`;
  return formatDate(iso);
}

function duracao(c: Collection) {
  if (!c.fim) return null;
  const s = Math.max(0, Math.round((new Date(c.fim).getTime() - new Date(c.inicio).getTime()) / 1000));
  return s < 60 ? `${s} s` : `${Math.round(s / 60)} min`;
}

/** Monta só um dos dois layouts (tabela ou fichas), para o histórico não ser buscado em dobro. */
const LARGO = "(min-width: 768px)";
function useLargo() {
  return useSyncExternalStore(
    (onChange) => {
      const mq = window.matchMedia(LARGO);
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    },
    () => window.matchMedia(LARGO).matches,
    () => true,
  );
}

function EstadoBadge({ estado }: { estado: ConnectionState }) {
  const [tone, label] = ESTADO[estado] ?? ["gray", estado];
  return <Badge tone={tone}>{label}</Badge>;
}

function Origem({ c }: { c: ConnectionRow }) {
  return (
    <div className="muted text-xs">
      GitHub Issues · {c.config.repo} · {ISSUES[c.config.estado]}
      {c.config.labels.length ? ` · rótulos: ${c.config.labels.join(", ")}` : ""}
    </div>
  );
}

/** Resumo do escopo da fonte e, se houver, quantos itens esperam uma decisão. */
function EscopoResumo({ c }: { c: ConnectionRow }) {
  const padrao = formatarEscopo(c.escopo_padrao);
  const regras = c.regras_escopo.length;
  return (
    <div className="mt-1 grid justify-items-start gap-1 text-xs [overflow-wrap:anywhere]">
      <span className="muted">
        Escopo: {padrao || "sem padrão"}
        {regras ? ` · ${regras} ${regras === 1 ? "regra" : "regras"} por rótulo` : ""}
      </span>
      {c.sem_escopo > 0 && (
        <a href="#precisam-de-escopo" className="inline-flex min-h-6 items-center rounded-full focus-visible:outline-2">
          <Badge tone="yellow">
            {c.sem_escopo} {c.sem_escopo === 1 ? "precisa" : "precisam"} de escopo
          </Badge>
        </a>
      )}
    </div>
  );
}

/** Uma decisão de escopo: o campo e o botão de um item pendente. */
function DecidirEscopo({ item, onDecidido }: { item: PendingItem; onDecidido: (msg: string) => Promise<void> }) {
  const [texto, setTexto] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lido = lerEscopo(texto, "Escopo");
  const fieldId = `escopo-${item.source_id}`;
  const vazio = !Object.keys(lido.escopo).length;
  const aviso = error ?? (texto.trim() ? lido.problemas[0] ?? (vazio ? "Informe um par chave=valor." : null) : null);

  async function aplicar(e: React.FormEvent) {
    e.preventDefault();
    if (vazio || lido.problemas.length) {
      setError(lido.problemas[0] ?? "Escreva o escopo, como cliente=acme.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api(`/api/sources/${item.source_id}`, "POST", { action: "scope", escopo: lido.escopo });
      await onDecidido(`Escopo aplicado a “${item.titulo}”. O item pode entrar no CSV após a extração.`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={aplicar} className="grid gap-1" aria-label={`Decidir o escopo de ${item.titulo}`}>
      <div className="flex flex-wrap gap-2">
        <label htmlFor={fieldId} className="sr-only">
          Escopo de {item.titulo}
        </label>
        <input
          id={fieldId}
          className="input min-w-0 placeholder:text-[var(--muted)] flex-1 basis-36 aria-[invalid=true]:border-[var(--fault-text)]"
          value={texto}
          onChange={(e) => {
            setTexto(e.target.value);
            setError(null);
          }}
          placeholder="cliente=acme"
          aria-invalid={Boolean(aviso)}
          aria-describedby={aviso ? `${fieldId}-aviso` : undefined}
          autoCapitalize="off"
          spellCheck={false}
        />
        <button className="btn btn-primary whitespace-nowrap" disabled={busy || vazio || !!lido.problemas.length}>
          {busy ? "Aplicando…" : "Aplicar escopo"}
        </button>
      </div>
      {aviso && (
        <span id={`${fieldId}-aviso`} className="text-xs text-fault">
          {aviso}
        </span>
      )}
    </form>
  );
}

function ItemPendente({ item, projectId, compacto }: { item: PendingItem; projectId: string; compacto?: boolean }) {
  return (
    <div className="min-w-0">
      <Link href={`/projects/${projectId}/sources/${item.source_id}`} className="font-medium underline-offset-2 hover:underline">
        {item.titulo}
      </Link>
      <div className="muted text-xs">
        {item.conexao_nome ?? "fonte removida"}
        {item.tags.length ? ` · rótulos: ${item.tags.join(", ")}` : " · sem rótulos"}
        {compacto ? ` · coletado ${formatDate(item.coletado_em)}` : ""}
      </div>
    </div>
  );
}

/** Itens que ficaram sem escopo: fora da exportação até alguém decidir aqui. */
function PrecisamDeEscopo({ projectId, largo, onDecidido }: { projectId: string; largo: boolean; onDecidido: () => Promise<void> }) {
  const { data, error, reload } = useJson<PendingItem[]>(`/api/projects/${projectId}/pending-scope`, 5000);
  const [notice, setNotice] = useState<string | null>(null);
  const carregou = !!data?.length;
  useEffect(() => {
    if (carregou && location.hash === "#precisam-de-escopo") {
      document.getElementById("precisam-de-escopo")?.scrollIntoView();
    }
  }, [carregou, largo]);
  const decidido = async (msg: string) => {
    setNotice(msg);
    await Promise.all([reload(), onDecidido()]);
  };
  if (error && !data) return <ErrorBox message={`Não foi possível carregar os itens sem escopo: ${error}`} />;
  if (!data || (!data.length && !notice)) return null;

  return (
    <section id="precisam-de-escopo" className="min-w-0 scroll-mt-4 [overflow-wrap:anywhere]">
      <Card
        title={
          <span className="flex flex-wrap items-center gap-2">
            Precisam de escopo
            {data.length > 0 && <Badge tone="yellow">{data.length}</Badge>}
          </span>
        }
      >
        <p className="muted mb-4 max-w-2xl text-sm">
          Estes itens ficam fora do CSV até você definir o escopo. Use pares como cliente=acme, projeto=demo.
        </p>
        {notice && (
          <p role="status" className="mb-4 text-sm text-ok">
            {notice}
          </p>
        )}
        {data.length === 0 ? (
          <p className="muted text-sm">Nenhum item esperando escopo.</p>
        ) : largo ? (
          <div className="overflow-x-auto">
            <table className="grid-table">
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Por que ficou sem escopo</th>
                  <th>Coletado</th>
                  <th className="w-[22rem]">Decidir escopo</th>
                </tr>
              </thead>
              <tbody>
                {data.map((item) => (
                  <tr key={item.source_id}>
                    <td className="max-w-xs">
                      <ItemPendente item={item} projectId={projectId} />
                    </td>
                    <td className="max-w-sm text-sm">{item.motivo}</td>
                    <td className="muted whitespace-nowrap text-xs">{formatDate(item.coletado_em)}</td>
                    <td>
                      <DecidirEscopo item={item} onDecidido={decidido} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <ul className="grid gap-3">
            {data.map((item) => (
              <li key={item.source_id} className="panel grid gap-2 p-3">
                <ItemPendente item={item} projectId={projectId} compacto />
                <p className="text-sm">{item.motivo}</p>
                <DecidirEscopo item={item} onDecidido={decidido} />
              </li>
            ))}
          </ul>
        )}
      </Card>
    </section>
  );
}

function UltimaColeta({ c }: { c: ConnectionRow }) {
  const u = c.ultima_coleta;
  if (c.estado === "coletando") return <span className="muted text-xs">coletando agora…</span>;
  if (!u) return <span className="muted text-xs">ainda não coletou</span>;
  return (
    <span title={formatDate(u.fim ?? u.inicio)}>
      {quando(u.fim ?? u.inicio)}
      {duracao(u) && <span className="muted text-xs"> · {duracao(u)}</span>}
    </span>
  );
}

function ItensNovos({ c }: { c: ConnectionRow }) {
  const u = c.estado === "coletando" ? null : c.ultima_coleta;
  return (
    <div>
      <span className={u?.novos ? "font-semibold" : "muted"}>{u ? `${u.novos} novo(s)` : "—"}</span>
      <div className="muted text-xs">
        {u ? `${u.atualizados} atualizado(s) · ` : ""}
        {c.itens_total} no total
      </div>
    </div>
  );
}

function Agenda({ c }: { c: ConnectionRow }) {
  return (
    <div>
      {agendaLabel(c.agenda_min)}
      <div className="muted text-xs" title={c.proxima_coleta ? formatDate(c.proxima_coleta) : undefined}>
        {c.estado === "pausada" ? "sem próxima coleta" : c.proxima_coleta ? `próxima ${quando(c.proxima_coleta)}` : ""}
      </div>
    </div>
  );
}

function Erro({ c }: { c: ConnectionRow }) {
  const erro = c.ultima_coleta && !c.ultima_coleta.ok ? c.ultima_coleta.erro : null;
  if (!erro) return null;
  return <div className="mt-1 text-xs text-fault">{erro}</div>;
}

function Resultado({ r }: { r: Collection }) {
  return !r.fim ? <Badge tone="blue">coletando</Badge> : r.ok ? <Badge tone="green">ok</Badge> : <Badge tone="red">erro</Badge>;
}

function Historico({ connectionId, compacto = false }: { connectionId: string; compacto?: boolean }) {
  const { data, error, loading } = useJson<Collection[]>(`/api/connections/${connectionId}/runs?limit=10`, 5000);
  if (error) return <ErrorBox message={`Não foi possível carregar o histórico: ${error}`} />;
  if (loading && !data) return <p className="muted text-xs">Carregando histórico…</p>;
  if (!data?.length) return <p className="muted text-xs">Nenhuma coleta registrada ainda.</p>;
  if (compacto)
    return (
      <ul className="grid text-sm" aria-label="Histórico de coletas">
        {data.map((r) => (
          <li key={r.id} className="grid gap-1 border-t py-2" style={{ borderColor: "var(--border)" }}>
            <div className="flex items-center justify-between gap-2">
              <span>
                {formatDate(r.inicio)}
                {duracao(r) && <span className="muted text-xs"> · {duracao(r)}</span>}
              </span>
              <Resultado r={r} />
            </div>
            <div className="muted text-xs">
              {r.novos} novo(s) · {r.atualizados} atualizado(s) · {r.iguais} igual(is)
            </div>
            {r.erro && <div className="text-xs text-fault">{r.erro}</div>}
          </li>
        ))}
      </ul>
    );
  return (
    <div className="overflow-x-auto">
      <table className="grid-table">
        <thead>
          <tr>
            <th>Coleta</th>
            <th>Resultado</th>
            <th>Novos</th>
            <th>Atualizados</th>
            <th>Iguais</th>
          </tr>
        </thead>
        <tbody>
          {data.map((r) => (
            <tr key={r.id}>
              <td className="whitespace-nowrap">
                {formatDate(r.inicio)}
                {duracao(r) && <span className="muted text-xs"> · {duracao(r)}</span>}
              </td>
              <td>
                <Resultado r={r} />
                {r.erro && <div className="mt-1 text-xs text-fault">{r.erro}</div>}
              </td>
              <td>{r.novos}</td>
              <td>{r.atualizados}</td>
              <td className="muted">{r.iguais}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function ConnectionsPage() {
  const { id } = useParams<{ id: string }>();
  const { data: connections, error: loadError, loading, reload } = useJson<ConnectionRow[]>(`/api/projects/${id}/connections`, 3000);
  const [editing, setEditing] = useState<string | "nova" | null>(null);
  const [history, setHistory] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const largo = useLargo();

  async function act(cid: string, fn: () => Promise<string>) {
    setBusy(cid);
    setError(null);
    setNotice(null);
    try {
      setNotice(await fn());
      await reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const coletar = (c: ConnectionRow) =>
    act(c.id, async () => {
      await api(`/api/connections/${c.id}/collect`, "POST");
      return `Coleta de “${c.nome}” iniciada.`;
    });

  const pausar = (c: ConnectionRow) =>
    act(c.id, async () => {
      const pausada = c.estado !== "pausada";
      await api(`/api/connections/${c.id}`, "PATCH", { pausada });
      return pausada ? `“${c.nome}” pausada. Nada será coletado até você retomar.` : `“${c.nome}” retomada.`;
    });

  async function salvar(draft: ConnectionDraft) {
    const nova = editing === "nova";
    if (nova) await api(`/api/projects/${id}/connections`, "POST", { tipo: "github-issues", ...draft });
    else await api(`/api/connections/${editing}`, "PATCH", draft);
    setEditing(null);
    setError(null);
    setNotice(nova ? `“${draft.nome}” conectada. A primeira coleta entra na fila.` : `“${draft.nome}” atualizada.`);
    await reload();
  }

  const list = connections ?? [];
  const editingRow = list.find((c) => c.id === editing);
  const comErro = list.filter((c) => c.estado === "erro").length;
  const pausadas = list.filter((c) => c.estado === "pausada").length;

  const acoes = (c: ConnectionRow) => (
    <>
      <button
        className="btn"
        onClick={() => coletar(c)}
        disabled={busy === c.id || c.estado === "coletando" || c.estado === "pausada"}
        title={c.estado === "pausada" ? "Retome a fonte para coletar" : undefined}
      >
        {c.estado === "coletando" ? "Coletando…" : "Coletar agora"}
      </button>
      <button className="btn" onClick={() => pausar(c)} disabled={busy === c.id}>
        {c.estado === "pausada" ? "Retomar" : "Pausar"}
      </button>
      <button className="btn" onClick={() => setEditing(c.id)} disabled={editing !== null}>
        Editar
      </button>
    </>
  );

  const verHistorico = (c: ConnectionRow) => (
    <button
      className="muted mt-1 text-xs underline-offset-2 hover:text-[var(--text)] hover:underline"
      aria-expanded={history === c.id}
      onClick={() => setHistory(history === c.id ? null : c.id)}
    >
      {history === c.id ? "Fechar histórico" : "Ver histórico de coletas"}
    </button>
  );

  return (
    <div className="grid min-w-0 grid-cols-1 gap-5">
      <Card
        title={
          <span>
            Fontes conectadas{" "}
            <span className="muted text-sm font-normal">
              {list.length} no total
              {comErro ? ` · ${comErro} com erro` : ""}
              {pausadas ? ` · ${pausadas} pausada(s)` : ""}
            </span>
          </span>
        }
        actions={
          editing === null && list.length > 0 ? (
            <button className="btn btn-primary shrink-0 whitespace-nowrap" onClick={() => setEditing("nova")}>
              Nova fonte
            </button>
          ) : null
        }
      >
        <p className="muted mb-4 max-w-2xl text-sm">
          Cada fonte é coletada sozinha, na agenda dela. Os itens novos entram como conteúdos do projeto e passam pelo questionário ativo;
          itens já coletados e sem mudança não são repetidos.
        </p>

        {editing !== null && (editing === "nova" || editingRow) && (
          <div className="panel mb-4 p-4">
            <h3 className="mb-3 font-semibold">{editing === "nova" ? "Nova fonte: GitHub Issues" : `Editar “${editingRow?.nome}”`}</h3>
            <ConnectionForm
              key={editing}
              initial={
                editingRow
                  ? {
                      nome: editingRow.nome,
                      config: editingRow.config,
                      agenda_min: editingRow.agenda_min,
                      escopo_padrao: editingRow.escopo_padrao,
                      regras_escopo: editingRow.regras_escopo,
                    }
                  : undefined
              }
              onSubmit={salvar}
              onCancel={() => setEditing(null)}
            />
          </div>
        )}

        <div className="mb-4 grid gap-2 empty:hidden">
          <ErrorBox message={error} />
          {notice && (
            <p role="status" className="text-sm text-ok">
              {notice}
            </p>
          )}
        </div>

        {loadError && !connections && <ErrorBox message={`Não foi possível carregar as fontes: ${loadError}`} />}
        {loading && !connections && !loadError && <p className="muted text-sm">Carregando fontes…</p>}

        {connections && list.length === 0 && editing === null && (
          <div className="panel flex flex-col items-start gap-3 border-dashed p-6">
            <div>
              <div className="font-semibold">Nenhuma fonte conectada</div>
              <p className="muted text-sm">Conecte um repositório do GitHub para trazer as issues como conteúdos, sem enviar nada à mão.</p>
            </div>
            <button className="btn btn-primary" onClick={() => setEditing("nova")}>
              Conectar GitHub Issues
            </button>
          </div>
        )}

        {list.length > 0 &&
          (largo ? (
            /* Computador: tabela densa, como a de Conteúdos. */
            <div className="overflow-x-auto">
              <table className="grid-table">
                <thead>
                  <tr>
                    <th>Fonte</th>
                    <th>Estado</th>
                    <th>Última coleta</th>
                    <th>Itens novos</th>
                    <th>Agenda</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {list.map((c) => (
                    <Fragment key={c.id}>
                      <tr>
                        <td className="max-w-sm">
                          <div className="font-medium">{c.nome}</div>
                          <Origem c={c} />
                          <EscopoResumo c={c} />
                          <Erro c={c} />
                          {verHistorico(c)}
                        </td>
                        <td>
                          <EstadoBadge estado={c.estado} />
                        </td>
                        <td className="whitespace-nowrap">
                          <UltimaColeta c={c} />
                        </td>
                        <td className="whitespace-nowrap">
                          <ItensNovos c={c} />
                        </td>
                        <td className="whitespace-nowrap">
                          <Agenda c={c} />
                        </td>
                        <td>
                          <div className="flex justify-end gap-1 whitespace-nowrap">{acoes(c)}</div>
                        </td>
                      </tr>
                      {history === c.id && (
                        <tr>
                          <td colSpan={6} className="pb-4">
                            <Historico connectionId={c.id} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            /* Celular: uma ficha por fonte, sem rolagem lateral. */
            <ul className="grid gap-3">
              {list.map((c) => (
                <li key={c.id} className="panel grid gap-3 p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-medium">{c.nome}</div>
                      <Origem c={c} />
                      <EscopoResumo c={c} />
                    </div>
                    <EstadoBadge estado={c.estado} />
                  </div>
                  <Erro c={c} />
                  <dl className="grid grid-cols-2 gap-3 text-sm">
                    <div>
                      <dt className="muted text-xs">Última coleta</dt>
                      <dd>
                        <UltimaColeta c={c} />
                      </dd>
                    </div>
                    <div>
                      <dt className="muted text-xs">Itens novos</dt>
                      <dd>
                        <ItensNovos c={c} />
                      </dd>
                    </div>
                    <div className="col-span-2">
                      <dt className="muted text-xs">Agenda</dt>
                      <dd>
                        <Agenda c={c} />
                      </dd>
                    </div>
                  </dl>
                  <div className="flex flex-wrap gap-2">{acoes(c)}</div>
                  <div className="-mt-1">{verHistorico(c)}</div>
                  {history === c.id && <Historico connectionId={c.id} compacto />}
                </li>
              ))}
            </ul>
          ))}
      </Card>

      {!loading && <PrecisamDeEscopo projectId={id} largo={largo} onDecidido={reload} />}
    </div>
  );
}
