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
  type TEXT NOT NULL,              -- normalize | extract
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL,
  locked_at TEXT,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(type, status, created_at);
`;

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
