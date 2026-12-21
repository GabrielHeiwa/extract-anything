"use client";
import { useState } from "react";
import { ErrorBox } from "@/components/ui";
import { normalizarRepo, repoGithubValido } from "@/lib/connections/github-repo";

/** Situação das issues que a fonte traz do GitHub. */
export type IssueState = "open" | "closed" | "all";

export interface ConnectionDraft {
  nome: string;
  config: { repo: string; labels: string[]; estado: IssueState };
  agenda_min: number;
}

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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[] | undefined>();

  const repoLimpo = normalizarRepo(repo);
  const repoInvalido = repoLimpo !== "" && !repoGithubValido(repoLimpo);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setProblems(undefined);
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
              className="input aria-[invalid=true]:border-[var(--fault-text)]"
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
