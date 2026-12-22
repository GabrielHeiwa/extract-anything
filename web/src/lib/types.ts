// JSON Schema arbitrário vindo do usuário: a estrutura é validada em tempo de execução (questionnaire.ts).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type JSONSchema = Record<string, any>;

export type SourceKind = "document" | "audio" | "video" | "web";
export type SourceStatus = "queued" | "normalizing" | "ready" | "error";
export type RunStatus = "queued" | "running" | "done" | "error";
export type RunMode = "incremental" | "full";
export type AnswerStatus = "answered" | "not_found" | "skipped";
export type Confidence = "high" | "medium" | "low";

export interface Project {
  id: string;
  name: string;
  description: string;
  active_version_id: string | null;
  created_at: string;
}

export interface SchemaVersion {
  id: string;
  project_id: string;
  version: number;
  schema: string;
  notes: string;
  created_at: string;
}

export interface Source {
  id: string;
  project_id: string;
  kind: SourceKind;
  name: string;
  origin: string;
  file_path: string | null;
  mime: string | null;
  size: number | null;
  sha256: string | null;
  status: SourceStatus;
  error: string | null;
  /** JSON { chave: valor }, gravado por código antes do modelo (lib/connections/escopo.ts). */
  scope: string | null;
  /** null = conteúdo enviado à mão (fora das regras de escopo das fontes conectadas). */
  scope_status: ScopeStatus | null;
  /** De onde veio o escopo, ou por que o item precisa de escopo. */
  scope_note: string | null;
  created_at: string;
  updated_at: string;
}

export type ScopeStatus = "resolved" | "needs_scope";

export interface Segment {
  loc: string;
  text: string;
}

export interface Normalization {
  sha256: string;
  kind: SourceKind;
  segments: Segment[];
  meta: Record<string, unknown>;
}

export interface Run {
  id: string;
  project_id: string;
  source_id: string;
  version_id: string;
  mode: RunMode;
  status: RunStatus;
  error: string | null;
  warnings: string;
  stats: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface Evidence {
  quote: string;
  location: string;
  /** exact = trecho encontrado literalmente; fuzzy = aproximado; none = não encontrado */
  match?: "exact" | "fuzzy" | "none";
}

export interface AnswerRow {
  id: string;
  run_id: string;
  source_id: string;
  version_id: string;
  question_key: string;
  definition_hash: string;
  status: AnswerStatus;
  value: string | null;
  original_value: string | null;
  evidence: string;
  confidence: Confidence | null;
  confidence_reasons: string;
  reused_from: string | null;
  reviewed: number;
  created_at: string;
  updated_at: string;
}
