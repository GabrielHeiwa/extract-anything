"use client";
import { useId, useRef, useState } from "react";
import { ErrorBox } from "@/components/ui";
import { formatarEscopo, lerEscopo, type Escopo, type RegraDeEscopo } from "@/lib/connections/escopo";
import { normalizarRepo, repoGithubValido } from "@/lib/connections/github-repo";

/** Situação das issues que a fonte traz do GitHub. */
export type IssueState = "open" | "closed" | "all";

export interface ConnectionDraft {
  nome: string;
  config: { repo: string; labels: string[]; estado: IssueState };
  agenda_min: number;
  escopo_padrao: Escopo;
  regras_escopo: RegraDeEscopo[];
}

interface RegraEmEdicao {
  id: number;
  label: string;
  escopo: string;
}

const regraEmEdicao = (r: RegraDeEscopo | undefined, id: number): RegraEmEdicao => ({
  id,
  label: r?.label ?? "",
  escopo: r ? formatarEscopo(r.escopo) : "",
});

export const AGENDA_OPCOES = [
  { min: 15, label: "a cada 15 min" },
  { min: 30, label: "a cada 30 min" },
  { min: 60, label: "a cada 1 h" },
  { min: 360, label: "a cada 6 h" },
  { min: 1440, label: "uma vez por dia" },
];

export function agendaLabel(min: number) {
  const opcao = AGENDA_OPCOES.find((o) => o.min === min);
  if (opcao) return opcao.label;
  return min % 60 === 0 ? `a cada ${min / 60} h` : `a cada ${min} min`;
}

/** Formulário de criar ou editar uma fonte do GitHub Issues. Não pede token: ele fica no servidor. */
export function ConnectionForm({
  initial,
  onSubmit,
  onCancel,
}: {
  initial?: ConnectionDraft;
  onSubmit: (draft: ConnectionDraft) => Promise<void>;
  onCancel: () => void;
}) {
  const [nome, setNome] = useState(initial?.nome ?? "");
  const [repo, setRepo] = useState(initial?.config.repo ?? "");
  const [labels, setLabels] = useState(initial?.config.labels.join(", ") ?? "");
  const [estado, setEstado] = useState<IssueState>(initial?.config.estado ?? "open");
  const [agenda, setAgenda] = useState(initial?.agenda_min ?? 60);
  const [escopoPadrao, setEscopoPadrao] = useState(formatarEscopo(initial?.escopo_padrao));
  const [regras, setRegras] = useState<RegraEmEdicao[]>(() => (initial?.regras_escopo ?? []).map(regraEmEdicao));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[] | undefined>();
  const uid = useId();
  const proximaRegra = useRef(regras.length);

  const repoLimpo = normalizarRepo(repo);
  const repoInvalido = repoLimpo !== "" && !repoGithubValido(repoLimpo);
  const padrao = lerEscopo(escopoPadrao, "Escopo padrão");
  const regrasLidas = regras.map((r, i) => ({ ...r, lido: lerEscopo(r.escopo, `Regra ${i + 1}`) }));
  const problemasDoEscopo = [
    ...padrao.problemas,
    ...regrasLidas.flatMap((r, i) => [
      ...(!r.label.trim() ? [`Regra ${i + 1}: informe o rótulo`] : []),
      ...(!r.escopo.trim() ? [`Regra ${i + 1}: informe o escopo, como cliente=acme`] : []),
      ...r.lido.problemas,
    ]),
  ];

  const mudarRegra = (id: number, campo: "label" | "escopo", valor: string) =>
    setRegras((rs) => rs.map((r) => (r.id === id ? { ...r, [campo]: valor } : r)));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setProblems(undefined);
    if (problemasDoEscopo.length) {
      setError("Confira o escopo antes de salvar.");
      setProblems(problemasDoEscopo);
      return;
    }
    setBusy(true);
    try {
      await onSubmit({
        nome: nome.trim(),
        config: {
          repo: repoLimpo,
          labels: labels
            .split(",")
            .map((l) => l.trim())
            .filter(Boolean),
          estado,
        },
        agenda_min: agenda,
        escopo_padrao: padrao.escopo,
        regras_escopo: regrasLidas.map((r) => ({ label: r.label.trim(), escopo: r.lido.escopo })),
      });
    } catch (err) {
      setError((err as Error).message);
      setProblems((err as Error & { problems?: string[] }).problems);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-3 text-sm" aria-label={initial ? "Editar fonte" : "Nova fonte"}>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid content-start gap-1">
          Nome
          <input className="input" required value={nome} onChange={(e) => setNome(e.target.value)} placeholder="Issues do suporte" />
        </label>
        <div className="grid content-start gap-1">
          <label className="grid gap-1">
            Repositório do GitHub
            <input
              className="input min-w-0 placeholder:text-[var(--muted)] aria-[invalid=true]:border-[var(--fault-text)]"
              required
              value={repo}
              onChange={(e) => setRepo(e.target.value)}
              placeholder="empresa/repositorio"
              aria-invalid={repoInvalido}
              aria-describedby="repo-ajuda"
              autoCapitalize="off"
              spellCheck={false}
            />
          </label>
          <span id="repo-ajuda" className={`text-xs ${repoInvalido ? "text-fault" : "muted"}`}>
            {repoInvalido ? "Use o formato dono/repositório, como empresa/suporte." : "Dono e nome, como aparecem no endereço do GitHub."}
          </span>
        </div>
        <div className="grid content-start gap-1">
          <label className="grid gap-1">
            Rótulos (opcional)
            <input className="input" value={labels} onChange={(e) => setLabels(e.target.value)} placeholder="bug, cliente" aria-describedby="labels-ajuda" />
          </label>
          <span id="labels-ajuda" className="muted text-xs">
            Separe por vírgula. Vazio traz as issues de qualquer rótulo.
          </span>
        </div>
        <div className="grid gap-3 grid-cols-2">
          <label className="grid content-start gap-1">
            Issues
            <select className="input" value={estado} onChange={(e) => setEstado(e.target.value as IssueState)}>
              <option value="open">abertas</option>
              <option value="closed">fechadas</option>
              <option value="all">todas</option>
            </select>
          </label>
          <label className="grid content-start gap-1">
            Coletar
            <select className="input" value={agenda} onChange={(e) => setAgenda(Number(e.target.value))}>
              {!AGENDA_OPCOES.some((o) => o.min === agenda) && <option value={agenda}>{agendaLabel(agenda)}</option>}
              {AGENDA_OPCOES.map((o) => (
                <option key={o.min} value={o.min}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      <fieldset className="grid min-w-0 gap-3 border-t pt-3 [overflow-wrap:anywhere]" style={{ borderColor: "var(--border)" }} aria-describedby={`${uid}-escopo`}>
        <legend className="float-left mb-1 w-full font-semibold">Escopo dos itens</legend>
        <p id={`${uid}-escopo`} className="muted -mt-2 max-w-2xl text-xs">
          O escopo identifica a quem o item pertence. Cada rótulo substitui apenas os valores que define.
          Se as regras discordarem ou faltar escopo, o item fica fora do CSV até você decidir.
          {initial && " Ao salvar, as regras também se aplicam aos itens pendentes. Os demais mantêm o escopo."}
        </p>
        <div className="grid content-start gap-1 sm:max-w-md">
          <label className="grid gap-1">
            Escopo padrão (opcional)
            <input
              className="input min-w-0 placeholder:text-[var(--muted)] aria-[invalid=true]:border-[var(--fault-text)]"
              value={escopoPadrao}
              onChange={(e) => setEscopoPadrao(e.target.value)}
              placeholder="projeto=demo"
              aria-invalid={padrao.problemas.length > 0}
              aria-describedby={`${uid}-padrao`}
              autoCapitalize="off"
              spellCheck={false}
            />
          </label>
          <span id={`${uid}-padrao`} className={`text-xs ${padrao.problemas.length ? "text-fault" : "muted"}`}>
            {padrao.problemas[0] ?? "Pares chave=valor separados por vírgula. Vale para todo item da fonte."}
          </span>
        </div>

        <div className="grid gap-2">
          <div className="text-sm">Regras por rótulo</div>
          {regras.length === 0 && (
            <p className="muted text-xs">
              {Object.keys(padrao.escopo).length
                ? "Sem regras, vale o padrão da fonte."
                : "Sem padrão ou regras, cada item vai precisar de uma decisão."}
            </p>
          )}
          {regrasLidas.map((r, i) => (
            <div key={r.id} className="grid gap-2 max-sm:mb-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto] sm:items-start">
              <label className="grid gap-1">
                <span className="muted text-xs">Se o item tiver o rótulo</span>
                <input
                  className="input min-w-0 placeholder:text-[var(--muted)]"
                  value={r.label}
                  onChange={(e) => mudarRegra(r.id, "label", e.target.value)}
                  placeholder="cliente:acme"
                  aria-label={`Se o item tiver o rótulo (regra ${i + 1})`}
                  autoCapitalize="off"
                  spellCheck={false}
                />
              </label>
              <label className="grid gap-1">
                <span className="muted text-xs">o escopo é</span>
                <input
                  className="input min-w-0 placeholder:text-[var(--muted)] aria-[invalid=true]:border-[var(--fault-text)]"
                  value={r.escopo}
                  onChange={(e) => mudarRegra(r.id, "escopo", e.target.value)}
                  placeholder="cliente=acme"
                  aria-label={`o escopo é (regra ${i + 1})`}
                  aria-invalid={r.lido.problemas.length > 0}
                  autoCapitalize="off"
                  spellCheck={false}
                />
                {r.lido.problemas[0] && <span className="text-xs text-fault">{r.lido.problemas[0].replace(/^Regra \d+: /, "")}</span>}
              </label>
              <button
                type="button"
                className="btn justify-self-start sm:mt-5"
                onClick={() => setRegras((rs) => rs.filter((x) => x.id !== r.id))}
                aria-label={`Remover a regra ${i + 1}`}
              >
                Remover
              </button>
            </div>
          ))}
          <div>
            <button type="button" className="btn" onClick={() => {
                const nova = regraEmEdicao(undefined, proximaRegra.current++);
                setRegras((rs) => [...rs, nova]);
              }}>
              Adicionar regra
            </button>
          </div>
        </div>
      </fieldset>

      <p className="muted text-xs">O acesso ao GitHub usa o token configurado no servidor. Ele nunca é pedido nem mostrado nesta tela.</p>
      <ErrorBox message={error} problems={problems} />
      <div className="flex flex-wrap gap-2">
        <button className="btn btn-primary" disabled={busy || !nome.trim() || !repoLimpo || repoInvalido}>
          {busy ? "Salvando…" : initial ? "Salvar alterações" : "Conectar fonte"}
        </button>
        <button type="button" className="btn" onClick={onCancel} disabled={busy}>
          Cancelar
        </button>
      </div>
    </form>
  );
}
