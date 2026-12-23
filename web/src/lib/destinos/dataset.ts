/**
 * Arquivos de um destino do Booster Reports, montados na hora do download.
 *
 * Entram os conteúdos com envio `enviado` neste destino, um por conteúdo: a extração mais recente que ainda vale
 * (a última da versão, conteúdo não substituído). Os registros saem do mapa conferido daquela versão, então
 * uma revisão feita depois do envio já aparece no arquivo. Conteúdo que hoje está sem escopo fica de fora, e o
 * que tem extração nova ainda não enviada (esperando revisão, por exemplo) também, até o envio dela.
 * Cada escopo é um arquivo separado (booster.ts).
 *
 * Desempenho: o resumo que a tela pede a cada poucos segundos só conta (não filtra nomes nem monta planilha);
 * o download monta e filtra só o escopo pedido.
 */
import { formatarEscopo, type Escopo } from "../connections/escopo";
import { db } from "../db";
import { getSource, getVersion, loadQuestionnaire, scopeOf } from "../repo";
import type { Run } from "../types";
import {
  ehPublico,
  lerNomesDoBooster,
  MAX_LINHAS,
  montarPlanilha,
  NOME_NO_ESCOPO,
  nomeNoEscopo,
  problemaDoEscopo,
  type Planilha,
} from "./booster";
import { TIPOS } from "./catalogo";
import { respostaDaExecucao, vale } from "./envio";
import { aplicarMapa, camposDaResposta, validarMapa, type Mapa } from "./mapa";
import { getMapaSalvo, type DestinationRow } from "./repo";

export interface GrupoDoArquivo {
  /** Escopo como texto ("cliente=acme, projeto=demo"); é a chave do arquivo. */
  escopo: string;
  publico: boolean;
  conteudos: number;
  registros: number;
  /** Passa do que o Booster lê num arquivo: ele usa só as primeiras linhas. */
  excede: boolean;
  /** Por que o arquivo não sai (ex.: público sem lista de nomes, sigilo desconhecido), ou null. */
  bloqueio: string | null;
}

export interface ArquivosDoDestino {
  modelo: { id: string; nome: string };
  grupos: GrupoDoArquivo[];
  /** Conteúdos enviados que ficaram fora (sem escopo hoje, mapa da versão apagado ou inválido). */
  fora: number;
  /** Conteúdos enviados com extração nova que ainda não foi enviada: ficam fora até o envio dela. */
  esperando: number;
  limite: number;
}

type Env = Record<string, string | undefined>;

interface Escolhida {
  run: Run;
  escopo: Escopo;
  chave: string;
  /** Registros pelo mapa conferido, ou null se o mapa da versão não serve mais. */
  registros: () => Record<string, unknown>[] | null;
}

/** As extrações que entram nos arquivos (uma por conteúdo), sem montar nada ainda. */
function escolher(d: DestinationRow) {
  const campos = TIPOS[d.type].campos;
  const enviados = db()
    .prepare(
      `SELECT r.* FROM destination_sends ds JOIN runs r ON r.id = ds.run_id
       WHERE ds.destination_id = ? AND ds.status = 'enviado'
       ORDER BY r.created_at DESC, r.rowid DESC`,
    )
    .all(d.id) as Run[];

  // Uma extração por conteúdo: a mais recente que ainda vale. Depois, na ordem em que foram feitas.
  const vistos = new Set<string>();
  const comEnvio = new Set<string>();
  const runs: Run[] = [];
  for (const run of enviados) {
    comEnvio.add(run.source_id);
    if (vistos.has(run.source_id) || !vale(run)) continue;
    vistos.add(run.source_id);
    runs.unshift(run);
  }
  // Conteúdo enviado antes que hoje não tem extração que vale enviada: a nova espera o envio (revisão, fila ou
  // bloqueio). Conteúdo substituído por outro não conta: ele saiu de vez.
  const substituido = db().prepare("SELECT 1 FROM superseded_sources WHERE source_id = ?");
  const esperando = [...comEnvio].filter((id) => !vistos.has(id) && !substituido.get(id)).length;

  // Mapa conferido e campos da resposta por versão (várias extrações usam a mesma). Mapa apagado ou que não
  // fecha mais com a versão: null, e o conteúdo fica fora.
  type MapaQueServe = { mapa: Mapa; respostas: ReturnType<typeof camposDaResposta> } | null;
  const porVersao = new Map<string, MapaQueServe>();
  const mapaDaVersao = (versionId: string): MapaQueServe => {
    if (porVersao.has(versionId)) return porVersao.get(versionId)!;
    const salvo = getMapaSalvo(d.id, versionId);
    const versao = getVersion(versionId);
    let serve: MapaQueServe = null;
    if (salvo && versao) {
      try {
        const respostas = camposDaResposta(loadQuestionnaire(versao));
        if (!validarMapa(campos, respostas, salvo.mapa).length) serve = { mapa: salvo.mapa, respostas };
      } catch {
        serve = null;
      }
    }
    porVersao.set(versionId, serve);
    return serve;
  };

  let fora = 0;
  const escolhidas: Escolhida[] = [];
  for (const run of runs) {
    const source = getSource(run.source_id);
    const escopo = source && source.scope_status === "resolved" ? scopeOf(source) : null;
    const m = mapaDaVersao(run.version_id);
    if (!escopo || !formatarEscopo(escopo) || !m) {
      fora++;
      continue;
    }
    escolhidas.push({
      run,
      escopo,
      chave: formatarEscopo(escopo),
      registros: () => {
        try {
          return aplicarMapa(campos, m.respostas, m.mapa, respostaDaExecucao(run.id));
        } catch {
          return null;
        }
      },
    });
  }
  return { escolhidas, fora, esperando };
}

const modeloDo = (d: DestinationRow) => {
  const tipo = TIPOS[d.type];
  return tipo.booster ? { id: tipo.booster.modelo, nome: tipo.booster.nome } : { id: d.type, nome: tipo.titulo };
};

/** Por que o arquivo deste escopo não sai, ou null. Lê a lista de nomes só se precisar. */
function bloqueioDo(escopo: Escopo, lista: () => ReturnType<typeof lerNomesDoBooster>) {
  const problema = problemaDoEscopo(escopo);
  if (problema) return problema;
  if (ehPublico(escopo)) {
    const l = lista();
    if ("erro" in l) return l.erro;
    if (nomeNoEscopo(escopo, l.nomes)) return NOME_NO_ESCOPO;
  }
  return null;
}

function listaUmaVez(env: Env) {
  let nomes: ReturnType<typeof lerNomesDoBooster> | undefined;
  return () => (nomes ??= lerNomesDoBooster(env));
}

/** Resumo dos arquivos do destino: um por escopo, só com contagens (sem filtrar nem montar a planilha). */
export function arquivosDoDestino(d: DestinationRow, env: Env = process.env): ArquivosDoDestino {
  const { escolhidas, fora: semEscopo, esperando } = escolher(d);
  let fora = semEscopo;
  const porEscopo = new Map<string, { escopo: Escopo; conteudos: number; registros: number }>();
  for (const e of escolhidas) {
    const registros = e.registros();
    if (!registros) {
      fora++;
      continue;
    }
    const g = porEscopo.get(e.chave) ?? { escopo: e.escopo, conteudos: 0, registros: 0 };
    g.conteudos++;
    g.registros += registros.length;
    porEscopo.set(e.chave, g);
  }
  const lista = listaUmaVez(env);
  const grupos = [...porEscopo.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([chave, g]) => ({
      escopo: chave,
      publico: ehPublico(g.escopo),
      conteudos: g.conteudos,
      registros: g.registros,
      excede: g.registros > MAX_LINHAS,
      bloqueio: bloqueioDo(g.escopo, lista),
    }));
  return { modelo: modeloDo(d), grupos, fora, esperando, limite: MAX_LINHAS };
}

/** A planilha de um escopo (só ele é montado e filtrado), ou o motivo de não sair. */
export function planilhaDoEscopo(
  d: DestinationRow,
  chave: string,
  env: Env = process.env,
): { planilha: Planilha; escopo: Escopo } | { erro: string; status: number } {
  const doEscopo = escolher(d)
    .escolhidas.filter((e) => e.chave === chave)
    .map((e) => ({ escopo: e.escopo, registros: e.registros() }))
    .filter((e) => e.registros !== null);
  if (!doEscopo.length) return { erro: "Nenhum registro enviado com este escopo", status: 404 };
  const escopo = doEscopo[0].escopo;
  const lista = listaUmaVez(env);
  const bloqueio = bloqueioDo(escopo, lista);
  if (bloqueio) return { erro: bloqueio, status: 409 };
  const l = ehPublico(escopo) ? lista() : null;
  const nomes = l && "nomes" in l ? l.nomes : undefined;
  const registros = doEscopo.flatMap((e) => e.registros!);
  return { planilha: montarPlanilha(TIPOS[d.type].campos, registros, escopo, nomes), escopo };
}
