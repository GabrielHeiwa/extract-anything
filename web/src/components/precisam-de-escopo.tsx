"use client";
import type { ItemSemEscopo as PendingItem } from "@/lib/connections/types";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, useJson } from "@/components/hooks";
import { Badge, Card, ErrorBox, formatDate } from "@/components/ui";
import { formatarEscopo, lerEscopo, type Escopo, type RegraDeEscopo } from "@/lib/connections/escopo";

/** Resumo do escopo da fonte e, se houver, quantos itens esperam uma decisão. */
export function EscopoResumo({ c }: { c: { escopo_padrao: Escopo; regras_escopo: RegraDeEscopo[]; sem_escopo: number } }) {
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
        {item.enviado_a_mao ? "enviado à mão" : (item.conexao_nome ?? "fonte removida")}
        {item.enviado_a_mao ? "" : item.tags.length ? ` · rótulos: ${item.tags.join(", ")}` : " · sem rótulos"}
        {compacto ? ` · recebido ${formatDate(item.coletado_em)}` : ""}
      </div>
    </div>
  );
}

/** Itens que ficaram sem escopo: fora da exportação até alguém decidir aqui. */
export function PrecisamDeEscopo({ projectId, largo, onDecidido }: { projectId: string; largo: boolean; onDecidido: () => Promise<void> }) {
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
                  <th>Recebido</th>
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
