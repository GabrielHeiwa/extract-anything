"use client";
import Link from "next/link";
import type { ReactNode } from "react";
import { useJson } from "@/components/hooks";
import { Card, ErrorBox } from "@/components/ui";
import { TIPOS } from "@/lib/destinos/catalogo";
import type { ArquivosDoDestino, GrupoDoArquivo } from "@/lib/destinos/dataset";
import type { Destino } from "@/lib/destinos/repo";

const quantos = (n: number, um: string, varios: string) => (n === 1 ? `1 ${um}` : `${n} ${varios}`);

/** Destino do Booster: não grava em lugar nenhum, então mostra os arquivos (um por escopo) para baixar. */
export function ArquivosDoBooster({ d, projectId, largo }: { d: Destino; projectId: string; largo: boolean }) {
  const url = `/api/destinations/${d.id}/dataset`;
  const { data, error, loading } = useJson<ArquivosDoDestino>(url, 8000);

  const escopo = (g: GrupoDoArquivo) => (
    <span className="grid gap-0.5">
      <span className="font-medium [overflow-wrap:anywhere]">{g.escopo}</span>
      {g.publico && !g.bloqueio && <span className="muted text-xs">Público: os nomes da lista saem trocados no arquivo</span>}
    </span>
  );
  const avisos = (g: GrupoDoArquivo) => {
    const partes: ReactNode[] = [];
    if (g.bloqueio) partes.push(<span className="text-fault">{g.bloqueio}</span>);
    if (g.excede && data)
      partes.push(
        <span className="text-warn">
          Passa de {data.limite.toLocaleString("pt-BR")} linhas: o Booster usa só as primeiras. Divida o escopo para levar tudo.
        </span>,
      );
    return partes.length ? (
      <span className="grid gap-1 text-sm">
        {partes.map((p, i) => (
          <span key={i}>{p}</span>
        ))}
      </span>
    ) : null;
  };
  const baixar = (g: GrupoDoArquivo) =>
    g.bloqueio ? null : (
      <span className="flex flex-wrap gap-2">
        {(["csv", "json"] as const).map((f) => (
          <a
            key={f}
            className="btn whitespace-nowrap"
            href={`${url}?escopo=${encodeURIComponent(g.escopo)}&formato=${f}`}
            aria-label={`Baixar ${f.toUpperCase()} do escopo ${g.escopo}`}
          >
            Baixar {f.toUpperCase()}
          </a>
        ))}
      </span>
    );
  const contagem = (g: GrupoDoArquivo) => `${g.registros} registro(s) de ${g.conteudos} conteúdo(s)`;
  const comAviso = !!data?.grupos.some((g) => g.bloqueio || g.excede);

  return (
    <Card title="Arquivos para o Booster Reports">
      <p className="muted mb-4 max-w-3xl text-sm">
        Um arquivo por escopo, montado na hora em que você baixa, com a extração mais recente de cada conteúdo já enviado. A última coluna,
        Escopo, diz de onde veio. No Booster Reports, abra o modelo “{data?.modelo.nome ?? TIPOS[d.tipo].booster?.nome}”, clique em “Usar a minha
        planilha” e escolha o arquivo: as colunas se ligam sozinhas.
      </p>
      {error && !data && <ErrorBox message={`Não foi possível montar os arquivos: ${error}`} />}
      {loading && !data && !error && <p className="muted text-sm">Montando os arquivos…</p>}
      {data && data.grupos.length === 0 && (
        <p className="muted text-sm">Nenhum arquivo ainda. Quando um envio deste destino ficar verde em Envios, o escopo dele aparece aqui.</p>
      )}
      {data && data.grupos.length > 0 &&
        (largo ? (
          <div className="overflow-x-auto">
            <table className="grid-table" aria-label="Arquivos por escopo">
              <thead>
                <tr>
                  <th>Escopo</th>
                  <th>Registros</th>
                  {comAviso && <th>Detalhe</th>}
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.grupos.map((g) => (
                  <tr key={g.escopo}>
                    <td className="max-w-xs">{escopo(g)}</td>
                    <td className="whitespace-nowrap tabular-nums">{contagem(g)}</td>
                    {comAviso && <td className="max-w-sm">{avisos(g)}</td>}
                    <td className="text-right">{baixar(g)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <ul className="grid gap-3" aria-label="Arquivos por escopo">
            {data.grupos.map((g) => (
              <li key={g.escopo} className="panel grid gap-2 p-3 text-sm">
                {escopo(g)}
                <span className="muted text-xs tabular-nums">{contagem(g)}</span>
                {avisos(g)}
                {baixar(g)}
              </li>
            ))}
          </ul>
        ))}
      {data && data.esperando > 0 && (
        <p className="text-warn mt-3 text-xs">
          {quantos(data.esperando, "conteúdo saiu do arquivo", "conteúdos saíram do arquivo")} por enquanto: a extração nova ainda não foi
          enviada (espera a revisão, está na fila ou foi bloqueada). Veja em Envios: {data.esperando === 1 ? "ele volta" : "eles voltam"} quando o
          envio ficar verde.
        </p>
      )}
      {data && data.fora > 0 && (
        <p className="text-warn mt-3 text-xs">
          {data.fora === 1 ? "1 conteúdo enviado ficou fora" : `${data.fora} conteúdos enviados ficaram fora`}: está sem escopo agora ou o mapa da
          versão dele foi apagado.{" "}
          <Link href={`/projects/${projectId}/connections#precisam-de-escopo`} className="underline underline-offset-2">
            Decidir o escopo
          </Link>
        </p>
      )}
    </Card>
  );
}
