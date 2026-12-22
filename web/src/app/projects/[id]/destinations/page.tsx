"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState, useSyncExternalStore } from "react";
import { api, useJson } from "@/components/hooks";
import { MapaDePara } from "@/components/mapa-de-para";
import { Badge, Card, ErrorBox, formatDate, type Tone } from "@/components/ui";
import { TIPOS, TIPOS_DE_DESTINO, type EnviarQuando, type TipoDeDestino } from "@/lib/destinos/catalogo";
import type { ArquivosDoDestino, GrupoDoArquivo } from "@/lib/destinos/dataset";
import type { Destino, Envio, EstadoDoEnvio } from "@/lib/destinos/repo";

const ESTADO: Record<EstadoDoEnvio, [Tone, string]> = {
  na_fila: ["blue", "na fila"],
  enviado: ["green", "enviado"],
  erro: ["red", "erro"],
  sem_escopo: ["yellow", "sem escopo"],
  aguardando_mapa: ["yellow", "esperando o mapa"],
  aguardando_revisao: ["yellow", "esperando revisão"],
  bloqueado: ["red", "bloqueado"],
};

const QUANDO: Record<EnviarQuando, string> = {
  revisado: "Depois da revisão",
  concluido: "Assim que a extração terminar",
};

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

function EstadoDoDestino({ d }: { d: Destino }) {
  if (d.pausado) return <Badge>pausado</Badge>;
  if (!d.mapa_conferido) return <Badge tone="yellow">mapa a conferir</Badge>;
  return <Badge tone="green">ativo</Badge>;
}

function ResumoDosEnvios({ d }: { d: Destino }) {
  const n = (e: EstadoDoEnvio) => d.envios[e] ?? 0;
  const esperando = n("sem_escopo") + n("aguardando_mapa") + n("aguardando_revisao");
  const partes = [`${n("enviado")} enviado(s)`];
  if (n("na_fila")) partes.push(`${n("na_fila")} na fila`);
  if (esperando) partes.push(`${esperando} esperando`);
  if (n("erro") + n("bloqueado")) partes.push(`${n("erro") + n("bloqueado")} com problema`);
  return <span className="muted text-xs">{partes.join(" · ")}</span>;
}

const DO_BOOSTER = TIPOS_DE_DESTINO.filter((t) => TIPOS[t].booster);

function ajudaDoTipo(t: TipoDeDestino) {
  const b = TIPOS[t].booster;
  return b
    ? `Monta um arquivo CSV ou JSON por escopo, com as colunas do modelo “${b.nome}”, para você abrir no Booster Reports. Nada é enviado para fora.`
    : "Grava cada registro como um cartão no banco do Galileu.";
}

function NovoDestino({ projectId, onCriado, onCancel }: { projectId: string; onCriado: (d: Destino) => void; onCancel: () => void }) {
  const [tipo, setTipo] = useState<TipoDeDestino>("galileu");
  const [nome, setNome] = useState("");
  const [quando, setQuando] = useState<EnviarQuando>("revisado");
  const [busy, setBusy] = useState(false);
  const [erro, setErro] = useState<{ message: string; problems?: string[] } | null>(null);

  async function criar(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErro(null);
    try {
      onCriado(await api<Destino>(`/api/projects/${projectId}/destinations`, "POST", { tipo, nome, enviar_quando: quando }));
    } catch (err) {
      setErro({ message: (err as Error).message, problems: (err as Error & { problems?: string[] }).problems });
      setBusy(false);
    }
  }

  return (
    <form onSubmit={criar} className="panel mb-4 grid max-w-2xl gap-4 p-4" aria-label="Novo destino">
      <h3 className="font-semibold">Novo destino</h3>
      <div className="grid gap-1">
        <label htmlFor="destino-tipo" className="text-sm font-medium">
          Tipo
        </label>
        <select
          id="destino-tipo"
          className="input"
          value={tipo}
          onChange={(e) => setTipo(e.target.value as TipoDeDestino)}
          aria-describedby="destino-tipo-ajuda"
        >
          <option value="galileu">{TIPOS.galileu.titulo}</option>
          <optgroup label="Booster Reports (arquivo para baixar)">
            {DO_BOOSTER.map((t) => (
              <option key={t} value={t}>
                {TIPOS[t].booster!.nome}
              </option>
            ))}
          </optgroup>
        </select>
        <p id="destino-tipo-ajuda" className="muted text-xs">
          {ajudaDoTipo(tipo)}
        </p>
      </div>
      <div className="grid gap-1">
        <label htmlFor="destino-nome" className="text-sm font-medium">
          Nome
        </label>
        <input
          id="destino-nome"
          className="input"
          value={nome}
          onChange={(e) => setNome(e.target.value)}
          maxLength={120}
          placeholder={TIPOS[tipo].booster ? "Planilha do projeto demo" : "Cartões do projeto demo"}
        />
      </div>
      <fieldset className="grid gap-2">
        <legend className="mb-1 text-sm font-medium">Quando enviar</legend>
        {(Object.keys(QUANDO) as EnviarQuando[]).map((q) => (
          <label key={q} className="flex items-start gap-2 text-sm">
            <input type="radio" name="quando" value={q} checked={quando === q} onChange={() => setQuando(q)} className="mt-1 accent-[var(--accent)]" />
            <span>
              {QUANDO[q]}
              <span className="muted block text-xs">
                {q === "revisado"
                  ? "Espera até nenhuma resposta da execução precisar de revisão."
                  : "Envia logo que a extração termina, mesmo com respostas de confiança média ou baixa."}
              </span>
            </span>
          </label>
        ))}
      </fieldset>
      <ErrorBox message={erro?.message ?? null} problems={erro?.problems} />
      <div className="flex gap-2">
        <button className="btn btn-primary" disabled={busy || !nome.trim()}>
          {busy ? "Criando…" : "Criar destino"}
        </button>
        <button type="button" className="btn" onClick={onCancel} disabled={busy}>
          Cancelar
        </button>
      </div>
    </form>
  );
}

function Envios({ d, projectId, largo }: { d: Destino; projectId: string; largo: boolean }) {
  const { data, error, loading, reload } = useJson<Envio[]>(`/api/destinations/${d.id}/sends`, 4000);
  const [busy, setBusy] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  async function tentar(e: Envio) {
    setBusy(e.id);
    setErro(null);
    try {
      await api(`/api/destinations/${d.id}/sends`, "POST", { action: "retry", envio: e.id });
      await reload();
    } catch (err) {
      setErro((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const estado = (e: Envio) => {
    const [tone, label] = ESTADO[e.estado] ?? ["gray", e.estado];
    return <Badge tone={tone}>{label}</Badge>;
  };
  const conteudo = (e: Envio) => (
    <Link href={`/projects/${projectId}/sources/${e.conteudo_id}`} className="font-medium underline-offset-2 hover:underline [overflow-wrap:anywhere]">
      {e.conteudo}
    </Link>
  );
  const nota = (e: Envio) =>
    e.nota ? <span className={e.estado === "erro" || e.estado === "bloqueado" ? "text-fault" : e.estado === "enviado" ? "" : "muted"}>{e.nota}</span> : null;
  const acao = (e: Envio) =>
    e.estado === "erro" ? (
      <button className="btn whitespace-nowrap" onClick={() => tentar(e)} disabled={busy === e.id}>
        {busy === e.id ? "Pondo na fila…" : "Tentar de novo"}
      </button>
    ) : null;

  return (
    <Card title={`Envios para “${d.nome}”`}>
      <p className="muted mb-4 max-w-3xl text-sm">
        Uma linha por extração. Só a mais recente de cada conteúdo é enviada. Conteúdo sem escopo nunca sai: decida o escopo em Conteúdos ou
        Fontes conectadas e ele entra na fila.
      </p>
      <ErrorBox message={erro} />
      {error && !data && <ErrorBox message={`Não foi possível carregar os envios: ${error}`} />}
      {loading && !data && !error && <p className="muted text-sm">Carregando envios…</p>}
      {data && data.length === 0 && <p className="muted text-sm">Nenhum envio ainda. Quando uma extração deste projeto terminar, ela aparece aqui.</p>}
      {data && data.length > 0 &&
        (largo ? (
          <div className="overflow-x-auto">
            <table className="grid-table">
              <thead>
                <tr>
                  <th>Conteúdo</th>
                  <th>Estado</th>
                  <th>Registros</th>
                  <th>Detalhe</th>
                  <th>Atualizado</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.map((e) => (
                  <tr key={e.id}>
                    <td className="max-w-xs">{conteudo(e)}</td>
                    <td>{estado(e)}</td>
                    <td className="tabular-nums">{e.registros}</td>
                    <td className="max-w-sm text-sm">{nota(e)}</td>
                    <td className="muted whitespace-nowrap text-xs" title={e.enviado_em ? `Enviado em ${formatDate(e.enviado_em)}` : undefined}>
                      {formatDate(e.atualizado_em)}
                    </td>
                    <td className="text-right">{acao(e)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <ul className="grid gap-3">
            {data.map((e) => (
              <li key={e.id} className="panel grid gap-2 p-3 text-sm">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">{conteudo(e)}</div>
                  {estado(e)}
                </div>
                {nota(e)}
                <div className="muted text-xs">
                  {e.registros} registro(s) · {formatDate(e.atualizado_em)}
                </div>
                {acao(e)}
              </li>
            ))}
          </ul>
        ))}
    </Card>
  );
}

/** Destino do Booster: não grava em lugar nenhum, então mostra os arquivos (um por escopo) para baixar. */
function ArquivosDoBooster({ d, projectId, largo }: { d: Destino; projectId: string; largo: boolean }) {
  const url = `/api/destinations/${d.id}/dataset`;
  const { data, error, loading } = useJson<ArquivosDoDestino>(url, 8000);

  const escopo = (g: GrupoDoArquivo) => (
    <span className="grid gap-0.5">
      <span className="font-medium [overflow-wrap:anywhere]">{g.escopo}</span>
      {g.publico && !g.bloqueio && (
        <span className="muted text-xs">Público: os nomes da lista saem trocados no arquivo</span>
      )}
    </span>
  );
  const avisos = (g: GrupoDoArquivo) => {
    const partes: React.ReactNode[] = [];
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

export default function DestinationsPage() {
  const { id } = useParams<{ id: string }>();
  const { data: destinos, error: loadError, loading, reload } = useJson<Destino[]>(`/api/projects/${id}/destinations`, 5000);
  const [criando, setCriando] = useState(false);
  const [aberto, setAberto] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const largo = useLargo();

  const lista = destinos ?? [];
  const atual = lista.find((d) => d.id === aberto) ?? lista[0] ?? null;

  async function act(did: string, fn: () => Promise<string>) {
    setBusy(did);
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

  const pausar = (d: Destino) =>
    act(d.id, async () => {
      await api(`/api/destinations/${d.id}`, "PATCH", { pausado: !d.pausado });
      return d.pausado ? `“${d.nome}” retomado. As respostas prontas entram na fila.` : `“${d.nome}” pausado. Nada é enviado até você retomar.`;
    });
  const mudarQuando = (d: Destino, q: EnviarQuando) =>
    act(d.id, async () => {
      await api(`/api/destinations/${d.id}`, "PATCH", { enviar_quando: q });
      return `“${d.nome}”: ${QUANDO[q].toLowerCase()}.`;
    });
  const excluir = (d: Destino) => {
    if (!confirm(`Excluir o destino "${d.nome}" com o mapa e o registro de envios? O que já foi enviado continua no destino.`)) return;
    void act(d.id, async () => {
      await api(`/api/destinations/${d.id}`, "DELETE");
      if (aberto === d.id) setAberto(null);
      return `“${d.nome}” excluído.`;
    });
  };

  const controles = (d: Destino) => (
    <div className="flex flex-wrap items-center gap-2">
      <label htmlFor={`quando-${d.id}`} className="sr-only">
        Quando enviar para {d.nome}
      </label>
      <select
        id={`quando-${d.id}`}
        className="input w-auto"
        value={d.enviar_quando}
        onChange={(e) => mudarQuando(d, e.target.value as EnviarQuando)}
        disabled={busy === d.id}
      >
        {(Object.keys(QUANDO) as EnviarQuando[]).map((q) => (
          <option key={q} value={q}>
            {QUANDO[q]}
          </option>
        ))}
      </select>
      <button className="btn" onClick={() => pausar(d)} disabled={busy === d.id}>
        {d.pausado ? "Retomar" : "Pausar"}
      </button>
      <button className="btn btn-danger" onClick={() => excluir(d)} disabled={busy === d.id}>
        Excluir
      </button>
    </div>
  );

  return (
    <div className="grid min-w-0 grid-cols-1 gap-5">
      <Card
        title={
          <span>
            Destinos <span className="muted text-sm font-normal">{lista.length} no total</span>
          </span>
        }
        actions={
          !criando && lista.length > 0 ? (
            <button className="btn btn-primary shrink-0 whitespace-nowrap" onClick={() => setCriando(true)}>
              Novo destino
            </button>
          ) : null
        }
      >
        <p className="muted mb-4 max-w-3xl text-sm">
          Cada destino recebe as respostas pelo mapa de/para que você conferir. O sigilo e o cliente vêm do escopo do conteúdo, nunca da resposta.
          Antes de gravar no Galileu, os nomes da lista proibida são trocados no título e no resumo público; no arquivo do Booster Reports com
          escopo público, em todas as colunas do modelo (a coluna Escopo sai como o escopo do conteúdo).
        </p>

        {criando && (
          <NovoDestino
            projectId={id}
            onCancel={() => setCriando(false)}
            onCriado={async (d) => {
              setCriando(false);
              setAberto(d.id);
              setNotice(`“${d.nome}” criado. Confira o mapa de/para abaixo para começar a enviar.`);
              await reload();
            }}
          />
        )}

        <div className="mb-4 grid gap-2 empty:hidden">
          <ErrorBox message={error} />
          {notice && (
            <p role="status" className="text-ok text-sm">
              {notice}
            </p>
          )}
        </div>

        {loadError && !destinos && <ErrorBox message={`Não foi possível carregar os destinos: ${loadError}`} />}
        {loading && !destinos && !loadError && <p className="muted text-sm">Carregando destinos…</p>}

        {destinos && lista.length === 0 && !criando && (
          <div className="panel flex flex-col items-start gap-3 border-dashed p-6">
            <div>
              <div className="font-semibold">Nenhum destino</div>
              <p className="muted text-sm">Mande as respostas para o banco do Galileu ou monte a planilha de um relatório do Booster Reports, sem exportar CSV à mão.</p>
            </div>
            <button className="btn btn-primary" onClick={() => setCriando(true)}>
              Criar destino
            </button>
          </div>
        )}

        {lista.length > 0 && (
          <ul className="grid" aria-label="Destinos do projeto">
            {lista.map((d) => (
              <li
                key={d.id}
                className="grid gap-3 border-t py-3 first:border-t-0 md:grid-cols-[1fr_auto] md:items-center"
                style={{ borderColor: "var(--border)" }}
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      className="btn"
                      aria-pressed={atual?.id === d.id}
                      onClick={() => setAberto(d.id)}
                      title="Ver o mapa e os envios deste destino"
                    >
                      {d.nome}
                    </button>
                    <EstadoDoDestino d={d} />
                  </div>
                  <div className="mt-1">
                    <span className="muted text-xs">{d.tipo_titulo} · </span>
                    <ResumoDosEnvios d={d} />
                  </div>
                </div>
                {controles(d)}
              </li>
            ))}
          </ul>
        )}
      </Card>

      {atual && (
        <>
          <MapaDePara
            key={atual.id}
            destinoId={atual.id}
            onSalvo={(msg) => {
              setNotice(msg);
              void reload();
            }}
          />
          {TIPOS[atual.tipo]?.booster && <ArquivosDoBooster key={`arquivos-${atual.id}`} d={atual} projectId={id} largo={largo} />}
          <Envios key={`envios-${atual.id}`} d={atual} projectId={id} largo={largo} />
        </>
      )}
    </div>
  );
}
