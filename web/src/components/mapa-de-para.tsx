"use client";
import { useEffect, useMemo, useState } from "react";
import { api, useJson } from "@/components/hooks";
import { Badge, Card, ErrorBox, formatDate, type Tone } from "@/components/ui";
import { pares, validarMapa, type CampoDoDestino, type Mapa, type Motivo } from "@/lib/destinos/mapa";
import type { MapaDaVersao } from "@/lib/destinos/repo";

const MOTIVO: Record<Motivo, [Tone, string, string]> = {
  anterior: ["gray", "do mapa conferido", "O mesmo par do último mapa conferido."],
  nome: ["gray", "mesmo nome", "O campo da resposta tem o mesmo nome."],
  sinonimo: ["gray", "sinônimo", "O nome do campo da resposta é um sinônimo comum."],
  parecido: ["yellow", "nome parecido", "Palpite pelo nome: confira se é o campo certo."],
};

const iguais = (a: Mapa, b: Mapa) => JSON.stringify(a) === JSON.stringify(b);

function detalhe(d: CampoDoDestino) {
  const partes = [d.protegido ? "obrigatório, vem do escopo" : d.obrigatorio ? "obrigatório" : "opcional"];
  if (d.juntaVarios) partes.push("junta vários campos");
  if (d.tipo === "lista") partes.push("lista");
  if (d.tipo === "data") partes.push("data AAAA-MM-DD");
  if (d.tipo === "numero") partes.push("número");
  return partes.join(" · ");
}

/** Situação da linha: por que tem esse par, ou o que falta. */
function Situacao({ d, origens, fixo, motivo, mexeu }: { d: CampoDoDestino; origens: string[]; fixo: boolean; motivo?: Motivo; mexeu: boolean }) {
  if (d.protegido) return fixo ? <Badge>valor fixo</Badge> : <Badge>do escopo</Badge>;
  if (!origens.length && !fixo) return <Badge tone={d.obrigatorio ? "yellow" : "gray"}>sem par</Badge>;
  if (!origens.length) return <Badge>valor fixo</Badge>;
  if (mexeu || !motivo) return <Badge tone="blue">escolhido por você</Badge>;
  const [tone, label, title] = MOTIVO[motivo];
  return (
    <Badge tone={tone} title={title}>
      {label}
    </Badge>
  );
}

/**
 * Editor do mapa de/para de um destino na versão ativa do questionário. Começa pela sugestão (ou pelo mapa já
 * conferido); nada é enviado até uma pessoa conferir e salvar. As regras de validação são as mesmas da API.
 */
export function MapaDePara({ destinoId, onSalvo }: { destinoId: string; onSalvo: (msg: string) => void }) {
  const { data, error, loading, setData } = useJson<MapaDaVersao>(`/api/destinations/${destinoId}/map`);
  const [mapa, setMapa] = useState<Mapa | null>(null);
  const [mexidos, setMexidos] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [erro, setErro] = useState<{ message: string; problems?: string[] } | null>(null);
  const [salvou, setSalvou] = useState<string | null>(null);

  const base = data ? (data.salvo?.mapa ?? data.sugestao.mapa) : null;
  useEffect(() => {
    if (base) setMapa(base);
    setMexidos(new Set());
    // Recomeça só quando chega outro mapa do servidor (não a cada edição).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  const campos = useMemo(() => new Map((data?.campos_resposta ?? []).map((c) => [c.caminho, c])), [data]);
  const problemas = useMemo(() => (data && mapa ? validarMapa(data.campos_destino, data.campos_resposta, mapa) : []), [data, mapa]);

  if (error) return <ErrorBox message={`Não foi possível carregar o mapa: ${error}`} />;
  if (loading || !data || !mapa) return <p className="muted text-sm">Carregando o mapa…</p>;

  const sobrando = pares(data.campos_destino, data.campos_resposta, mapa).sobrando;
  const mudou = data.salvo ? !iguais(mapa, data.salvo.mapa) : true;
  const origensDe = (nome: string) => mapa.itens.find((i) => i.destino === nome)?.origens ?? [];
  const tituloDe = (caminho: string) => campos.get(caminho)?.titulo ?? caminho;

  function mudar(nome: string, fn: (m: Mapa) => Mapa) {
    setMapa((m) => (m ? fn(m) : m));
    setMexidos((s) => new Set(s).add(nome));
    setErro(null);
    setSalvou(null);
  }
  const porOrigens = (nome: string, origens: string[]) =>
    mudar(nome, (m) => ({
      ...m,
      itens: m.itens.some((i) => i.destino === nome)
        ? m.itens.map((i) => (i.destino === nome ? { ...i, origens } : i))
        : [...m.itens, { destino: nome, origens }],
    }));
  const porFixo = (nome: string, valor: string) =>
    mudar(nome, (m) => {
      const fixos = { ...m.fixos };
      if (valor) fixos[nome] = valor;
      else delete fixos[nome];
      return { ...m, fixos };
    });

  async function salvar() {
    if (!mapa) return;
    setBusy(true);
    setErro(null);
    try {
      const novo = await api<MapaDaVersao>(`/api/destinations/${destinoId}/map?versao=${data!.versao_id}`, "PUT", mapa);
      setData(novo);
      const msg = `Mapa da versão ${novo.versao} conferido. As respostas prontas dessa versão entraram na fila de envio.`;
      setSalvou(msg);
      onSalvo(msg);
    } catch (err) {
      setErro({ message: (err as Error).message, problems: (err as Error & { problems?: string[] }).problems });
    } finally {
      setBusy(false);
    }
  }

  const opcoes = (atual?: string) => (
    <>
      {data.campos_resposta.map((c) => (
        <option key={c.caminho} value={c.caminho} disabled={c.caminho !== atual && !sobrando.includes(c.caminho)}>
          {c.titulo}
        </option>
      ))}
    </>
  );

  return (
    <Card
      title={
        <span className="flex flex-wrap items-center gap-2">
          Mapa de/para · questionário v{data.versao}
          {data.salvo ? (
            <Badge tone="green" title={`Conferido em ${formatDate(data.salvo.conferido_em)}`}>
              conferido
            </Badge>
          ) : (
            <Badge tone="yellow">não conferido</Badge>
          )}
        </span>
      }
    >
      <p className="muted mb-4 max-w-3xl text-sm">
        {data.salvo
          ? `Conferido em ${formatDate(data.salvo.conferido_em)}. Mudanças aqui só valem depois de salvar.`
          : "Sugestão automática pelos nomes dos campos. Nada é enviado até alguém conferir e salvar este mapa."}{" "}
        Cada item da lista da resposta vira um registro no destino.
      </p>

      {data.sugestao.sumiram.length > 0 && !data.salvo && (
        <div role="note" className="mb-4 rounded-lg border p-3 text-sm" style={{ borderColor: "var(--border)" }}>
          <div className="text-warn font-medium">Campos do mapa anterior que não existem nesta versão</div>
          <ul className="mt-1 list-disc pl-5">
            {data.sugestao.sumiram.map((s) => (
              <li key={`${s.destino}:${s.origem}`}>
                {data.campos_destino.find((d) => d.nome === s.destino)?.titulo ?? s.destino}: <code className="text-xs">{s.origem}</code>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div role="table" aria-label="Campos do destino e de onde vêm" className="grid">
        <div role="row" className="hidden gap-3 border-b px-1 pb-2 md:grid md:grid-cols-[minmax(9rem,1fr)_minmax(14rem,1.5fr)_minmax(9rem,1fr)_9rem]" style={{ borderColor: "var(--border)" }}>
          {["Campo do destino", "Vem da resposta", "Valor fixo", "Situação"].map((h) => (
            <span key={h} role="columnheader" className="muted text-xs font-semibold uppercase tracking-[0.03em]">
              {h}
            </span>
          ))}
        </div>
        {data.campos_destino.map((d) => {
          const origens = origensDe(d.nome);
          const fixo = mapa.fixos[d.nome] ?? "";
          const id = `campo-${destinoId}-${d.nome}`;
          return (
            <div
              role="row"
              key={d.nome}
              className="grid gap-2 border-b px-1 py-3 md:grid-cols-[minmax(9rem,1fr)_minmax(14rem,1.5fr)_minmax(9rem,1fr)_9rem] md:items-start md:gap-3"
              style={{ borderColor: "var(--border)" }}
            >
              <div role="rowheader" className="flex items-start justify-between gap-2 md:block">
                <div>
                  <div className="font-medium">{d.titulo}</div>
                  <div className="muted text-xs">{detalhe(d)}</div>
                </div>
                <div className="shrink-0 whitespace-nowrap md:hidden">
                  <Situacao d={d} origens={origens} fixo={!!fixo} motivo={data.sugestao.motivos[d.nome]} mexeu={mexidos.has(d.nome)} />
                </div>
              </div>

              <div role="cell" className="grid min-w-0 gap-1">
                <label htmlFor={`${id}-origem`} className="muted text-xs md:sr-only">
                  {d.titulo}: vem da resposta
                </label>
                {d.protegido ? (
                  <p id={`${id}-origem`} className="muted text-sm">
                    Nunca da resposta: vem do escopo do conteúdo.
                  </p>
                ) : d.juntaVarios ? (
                  <>
                    {origens.length > 0 && (
                      <ul className="grid gap-1" aria-label={`Campos juntados em ${d.titulo}`}>
                        {origens.map((o) => (
                          <li key={o} className="flex items-center justify-between gap-2 rounded-lg border px-2 py-1 text-sm" style={{ borderColor: "var(--border)" }}>
                            <span className="min-w-0 [overflow-wrap:anywhere]">{tituloDe(o)}</span>
                            <button
                              type="button"
                              className="muted shrink-0 text-xs underline-offset-2 hover:text-[var(--text)] hover:underline"
                              onClick={() => porOrigens(d.nome, origens.filter((x) => x !== o))}
                              aria-label={`Tirar ${tituloDe(o)} de ${d.titulo}`}
                            >
                              Tirar
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                    <select
                      id={`${id}-origem`}
                      className="input"
                      value=""
                      onChange={(e) => e.target.value && porOrigens(d.nome, [...origens, e.target.value])}
                      disabled={!sobrando.length}
                    >
                      <option value="">{sobrando.length ? "Juntar mais um campo…" : "Todos os campos já estão em uso"}</option>
                      {opcoes()}
                    </select>
                  </>
                ) : (
                  <select
                    id={`${id}-origem`}
                    className="input"
                    value={origens[0] ?? ""}
                    onChange={(e) => porOrigens(d.nome, e.target.value ? [e.target.value] : [])}
                  >
                    <option value="">— sem par —</option>
                    {opcoes(origens[0])}
                  </select>
                )}
                {data.sugestao.sumiram
                  .filter((s) => s.destino === d.nome && !mexidos.has(d.nome) && !data.salvo)
                  .map((s) => (
                    <span key={s.origem} className="text-warn text-xs">
                      Antes vinha de <code>{s.origem}</code>, que não existe mais.
                    </span>
                  ))}
              </div>

              <div role="cell" className="grid gap-1">
                <label htmlFor={`${id}-fixo`} className="muted text-xs md:sr-only">
                  {d.titulo}: valor fixo
                </label>
                {d.valores ? (
                  <select id={`${id}-fixo`} className="input" value={fixo} onChange={(e) => porFixo(d.nome, e.target.value)}>
                    <option value="">— nenhum —</option>
                    {d.valores.map((v) => (
                      <option key={v} value={v}>
                        {v}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    id={`${id}-fixo`}
                    className="input placeholder:text-[var(--muted)]"
                    value={fixo}
                    maxLength={500}
                    placeholder={d.protegido ? "do escopo" : "—"}
                    onChange={(e) => porFixo(d.nome, e.target.value)}
                  />
                )}
              </div>

              <div role="cell" className="hidden md:block">
                <Situacao d={d} origens={origens} fixo={!!fixo} motivo={data.sugestao.motivos[d.nome]} mexeu={mexidos.has(d.nome)} />
              </div>
            </div>
          );
        })}
      </div>

      <div className="mt-4 grid gap-3">
        <p className="muted text-sm">
          {sobrando.length
            ? `Campos da resposta sem uso: ${sobrando.map(tituloDe).join(", ")}.`
            : "Todos os campos da resposta estão no mapa."}
        </p>
        {problemas.length > 0 && (
          <div className="text-sm">
            <div className="font-medium">Antes de salvar:</div>
            <ul className="text-fault mt-1 list-disc pl-5">
              {problemas.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </div>
        )}
        {erro && <ErrorBox message={erro.message} problems={erro.problems} />}
        {salvou && (
          <p role="status" className="text-ok text-sm">
            {salvou}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <button className="btn btn-primary" onClick={salvar} disabled={busy || problemas.length > 0 || !mudou}>
            {busy ? "Salvando…" : data.salvo ? "Salvar mudanças" : "Conferir e salvar"}
          </button>
          {mudou && (data.salvo || mexidos.size > 0) && (
            <button
              className="btn"
              onClick={() => {
                setMapa(base);
                setMexidos(new Set());
                setErro(null);
              }}
              disabled={busy}
            >
              Desfazer mudanças
            </button>
          )}
          <span className="muted text-xs">Ao salvar, as respostas prontas da versão {data.versao} entram na fila de envio.</span>
        </div>
      </div>
    </Card>
  );
}
