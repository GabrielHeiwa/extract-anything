/**
 * Arquivos de um destino do Booster Reports, montados na hora do download.
 *
 * Entram os conteúdos com envio `enviado` neste destino, um por conteúdo: a extração mais recente que ainda vale
 * (a última da versão, conteúdo não substituído). Os registros saem do mapa conferido daquela versão, então
 * uma revisão feita depois do envio já aparece no arquivo. Conteúdo que hoje está sem escopo fica de fora.
 * Cada escopo é um arquivo separado (booster.ts).
 */
import { formatarEscopo } from "../connections/escopo";
import { db } from "../db";
import { getRun, getSource, getVersion, loadQuestionnaire, scopeOf } from "../repo";
import type { Run } from "../types";
import { ehPublico, lerNomesDoBooster, MAX_LINHAS, montarPlanilha, type Planilha } from "./booster";
import { TIPOS } from "./catalogo";
import { respostaDaExecucao, vale } from "./envio";
import { aplicarMapa, camposDaResposta, validarMapa } from "./mapa";
import { getMapaSalvo, type DestinationRow } from "./repo";

export interface GrupoDoArquivo {
  /** Escopo como texto ("cliente=acme, projeto=demo"); é a chave do arquivo. */
  escopo: string;
  publico: boolean;
  conteudos: number;
  registros: number;
  trocas: number;
  /** Passa do que o Booster lê num arquivo: ele usa só as primeiras linhas. */
  excede: boolean;
  /** Por que o arquivo não sai (ex.: público sem lista de nomes), ou null. */
  bloqueio: string | null;
}

export interface ArquivosDoDestino {
  modelo: { id: string; nome: string };
  grupos: GrupoDoArquivo[];
  /** Conteúdos enviados que ficaram fora (sem escopo hoje, mapa da versão apagado ou inválido). */
  fora: number;
  limite: number;
}

type Grupo = GrupoDoArquivo & { planilha?: Planilha };

function montar(d: DestinationRow, env: Record<string, string | undefined>) {
  const tipo = TIPOS[d.type];
  const campos = tipo.campos;
  const enviados = db()
    .prepare(
      `SELECT ds.run_id FROM destination_sends ds JOIN runs r ON r.id = ds.run_id
       WHERE ds.destination_id = ? AND ds.status = 'enviado'
       ORDER BY r.created_at DESC, r.rowid DESC`,
    )
    .all(d.id) as { run_id: string }[];

  // Uma extração por conteúdo: a mais recente que ainda vale. Depois, na ordem em que foram feitas.
  const vistos = new Set<string>();
  const escolhidas: Run[] = [];
  for (const { run_id } of enviados) {
    const run = getRun(run_id);
    if (!run || vistos.has(run.source_id) || !vale(run)) continue;
    vistos.add(run.source_id);
    escolhidas.unshift(run);
  }

  const porEscopo = new Map<string, { escopo: Record<string, string>; conteudos: number; registros: Record<string, unknown>[] }>();
  let fora = 0;
  for (const run of escolhidas) {
    const source = getSource(run.source_id);
    const escopo = source && source.scope_status === "resolved" ? scopeOf(source) : null;
    const salvo = getMapaSalvo(d.id, run.version_id);
    const versao = getVersion(run.version_id);
    if (!escopo || !formatarEscopo(escopo) || !salvo || !versao) {
      fora++;
      continue;
    }
    const respostas = camposDaResposta(loadQuestionnaire(versao));
    let registros: Record<string, unknown>[];
    try {
      if (validarMapa(campos, respostas, salvo.mapa).length) throw new Error("mapa inválido");
      registros = aplicarMapa(campos, respostas, salvo.mapa, respostaDaExecucao(run.id));
    } catch {
      fora++;
      continue;
    }
    const chave = formatarEscopo(escopo);
    const g = porEscopo.get(chave) ?? { escopo, conteudos: 0, registros: [] };
    g.conteudos++;
    g.registros.push(...registros);
    porEscopo.set(chave, g);
  }

  let nomes: ReturnType<typeof lerNomesDoBooster> | undefined;
  const grupos: Grupo[] = [...porEscopo.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([chave, g]) => {
      const publico = ehPublico(g.escopo);
      const base = { escopo: chave, publico, conteudos: g.conteudos, registros: g.registros.length, excede: g.registros.length > MAX_LINHAS };
      if (publico) {
        nomes ??= lerNomesDoBooster(env);
        if ("erro" in nomes) return { ...base, trocas: 0, bloqueio: nomes.erro };
      }
      const planilha = montarPlanilha(campos, g.registros, g.escopo, publico && nomes && "nomes" in nomes ? nomes.nomes : undefined);
      return { ...base, trocas: planilha.trocas, bloqueio: null, planilha };
    });
  const modelo = tipo.booster ? { id: tipo.booster.modelo, nome: tipo.booster.nome } : { id: d.type, nome: tipo.titulo };
  return { modelo, grupos, fora };
}

/** Resumo dos arquivos do destino: um por escopo, sem o conteúdo. */
export function arquivosDoDestino(d: DestinationRow, env: Record<string, string | undefined> = process.env): ArquivosDoDestino {
  const { modelo, grupos, fora } = montar(d, env);
  const resumo = grupos.map(({ escopo, publico, conteudos, registros, trocas, excede, bloqueio }) => ({
    escopo,
    publico,
    conteudos,
    registros,
    trocas,
    excede,
    bloqueio,
  }));
  return { modelo, grupos: resumo, fora, limite: MAX_LINHAS };
}

/** A planilha de um escopo, ou o motivo de não sair. */
export function planilhaDoEscopo(
  d: DestinationRow,
  escopo: string,
  env: Record<string, string | undefined> = process.env,
): { planilha: Planilha; grupo: GrupoDoArquivo } | { erro: string; status: number } {
  const g = montar(d, env).grupos.find((x) => x.escopo === escopo);
  if (!g) return { erro: "Nenhum registro enviado com este escopo", status: 404 };
  if (!g.planilha) return { erro: g.bloqueio ?? "Este arquivo não pode sair", status: 409 };
  return { planilha: g.planilha, grupo: g };
}
