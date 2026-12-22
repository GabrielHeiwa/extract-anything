import fs from "node:fs";
import Database from "better-sqlite3";
import { DATA_DIR, DB_PATH, UPLOAD_DIR } from "./config";

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  active_version_id TEXT,
  created_at TEXT NOT NULL
);

-- Versões imutáveis do questionário (JSON Schema).
CREATE TABLE IF NOT EXISTS schema_versions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  schema TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE (project_id, version)
);

-- Cache da normalização (transcrição/conversão) por hash do conteúdo: reprocessar
-- um questionário nunca transcreve de novo.
CREATE TABLE IF NOT EXISTS normalizations (
  sha256 TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  segments TEXT NOT NULL,
  meta TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sources (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,              -- document | audio | video | web
  name TEXT NOT NULL,
  origin TEXT NOT NULL,            -- nome do arquivo ou URL
  file_path TEXT,
  mime TEXT,
  size INTEGER,
  sha256 TEXT,
  status TEXT NOT NULL,            -- queued | normalizing | ready | error
  error TEXT,
  -- Escopo (lib/connections/escopo.ts): gravado por código na coleta, antes do modelo. Upload manual e site
  -- nascem em needs_scope. Só sai no CSV o que estiver resolved.
  scope TEXT,                      -- JSON { chave: valor } quando resolvido
  scope_status TEXT,               -- resolved | needs_scope
  scope_note TEXT,                 -- de onde veio o escopo, ou por que ficou sem
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sources_project ON sources(project_id);

-- Uma execução do questionário (versão) sobre um conteúdo.
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  version_id TEXT NOT NULL REFERENCES schema_versions(id) ON DELETE CASCADE,
  mode TEXT NOT NULL,              -- incremental | full
  status TEXT NOT NULL,            -- queued | running | done | error
  error TEXT,
  warnings TEXT NOT NULL DEFAULT '[]',
  stats TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_runs_source_version ON runs(source_id, version_id, created_at);

CREATE TABLE IF NOT EXISTS answers (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  version_id TEXT NOT NULL,
  question_key TEXT NOT NULL,
  definition_hash TEXT NOT NULL,   -- hash da definição da pergunta (chave de reaproveitamento)
  status TEXT NOT NULL,            -- answered | not_found | skipped
  value TEXT,                      -- JSON
  original_value TEXT,             -- JSON do valor do modelo antes da revisão humana
  evidence TEXT NOT NULL DEFAULT '[]',
  confidence TEXT,                 -- high | medium | low
  confidence_reasons TEXT NOT NULL DEFAULT '[]',
  reused_from TEXT,
  reviewed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (run_id, question_key)
);
CREATE INDEX IF NOT EXISTS idx_answers_reuse ON answers(source_id, definition_hash);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,              -- normalize | extract | send
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL,
  locked_at TEXT,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(type, status, created_at);

-- Fonte conectada: configurada uma vez, coleta sozinha na agenda (lib/connections). Credenciais nunca
-- entram aqui: ficam no .env.
CREATE TABLE IF NOT EXISTS connections (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  type TEXT NOT NULL,              -- github-issues (github-prs, pasta, url, whatsapp, canal-openbot depois)
  name TEXT NOT NULL,
  config TEXT NOT NULL,            -- JSON (repo, filtros...)
  interval_min INTEGER NOT NULL,   -- agenda: a cada X minutos
  paused INTEGER NOT NULL DEFAULT 0,
  cursor TEXT,                     -- última data/ID lida na origem
  next_run_at TEXT,
  collecting_since TEXT,           -- trava: coleta em andamento
  scope_default TEXT NOT NULL DEFAULT '{}',  -- JSON { chave: valor }: escopo padrão de todo item da fonte
  scope_rules TEXT NOT NULL DEFAULT '[]',    -- JSON [{ label, escopo }]: a regra de label vence o padrão
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_connections_project ON connections(project_id);

CREATE TABLE IF NOT EXISTS connection_runs (
  id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  status TEXT NOT NULL,            -- running | done | error
  started_at TEXT NOT NULL,
  finished_at TEXT,
  new_count INTEGER NOT NULL DEFAULT 0,
  updated_count INTEGER NOT NULL DEFAULT 0,
  same_count INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  warnings TEXT                    -- JSON [texto]: o que a coleta pulou e seguiu (não é erro)
);
CREATE INDEX IF NOT EXISTS idx_connection_runs ON connection_runs(connection_id, started_at);

-- Cada versão de um item coletado. Idempotência: (fonte, id_externo, hash); conteúdo editado = nova versão.
CREATE TABLE IF NOT EXISTS connection_items (
  id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  external_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  source_id TEXT REFERENCES sources(id) ON DELETE SET NULL,
  run_id TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '[]',
  external_updated_at TEXT NOT NULL,
  superseded_at TEXT,              -- preenchido quando chega uma versão mais nova
  created_at TEXT NOT NULL,
  signature TEXT,                  -- assinatura barata da origem (tamanho e datas do arquivo): igual = nem lê
  UNIQUE (connection_id, external_id, version)
);
CREATE INDEX IF NOT EXISTS idx_connection_items_hash ON connection_items(connection_id, external_id, content_hash);
CREATE INDEX IF NOT EXISTS idx_connection_items_source ON connection_items(source_id);

-- Conteúdos substituídos por uma versão mais nova do mesmo item. Fica fora de connection_items de
-- propósito: excluir a fonte apaga os itens em cascata, e a versão antiga não pode voltar às listas.
-- Some só quando o próprio conteúdo é apagado.
CREATE TABLE IF NOT EXISTS superseded_sources (
  source_id TEXT PRIMARY KEY REFERENCES sources(id) ON DELETE CASCADE,
  superseded_at TEXT NOT NULL
);
-- Destino das respostas (lib/destinos): para onde elas vão sozinhas, por um mapa de/para. Credenciais nunca
-- entram aqui: ficam no .env.
CREATE TABLE IF NOT EXISTS destinations (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  type TEXT NOT NULL,              -- galileu
  name TEXT NOT NULL,
  send_when TEXT NOT NULL,         -- concluido (ao terminar a extração) | revisado (depois da revisão)
  paused INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_destinations_project ON destinations(project_id);

-- Mapa de/para conferido por uma pessoa, um por versão do questionário.
CREATE TABLE IF NOT EXISTS destination_maps (
  destination_id TEXT NOT NULL REFERENCES destinations(id) ON DELETE CASCADE,
  version_id TEXT NOT NULL REFERENCES schema_versions(id) ON DELETE CASCADE,
  mapping TEXT NOT NULL,           -- JSON { itens: [{ destino, origens }], fixos: { campo: valor } }
  confirmed_at TEXT NOT NULL,
  PRIMARY KEY (destination_id, version_id)
);

-- O que foi (ou não) enviado: uma linha por execução e destino.
CREATE TABLE IF NOT EXISTS destination_sends (
  id TEXT PRIMARY KEY,
  destination_id TEXT NOT NULL REFERENCES destinations(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  status TEXT NOT NULL,            -- na_fila | enviado | erro | sem_escopo | aguardando_mapa | aguardando_revisao | bloqueado
  records INTEGER NOT NULL DEFAULT 0,
  result TEXT NOT NULL DEFAULT '[]',  -- JSON: ids criados no destino
  note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  sent_at TEXT,
  UNIQUE (destination_id, run_id)
);
CREATE INDEX IF NOT EXISTS idx_destination_sends ON destination_sends(destination_id, updated_at);

-- Bancos que já tinham versões substituídas antes desta tabela existir.
INSERT OR IGNORE INTO superseded_sources (source_id, superseded_at)
  SELECT ci.source_id, ci.superseded_at FROM connection_items ci
  WHERE ci.superseded_at IS NOT NULL AND ci.source_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM sources s WHERE s.id = ci.source_id);
`;

/** Colunas que chegaram depois da tabela: bancos antigos ganham a coluna; os novos já nascem com ela. */
const COLUNAS_NOVAS: [tabela: string, coluna: string, ddl: string][] = [
  ["sources", "scope", "TEXT"],
  ["sources", "scope_status", "TEXT"],
  ["sources", "scope_note", "TEXT"],
  ["connections", "scope_default", "TEXT NOT NULL DEFAULT '{}'"],
  ["connections", "scope_rules", "TEXT NOT NULL DEFAULT '[]'"],
  ["connection_runs", "warnings", "TEXT"],
  ["connection_items", "signature", "TEXT"],
];

function migrate(conn: Database.Database) {
  for (const [tabela, coluna, ddl] of COLUNAS_NOVAS) {
    const cols = conn.prepare(`PRAGMA table_info(${tabela})`).all() as { name: string }[];
    if (!cols.some((c) => c.name === coluna)) conn.exec(`ALTER TABLE ${tabela} ADD COLUMN ${coluna} ${ddl}`);
  }
}

/** Motivo gravado no upload manual e no site, que nascem sem escopo. */
export const ESCOPO_DO_ENVIO_MANUAL = "enviado à mão: defina o escopo para o item entrar no CSV";

/**
 * Item coletado de fonte conectada, mesmo depois que a fonte foi excluída e connection_items sumiu junto:
 * URL em origin fora de kind web (upload manual grava o nome do arquivo, que não tem "/", e site usa kind web).
 */
export const sqlFoiColetado = (t = "") =>
  `(${t}id IN (SELECT source_id FROM connection_items WHERE source_id IS NOT NULL)
  OR (${t}kind <> 'web' AND (${t}origin LIKE 'http://%' OR ${t}origin LIKE 'https://%')))`;

const globalForDb = globalThis as unknown as { __eaDb?: Database.Database };

export function db(): Database.Database {
  if (globalForDb.__eaDb) return globalForDb.__eaDb;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  const conn = new Database(DB_PATH);
  conn.pragma("journal_mode = WAL");
  conn.pragma("foreign_keys = ON");
  conn.pragma("busy_timeout = 5000");
  conn.exec(SCHEMA_SQL);
  // A aplicação e o worker podem abrir um banco antigo ao mesmo tempo.
  conn.transaction(() => {
    migrate(conn);
    // Nenhum conteúdo anterior ao escopo sai no CSV sem decisão: coletados, uploads manuais e sites.
    conn.exec(`UPDATE sources SET scope_status = 'needs_scope', scope_note = 'coletado antes da configuração de escopo'
      WHERE scope_status IS NULL AND ${sqlFoiColetado()}`);
    conn
      .prepare(`UPDATE sources SET scope_status = 'needs_scope', scope_note = ? WHERE scope_status IS NULL`)
      .run(ESCOPO_DO_ENVIO_MANUAL);
  }).immediate();
  globalForDb.__eaDb = conn;
  return conn;
}

export const now = () => new Date().toISOString();
export const newId = () => crypto.randomUUID();

export function parseJson<T>(value: string | null | undefined, fallback: T): T {
  if (value == null) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}
