/** Acesso a dados das fontes conectadas (tabelas connections, connection_runs e connection_items em db.ts). */
import { db, newId, now, parseJson } from "../db";
import { coletorDe, COLETORES, type Coletores } from "./collectors";
import {
  ConfigInvalida,
  TIPOS_DE_CONEXAO,
  type Coleta,
  type Conexao,
  type ConnectionItemRow,
  type ConnectionRow,
  type ConnectionRunRow,
  type EstadoDaConexao,
  type ItemDaConexao,
  type TipoDeConexao,
} from "./types";

export const AGENDA_MIN = 5;
export const AGENDA_MAX = 7 * 24 * 60;
export const AGENDA_PADRAO = 60;
/** Coleta presa há mais que isso (worker caiu no meio) pode ser reivindicada de novo. */
export const COLETA_PRESA_MIN = 30;

const addMin = (iso: string, min: number) => new Date(new Date(iso).getTime() + min * 60_000).toISOString();

// ---------- validação da entrada da API ----------

export interface EntradaDaConexao {
  tipo?: TipoDeConexao;
  nome?: string;
  config?: unknown;
  agenda_min?: number;
  pausada?: boolean;
}

/** Valida o corpo do POST (completo) ou do PATCH (parcial). Lança ConfigInvalida com todos os problemas. */
export function validarEntrada(raw: unknown, parcial: boolean, tipoAtual?: TipoDeConexao, coletores: Coletores = COLETORES) {
  const body = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const problems: string[] = [];
  const out: EntradaDaConexao = {};

  if (!parcial || body.tipo !== undefined) {
    if (!TIPOS_DE_CONEXAO.includes(body.tipo as TipoDeConexao)) problems.push(`tipo: um de ${TIPOS_DE_CONEXAO.join(", ")}`);
    else if (parcial && body.tipo !== tipoAtual) problems.push("tipo: não muda depois de criada");
    else out.tipo = body.tipo as TipoDeConexao;
  }
  if (!parcial || body.nome !== undefined) {
    const nome = typeof body.nome === "string" ? body.nome.trim() : "";
    if (!nome || nome.length > 120) problems.push("nome: texto de 1 a 120 caracteres");
    else out.nome = nome;
  }
  if (!parcial || body.agenda_min !== undefined) {
    const agenda = body.agenda_min ?? AGENDA_PADRAO;
    if (!Number.isInteger(agenda) || (agenda as number) < AGENDA_MIN || (agenda as number) > AGENDA_MAX) {
      problems.push(`agenda_min: minutos inteiros de ${AGENDA_MIN} a ${AGENDA_MAX}`);
    } else out.agenda_min = agenda as number;
  }
  if (body.pausada !== undefined) {
    if (typeof body.pausada !== "boolean") problems.push("pausada: true ou false");
    else out.pausada = body.pausada;
  }
  const tipo = out.tipo ?? tipoAtual;
  if ((!parcial || body.config !== undefined) && tipo) {
    try {
      out.config = coletorDe(tipo, coletores).validarConfig(body.config);
    } catch (err) {
      if (err instanceof ConfigInvalida) problems.push(...err.problems);
      else throw err;
    }
  }
  if (problems.length) throw new ConfigInvalida(problems);
  return out;
}

// ---------- conexões ----------

export function getConnectionRow(id: string) {
  return db().prepare("SELECT * FROM connections WHERE id = ?").get(id) as ConnectionRow | undefined;
}

export function createConnection(projectId: string, e: Required<Pick<EntradaDaConexao, "tipo" | "nome" | "config" | "agenda_min">> & { pausada?: boolean }) {
  const id = newId();
  const ts = now();
  db()
    .prepare(
      `INSERT INTO connections (id, project_id, type, name, config, interval_min, paused, next_run_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    // Fonte nova coleta logo na primeira volta da agenda.
    .run(id, projectId, e.tipo, e.nome, JSON.stringify(e.config), e.agenda_min, e.pausada ? 1 : 0, ts, ts, ts);
  return getConnectionRow(id)!;
}

export function updateConnection(id: string, e: EntradaDaConexao) {
  const c = getConnectionRow(id);
  if (!c) return undefined;
  const config = e.config === undefined ? c.config : JSON.stringify(e.config);
  // Filtro novo: começa do zero (a idempotência evita duplicatas do que já veio).
  const cursor = config === c.config ? c.cursor : null;
  const paused = e.pausada === undefined ? c.paused : e.pausada ? 1 : 0;
  // Retomar uma fonte pausada coleta na próxima volta da agenda.
  const nextRunAt = c.paused && !paused ? now() : c.next_run_at;
  db()
    .prepare(
      `UPDATE connections SET name = ?, config = ?, interval_min = ?, paused = ?, cursor = ?, next_run_at = ?, updated_at = ?
       WHERE id = ?`,
    )
    .run(e.nome ?? c.name, config, e.agenda_min ?? c.interval_min, paused, cursor, nextRunAt, now(), id);
  return getConnectionRow(id)!;
}

export function deleteConnection(id: string) {
  // Os conteúdos já criados continuam no projeto; só o vínculo com a fonte some.
  db().prepare("DELETE FROM connections WHERE id = ?").run(id);
}

export function listConnectionRows(projectId: string) {
  return db()
    .prepare("SELECT * FROM connections WHERE project_id = ? ORDER BY created_at")
    .all(projectId) as ConnectionRow[];
}

/** Pede uma coleta na próxima volta da agenda. */
export function requestCollection(id: string): "ok" | "coletando" | "pausada" | "nao_encontrada" {
  const c = getConnectionRow(id);
  if (!c) return "nao_encontrada";
  if (c.collecting_since) return "coletando";
  if (c.paused) return "pausada";
  db().prepare("UPDATE connections SET next_run_at = ?, updated_at = ? WHERE id = ?").run(now(), now(), id);
  return "ok";
}

// ---------- agenda e trava por fonte ----------

/** Fontes ativas com coleta vencida e sem coleta em andamento. */
export function dueConnections(at: string) {
  return db()
    .prepare(
      `SELECT * FROM connections WHERE paused = 0 AND collecting_since IS NULL AND next_run_at IS NOT NULL AND next_run_at <= ?
       ORDER BY next_run_at`,
    )
    .all(at) as ConnectionRow[];
}

/**
 * Reserva a fonte para uma coleta. Atômico no SQLite: só um chamador consegue, então nunca rodam
 * duas coletas da mesma fonte ao mesmo tempo (nem com dois workers na mesma base).
 */
export function claimConnection(id: string, at: string): boolean {
  const stale = addMin(at, -COLETA_PRESA_MIN);
  return (
    db()
      .prepare("UPDATE connections SET collecting_since = ? WHERE id = ? AND (collecting_since IS NULL OR collecting_since < ?)")
      .run(at, id, stale).changes === 1
  );
}

/** Fim da coleta: solta a trava, grava o cursor (se o filtro não mudou no meio) e agenda a próxima. */
export function releaseConnection(id: string, cursor: string | null, configNoInicio: string, at: string) {
  const c = getConnectionRow(id);
  if (!c) return;
  db()
    .prepare(
      `UPDATE connections SET collecting_since = NULL, next_run_at = ?,
         cursor = CASE WHEN config = ? THEN ? ELSE cursor END
       WHERE id = ?`,
    )
    .run(addMin(at, c.interval_min), configNoInicio, cursor, id);
}

/** Ao iniciar o worker: coletas que estavam rodando (worker caiu) são encerradas com erro e a fonte é liberada. */
export function releaseStaleCollections() {
  const ts = now();
  db()
    .prepare("UPDATE connection_runs SET status = 'error', finished_at = ?, error = ? WHERE status = 'running'")
    .run(ts, "Coleta interrompida: o worker foi reiniciado no meio dela.");
  return db().prepare("UPDATE connections SET collecting_since = NULL WHERE collecting_since IS NOT NULL").run().changes;
}

// ---------- coletas ----------

export function startRun(connectionId: string, at: string) {
  const id = newId();
  db()
    .prepare("INSERT INTO connection_runs (id, connection_id, status, started_at) VALUES (?, ?, 'running', ?)")
    .run(id, connectionId, at);
  return id;
}

export function finishRun(id: string, counts: { novos: number; atualizados: number; iguais: number }, error: string | null) {
  db()
    .prepare(
      `UPDATE connection_runs SET status = ?, finished_at = ?, new_count = ?, updated_count = ?, same_count = ?, error = ?
       WHERE id = ?`,
    )
    .run(error ? "error" : "done", now(), counts.novos, counts.atualizados, counts.iguais, error, id);
}

export function listRuns(connectionId: string, limit = 20) {
  return db()
    .prepare("SELECT * FROM connection_runs WHERE connection_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?")
    .all(connectionId, limit) as ConnectionRunRow[];
}

// ---------- itens (idempotência) ----------

/** Versão mais recente de um item da fonte. */
export function latestItem(connectionId: string, externalId: string) {
  return db()
    .prepare("SELECT * FROM connection_items WHERE connection_id = ? AND external_id = ? ORDER BY version DESC LIMIT 1")
    .get(connectionId, externalId) as ConnectionItemRow | undefined;
}

export function insertItemVersion(i: Omit<ConnectionItemRow, "id" | "superseded_at" | "created_at">, previousId?: string) {
  const ts = now();
  const tx = db().transaction(() => {
    if (previousId) {
      db().prepare("UPDATE connection_items SET superseded_at = ? WHERE id = ?").run(ts, previousId);
      // O "substituído" que as listas olham mora no conteúdo, e sobrevive à exclusão da fonte.
      db()
        .prepare(
          `INSERT OR IGNORE INTO superseded_sources (source_id, superseded_at)
           SELECT source_id, ? FROM connection_items WHERE id = ? AND source_id IS NOT NULL`,
        )
        .run(ts, previousId);
    }
    db()
      .prepare(
        `INSERT INTO connection_items (id, connection_id, external_id, version, content_hash, source_id, run_id, title, url, tags,
           external_updated_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(newId(), i.connection_id, i.external_id, i.version, i.content_hash, i.source_id, i.run_id, i.title, i.url, i.tags, i.external_updated_at, ts);
  });
  tx();
}

export function listItems(connectionId: string, limit = 50): ItemDaConexao[] {
  const rows = db()
    .prepare("SELECT * FROM connection_items WHERE connection_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?")
    .all(connectionId, limit) as ConnectionItemRow[];
  return rows.map((r) => ({
    id_externo: r.external_id,
    titulo: r.title,
    url: r.url,
    tags: parseJson<string[]>(r.tags, []),
    versao: r.version,
    resultado: r.version > 1 ? "atualizado" : "novo",
    coleta_id: r.run_id,
    source_id: r.source_id,
    atualizado_em: r.external_updated_at,
    coletado_em: r.created_at,
  }));
}

// ---------- formato da API ----------

export function toColeta(r: ConnectionRunRow): Coleta {
  return {
    id: r.id,
    inicio: r.started_at,
    fim: r.finished_at,
    ok: r.status === "running" ? null : r.status === "done",
    novos: r.new_count,
    atualizados: r.updated_count,
    iguais: r.same_count,
    erro: r.error,
  };
}

export function estadoDa(c: ConnectionRow, ultima: ConnectionRunRow | undefined, at: string): EstadoDaConexao {
  if (c.collecting_since) return "coletando";
  if (c.paused) return "pausada";
  if (ultima?.status === "error") return "erro";
  if (c.next_run_at && c.next_run_at <= at) return "na_fila";
  return "ativa";
}

export function toConexao(c: ConnectionRow, at = now()): Conexao {
  const ultima = listRuns(c.id, 1)[0];
  const { n } = db()
    .prepare("SELECT COUNT(DISTINCT external_id) AS n FROM connection_items WHERE connection_id = ?")
    .get(c.id) as { n: number };
  return {
    id: c.id,
    projeto_id: c.project_id,
    tipo: c.type,
    nome: c.name,
    config: parseJson<Record<string, unknown>>(c.config, {}),
    agenda_min: c.interval_min,
    pausada: Boolean(c.paused),
    estado: estadoDa(c, ultima, at),
    proxima_coleta: c.paused ? null : c.next_run_at,
    ultima_coleta: ultima ? toColeta(ultima) : null,
    itens_total: n,
    criada_em: c.created_at,
    atualizada_em: c.updated_at,
  };
}
