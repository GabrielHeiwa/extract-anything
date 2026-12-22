/** Acesso a dados dos destinos (tabelas destinations, destination_maps e destination_sends em db.ts). */
import { db, newId, now, parseJson } from "../db";
import { getVersion, loadQuestionnaire } from "../repo";
import { DestinoInvalido, ENVIAR_QUANDO, TIPOS, TIPOS_DE_DESTINO, type EnviarQuando, type TipoDeDestino } from "./catalogo";
import { camposDaResposta, pares, sugerirMapa, validarMapa, type CampoDaResposta, type CampoDoDestino, type Mapa, type Sugestao } from "./mapa";

export interface DestinationRow {
  id: string;
  project_id: string;
  type: TipoDeDestino;
  name: string;
  send_when: EnviarQuando;
  paused: number;
  created_at: string;
  updated_at: string;
}

export const ESTADOS_DO_ENVIO = ["na_fila", "enviado", "erro", "sem_escopo", "aguardando_mapa", "aguardando_revisao", "bloqueado"] as const;
export type EstadoDoEnvio = (typeof ESTADOS_DO_ENVIO)[number];

export interface SendRow {
  id: string;
  destination_id: string;
  run_id: string;
  source_id: string;
  status: EstadoDoEnvio;
  records: number;
  result: string;
  note: string | null;
  created_at: string;
  updated_at: string;
  sent_at: string | null;
}

// ---------- contrato da API (combinado com a tela) ----------

export interface Destino {
  id: string;
  projeto_id: string;
  tipo: TipoDeDestino;
  tipo_titulo: string;
  nome: string;
  enviar_quando: EnviarQuando;
  pausado: boolean;
  /** Mapa conferido para a versão ativa do questionário. Sem ele, nada é enviado. */
  mapa_conferido: boolean;
  envios: Partial<Record<EstadoDoEnvio, number>>;
  criado_em: string;
  atualizado_em: string;
}

export interface Envio {
  id: string;
  execucao_id: string;
  conteudo_id: string;
  conteudo: string;
  estado: EstadoDoEnvio;
  registros: number;
  ids: string[];
  nota: string | null;
  atualizado_em: string;
  enviado_em: string | null;
}

export interface MapaDaVersao {
  versao_id: string;
  versao: number;
  campos_destino: CampoDoDestino[];
  campos_resposta: CampoDaResposta[];
  /** Mapa conferido desta versão, ou null. */
  salvo: { mapa: Mapa; conferido_em: string; semPar: string[]; sobrando: string[] } | null;
  /** Sugestão a partir do último mapa conferido (de outra versão) e dos nomes dos campos. */
  sugestao: Sugestao;
}

// ---------- validação da entrada ----------

export interface EntradaDoDestino {
  tipo?: TipoDeDestino;
  nome?: string;
  enviar_quando?: EnviarQuando;
  pausado?: boolean;
}

export function validarDestino(raw: unknown, parcial: boolean, tipoAtual?: TipoDeDestino): EntradaDoDestino {
  const body = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const problems: string[] = [];
  const out: EntradaDoDestino = {};
  if (!parcial || body.tipo !== undefined) {
    if (!TIPOS_DE_DESTINO.includes(body.tipo as TipoDeDestino)) problems.push(`tipo: um de ${TIPOS_DE_DESTINO.join(", ")}`);
    else if (parcial && body.tipo !== tipoAtual) problems.push("tipo: não muda depois de criado");
    else out.tipo = body.tipo as TipoDeDestino;
  }
  if (!parcial || body.nome !== undefined) {
    const nome = typeof body.nome === "string" ? body.nome.trim() : "";
    if (!nome || nome.length > 120) problems.push("nome: texto de 1 a 120 caracteres");
    else out.nome = nome;
  }
  if (!parcial || body.enviar_quando !== undefined) {
    const quando = body.enviar_quando ?? "revisado";
    if (!ENVIAR_QUANDO.includes(quando as EnviarQuando)) problems.push(`enviar_quando: um de ${ENVIAR_QUANDO.join(", ")}`);
    else out.enviar_quando = quando as EnviarQuando;
  }
  if (body.pausado !== undefined) {
    if (typeof body.pausado !== "boolean") problems.push("pausado: verdadeiro ou falso");
    else out.pausado = body.pausado;
  }
  if (problems.length) throw new DestinoInvalido(problems);
  return out;
}

/** Lê o mapa enviado pela tela. Campo do destino que não veio fica sem par. */
export function lerMapa(raw: unknown, campos: CampoDoDestino[]): Mapa {
  const body = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const problems: string[] = [];
  const itens = Array.isArray(body.itens) ? body.itens : [];
  if (!Array.isArray(body.itens)) problems.push("itens: lista de { destino, origens }");
  const lidos = itens.map((i: unknown) => {
    const item = (i && typeof i === "object" ? i : {}) as Record<string, unknown>;
    const ok = typeof item.destino === "string" && Array.isArray(item.origens) && item.origens.every((o) => typeof o === "string");
    if (!ok) problems.push("itens: cada item é { destino: texto, origens: [texto] }");
    return { destino: String(item.destino ?? ""), origens: ok ? (item.origens as string[]) : [] };
  });
  const fixos = body.fixos ?? {};
  if (!fixos || typeof fixos !== "object" || Array.isArray(fixos) || Object.values(fixos).some((v) => typeof v !== "string"))
    problems.push("fixos: { campo: texto }");
  if (problems.length) throw new DestinoInvalido([...new Set(problems)], "Mapa inválido");
  const faltam = campos.filter((c) => !lidos.some((i) => i.destino === c.nome)).map((c) => ({ destino: c.nome, origens: [] }));
  return { itens: [...lidos, ...faltam], fixos: fixos as Record<string, string> };
}

// ---------- destinos ----------

export function createDestination(projectId: string, e: EntradaDoDestino): DestinationRow {
  const id = newId();
  const at = now();
  db()
    .prepare(
      `INSERT INTO destinations (id, project_id, type, name, send_when, paused, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, projectId, e.tipo, e.nome, e.enviar_quando ?? "revisado", e.pausado ? 1 : 0, at, at);
  return getDestinationRow(id)!;
}

export function getDestinationRow(id: string) {
  return db().prepare("SELECT * FROM destinations WHERE id = ?").get(id) as DestinationRow | undefined;
}

export function listDestinationRows(projectId: string) {
  return db().prepare("SELECT * FROM destinations WHERE project_id = ? ORDER BY created_at").all(projectId) as DestinationRow[];
}

export function updateDestination(id: string, e: EntradaDoDestino) {
  const campos: [string, unknown][] = [];
  if (e.nome !== undefined) campos.push(["name", e.nome]);
  if (e.enviar_quando !== undefined) campos.push(["send_when", e.enviar_quando]);
  if (e.pausado !== undefined) campos.push(["paused", e.pausado ? 1 : 0]);
  if (campos.length)
    db()
      .prepare(`UPDATE destinations SET ${campos.map(([c]) => `${c} = ?`).join(", ")}, updated_at = ? WHERE id = ?`)
      .run(...campos.map(([, v]) => v), now(), id);
  return getDestinationRow(id);
}

export function deleteDestination(id: string) {
  db().prepare("DELETE FROM destinations WHERE id = ?").run(id);
}

const versaoAtiva = (projectId: string) =>
  (db().prepare("SELECT active_version_id AS v FROM projects WHERE id = ?").get(projectId) as { v: string | null } | undefined)?.v ?? null;

export function toDestino(d: DestinationRow): Destino {
  const ativa = versaoAtiva(d.project_id);
  const contagem = db()
    .prepare("SELECT status, COUNT(*) AS n FROM destination_sends WHERE destination_id = ? GROUP BY status")
    .all(d.id) as { status: EstadoDoEnvio; n: number }[];
  return {
    id: d.id,
    projeto_id: d.project_id,
    tipo: d.type,
    tipo_titulo: TIPOS[d.type]?.titulo ?? d.type,
    nome: d.name,
    enviar_quando: d.send_when,
    pausado: Boolean(d.paused),
    mapa_conferido: !!ativa && !!getMapaSalvo(d.id, ativa),
    envios: Object.fromEntries(contagem.map((c) => [c.status, c.n])),
    criado_em: d.created_at,
    atualizado_em: d.updated_at,
  };
}

// ---------- mapa por versão ----------

export function getMapaSalvo(destinationId: string, versionId: string) {
  const row = db()
    .prepare("SELECT mapping, confirmed_at FROM destination_maps WHERE destination_id = ? AND version_id = ?")
    .get(destinationId, versionId) as { mapping: string; confirmed_at: string } | undefined;
  return row ? { mapa: parseJson<Mapa>(row.mapping, { itens: [], fixos: {} }), conferido_em: row.confirmed_at } : null;
}

/** O mapa conferido mais recente deste destino em outra versão: base da sugestão da versão nova. */
function ultimoMapaDeOutraVersao(destinationId: string, versionId: string) {
  const row = db()
    .prepare(
      `SELECT mapping FROM destination_maps WHERE destination_id = ? AND version_id <> ?
       ORDER BY confirmed_at DESC LIMIT 1`,
    )
    .get(destinationId, versionId) as { mapping: string } | undefined;
  return row ? parseJson<Mapa>(row.mapping, { itens: [], fixos: {} }) : undefined;
}

function contexto(d: DestinationRow, versionId: string) {
  const versao = getVersion(versionId);
  if (!versao || versao.project_id !== d.project_id) return null;
  return { versao, destino: TIPOS[d.type].campos, campos: camposDaResposta(loadQuestionnaire(versao)) };
}

export function mapaDaVersao(d: DestinationRow, versionId: string): MapaDaVersao | null {
  const ctx = contexto(d, versionId);
  if (!ctx) return null;
  const salvo = getMapaSalvo(d.id, versionId);
  return {
    versao_id: ctx.versao.id,
    versao: ctx.versao.version,
    campos_destino: ctx.destino,
    campos_resposta: ctx.campos,
    salvo: salvo && { ...salvo, ...pares(ctx.destino, ctx.campos, salvo.mapa) },
    sugestao: sugerirMapa(ctx.destino, ctx.campos, salvo?.mapa ?? ultimoMapaDeOutraVersao(d.id, versionId)),
  };
}

/** Grava o mapa conferido por uma pessoa. Lança DestinoInvalido com os problemas. */
export function salvarMapa(d: DestinationRow, versionId: string, raw: unknown): Mapa {
  const ctx = contexto(d, versionId);
  if (!ctx) throw new DestinoInvalido(["versao: não é uma versão do questionário deste projeto"], "Mapa inválido");
  const mapa = lerMapa(raw, ctx.destino);
  const problemas = validarMapa(ctx.destino, ctx.campos, mapa);
  if (problemas.length) throw new DestinoInvalido(problemas, "Mapa inválido");
  db()
    .prepare(
      `INSERT INTO destination_maps (destination_id, version_id, mapping, confirmed_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (destination_id, version_id) DO UPDATE SET mapping = excluded.mapping, confirmed_at = excluded.confirmed_at`,
    )
    .run(d.id, versionId, JSON.stringify(mapa), now());
  return mapa;
}

// ---------- registro de envios ----------

export function listSends(destinationId: string, limit = 50): Envio[] {
  const rows = db()
    .prepare(
      `SELECT ds.*, s.name AS source_name FROM destination_sends ds JOIN sources s ON s.id = ds.source_id
       WHERE ds.destination_id = ? ORDER BY ds.updated_at DESC LIMIT ?`,
    )
    .all(destinationId, limit) as (SendRow & { source_name: string })[];
  return rows.map((r) => ({
    id: r.id,
    execucao_id: r.run_id,
    conteudo_id: r.source_id,
    conteudo: r.source_name,
    estado: r.status,
    registros: r.records,
    ids: parseJson<string[]>(r.result, []),
    nota: r.note,
    atualizado_em: r.updated_at,
    enviado_em: r.sent_at,
  }));
}
