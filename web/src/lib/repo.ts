/** Acesso a dados (SQLite). */
import type { Escopo } from "./connections/escopo";
import { ESCOPO_DO_ENVIO_MANUAL, db, newId, now, parseJson } from "./db";
import { parseQuestionnaire, type Questionnaire } from "./questionnaire";
import type {
  AnswerRow,
  Normalization,
  Project,
  Run,
  RunMode,
  SchemaVersion,
  ScopeStatus,
  Segment,
  Source,
  SourceKind,
} from "./types";

// ---------- projetos ----------
export function listProjects() {
  return db()
    .prepare(
      `SELECT p.*, (SELECT COUNT(*) FROM sources s WHERE s.project_id = p.id) AS source_count,
              (SELECT version FROM schema_versions v WHERE v.id = p.active_version_id) AS active_version
       FROM projects p ORDER BY p.created_at DESC`,
    )
    .all() as (Project & { source_count: number; active_version: number | null })[];
}

export function getProject(id: string) {
  return db().prepare("SELECT * FROM projects WHERE id = ?").get(id) as Project | undefined;
}

export function createProject(name: string, description = "", schema?: unknown): Project {
  const id = newId();
  const tx = db().transaction(() => {
    db().prepare("INSERT INTO projects (id, name, description, created_at) VALUES (?, ?, ?, ?)").run(
      id,
      name,
      description,
      now(),
    );
    if (schema) createVersion(id, schema, "Versão inicial", true);
  });
  tx();
  return getProject(id)!;
}

export function updateProject(id: string, fields: { name?: string; description?: string; active_version_id?: string }) {
  const p = getProject(id);
  if (!p) return undefined;
  db()
    .prepare("UPDATE projects SET name = ?, description = ?, active_version_id = ? WHERE id = ?")
    .run(fields.name ?? p.name, fields.description ?? p.description, fields.active_version_id ?? p.active_version_id, id);
  return getProject(id);
}

export function deleteProject(id: string) {
  db().prepare("DELETE FROM projects WHERE id = ?").run(id);
}

// ---------- versões ----------
export function listVersions(projectId: string) {
  return db()
    .prepare("SELECT * FROM schema_versions WHERE project_id = ? ORDER BY version DESC")
    .all(projectId) as SchemaVersion[];
}

export function getVersion(id: string) {
  return db().prepare("SELECT * FROM schema_versions WHERE id = ?").get(id) as SchemaVersion | undefined;
}

export function loadQuestionnaire(version: SchemaVersion): Questionnaire {
  return parseQuestionnaire(JSON.parse(version.schema));
}

/** Cria uma nova versão (imutável). Valida o questionário antes de salvar. */
export function createVersion(projectId: string, schema: unknown, notes = "", activate = true): SchemaVersion {
  parseQuestionnaire(schema as Record<string, unknown>);
  const id = newId();
  const tx = db().transaction(() => {
    const row = db()
      .prepare("SELECT COALESCE(MAX(version), 0) + 1 AS next FROM schema_versions WHERE project_id = ?")
      .get(projectId) as { next: number };
    db()
      .prepare("INSERT INTO schema_versions (id, project_id, version, schema, notes, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, projectId, row.next, JSON.stringify(schema, null, 2), notes, now());
    if (activate) db().prepare("UPDATE projects SET active_version_id = ? WHERE id = ?").run(id, projectId);
  });
  tx();
  return getVersion(id)!;
}

// ---------- conteúdos ----------
/**
 * Conteúdos do projeto. Versões antigas de itens de fonte conectada (substituídas por uma edição na origem)
 * ficam fora da lista, do dashboard e do reprocessamento; `includeSuperseded` traz todas.
 */
export function listSources(projectId: string, opts: { includeSuperseded?: boolean } = {}) {
  const superseded = opts.includeSuperseded
    ? ""
    : "AND NOT EXISTS (SELECT 1 FROM superseded_sources ss WHERE ss.source_id = s.id)";
  return db()
    .prepare(
      `SELECT s.*,
        (SELECT r.status FROM runs r WHERE r.source_id = s.id ORDER BY r.created_at DESC LIMIT 1) AS last_run_status,
        (SELECT v.version FROM runs r JOIN schema_versions v ON v.id = r.version_id
           WHERE r.source_id = s.id ORDER BY r.created_at DESC LIMIT 1) AS last_run_version
       FROM sources s WHERE s.project_id = ? ${superseded} ORDER BY s.created_at DESC`,
    )
    .all(projectId) as (Source & { last_run_status: string | null; last_run_version: number | null })[];
}

export function getSource(id: string) {
  return db().prepare("SELECT * FROM sources WHERE id = ?").get(id) as Source | undefined;
}

export function insertSource(s: {
  id?: string;
  projectId: string;
  kind: SourceKind;
  name: string;
  origin: string;
  filePath?: string | null;
  mime?: string | null;
  size?: number | null;
  sha256?: string | null;
  /**
   * Escopo decidido por código na coleta. Vai no mesmo INSERT: o conteúdo já nasce com ele, antes de qualquer extração.
   * Sem ele (upload manual ou site), o conteúdo nasce em "precisa de escopo" e fica fora do CSV até alguém decidir.
   */
  scope?: { status: ScopeStatus; escopo: Escopo | null; note: string };
}): Source {
  const id = s.id ?? newId();
  const ts = now();
  const scope = s.scope ?? { status: "needs_scope", escopo: null, note: ESCOPO_DO_ENVIO_MANUAL };
  db()
    .prepare(
      `INSERT INTO sources (id, project_id, kind, name, origin, file_path, mime, size, sha256, status,
         scope, scope_status, scope_note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      s.projectId,
      s.kind,
      s.name,
      s.origin,
      s.filePath ?? null,
      s.mime ?? null,
      s.size ?? null,
      s.sha256 ?? null,
      scope.escopo ? JSON.stringify(scope.escopo) : null,
      scope.status,
      scope.note,
      ts,
      ts,
    );
  return getSource(id)!;
}

/**
 * Decisão humana do escopo de um item que ficou em "precisa de escopo". Só vale para item pendente:
 * devolve false se o item não existe ou já tem escopo. O modelo nunca chega aqui.
 */
export function decideScope(sourceId: string, escopo: Escopo, note: string): boolean {
  const r = db()
    .prepare(
      `UPDATE sources SET scope = ?, scope_status = 'resolved', scope_note = ?, updated_at = ?
       WHERE id = ? AND scope_status = 'needs_scope'`,
    )
    .run(JSON.stringify(escopo), note, now(), sourceId);
  return r.changes > 0;
}

/** Escopo gravado no conteúdo, já lido do JSON. */
export function scopeOf(s: Pick<Source, "scope">): Escopo | null {
  return s.scope ? parseJson<Escopo>(s.scope, {}) : null;
}

export function updateSource(id: string, fields: Partial<Pick<Source, "status" | "error" | "sha256" | "name">>) {
  const s = getSource(id);
  if (!s) return;
  db()
    .prepare("UPDATE sources SET status = ?, error = ?, sha256 = ?, name = ?, updated_at = ? WHERE id = ?")
    .run(
      fields.status ?? s.status,
      fields.error === undefined ? s.error : fields.error,
      fields.sha256 ?? s.sha256,
      fields.name ?? s.name,
      now(),
      id,
    );
}

export function deleteSource(id: string) {
  db().prepare("DELETE FROM sources WHERE id = ?").run(id);
}

// ---------- normalização ----------
export function getNormalization(sha: string | null): Normalization | undefined {
  if (!sha) return undefined;
  const row = db().prepare("SELECT * FROM normalizations WHERE sha256 = ?").get(sha) as
    | { sha256: string; kind: SourceKind; segments: string; meta: string }
    | undefined;
  if (!row) return undefined;
  return { sha256: row.sha256, kind: row.kind, segments: parseJson<Segment[]>(row.segments, []), meta: parseJson(row.meta, {}) };
}

export function saveNormalization(n: Normalization) {
  db()
    .prepare(
      `INSERT INTO normalizations (sha256, kind, segments, meta, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(sha256) DO UPDATE SET segments = excluded.segments, meta = excluded.meta`,
    )
    .run(n.sha256, n.kind, JSON.stringify(n.segments), JSON.stringify(n.meta), now());
}

// ---------- execuções ----------
export function createRun(sourceId: string, versionId: string, mode: RunMode): Run {
  const source = getSource(sourceId)!;
  const id = newId();
  db()
    .prepare(
      `INSERT INTO runs (id, project_id, source_id, version_id, mode, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'queued', ?)`,
    )
    .run(id, source.project_id, sourceId, versionId, mode, now());
  return getRun(id)!;
}

export function getRun(id: string) {
  return db().prepare("SELECT * FROM runs WHERE id = ?").get(id) as Run | undefined;
}

export function updateRun(id: string, fields: Partial<Pick<Run, "status" | "error" | "warnings" | "stats" | "started_at" | "finished_at">>) {
  const r = getRun(id);
  if (!r) return;
  const m = { ...r, ...fields };
  db()
    .prepare("UPDATE runs SET status = ?, error = ?, warnings = ?, stats = ?, started_at = ?, finished_at = ? WHERE id = ?")
    .run(m.status, m.error, m.warnings, m.stats, m.started_at, m.finished_at, id);
}

export function listRunsForSource(sourceId: string) {
  return db()
    .prepare(
      `SELECT r.*, v.version FROM runs r JOIN schema_versions v ON v.id = r.version_id
       WHERE r.source_id = ? ORDER BY r.created_at DESC`,
    )
    .all(sourceId) as (Run & { version: number })[];
}

/** Última execução concluída de cada conteúdo para uma versão. */
export function latestDoneRuns(versionId: string) {
  return db()
    .prepare(
      `SELECT * FROM (
         SELECT r.*, ROW_NUMBER() OVER (PARTITION BY r.source_id ORDER BY r.created_at DESC) AS rn
         FROM runs r WHERE r.version_id = ? AND r.status = 'done'
           -- Versão antiga de item de fonte conectada não conta no dashboard nem na tabela/CSV.
           AND NOT EXISTS (SELECT 1 FROM superseded_sources ss WHERE ss.source_id = r.source_id)
       ) WHERE rn = 1`,
    )
    .all(versionId) as Run[];
}

/** Há execução pendente/rodando para o conteúdo? */
export function hasPendingRun(sourceId: string, versionId: string) {
  const row = db()
    .prepare("SELECT 1 FROM runs WHERE source_id = ? AND version_id = ? AND status IN ('queued','running') LIMIT 1")
    .get(sourceId, versionId);
  return Boolean(row);
}

// ---------- respostas ----------
export function answersForRun(runId: string) {
  return db().prepare("SELECT * FROM answers WHERE run_id = ?").all(runId) as AnswerRow[];
}

/** Resposta reaproveitável: mesma pergunta (hash) sobre o mesmo conteúdo. Revisões humanas têm prioridade. */
export function findReusableAnswer(sourceId: string, definitionHash: string) {
  return db()
    .prepare(
      `SELECT a.* FROM answers a JOIN runs r ON r.id = a.run_id
       WHERE a.source_id = ? AND a.definition_hash = ? AND a.status IN ('answered','not_found')
       ORDER BY a.reviewed DESC, a.updated_at DESC LIMIT 1`,
    )
    .get(sourceId, definitionHash) as AnswerRow | undefined;
}

export function reusableHashes(sourceId: string): Set<string> {
  const rows = db()
    .prepare("SELECT DISTINCT definition_hash FROM answers WHERE source_id = ? AND status IN ('answered','not_found')")
    .all(sourceId) as { definition_hash: string }[];
  return new Set(rows.map((r) => r.definition_hash));
}

export function insertAnswer(a: Omit<AnswerRow, "id" | "created_at" | "updated_at">) {
  const ts = now();
  db()
    .prepare(
      `INSERT INTO answers (id, run_id, source_id, version_id, question_key, definition_hash, status, value, original_value,
         evidence, confidence, confidence_reasons, reused_from, reviewed, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(run_id, question_key) DO UPDATE SET status = excluded.status, value = excluded.value,
         evidence = excluded.evidence, confidence = excluded.confidence, confidence_reasons = excluded.confidence_reasons,
         reused_from = excluded.reused_from, reviewed = excluded.reviewed, updated_at = excluded.updated_at`,
    )
    .run(
      newId(),
      a.run_id,
      a.source_id,
      a.version_id,
      a.question_key,
      a.definition_hash,
      a.status,
      a.value,
      a.original_value,
      a.evidence,
      a.confidence,
      a.confidence_reasons,
      a.reused_from,
      a.reviewed,
      ts,
      ts,
    );
}

/** Revisão humana: grava o novo valor preservando o original do modelo. */
export function reviewAnswer(runId: string, key: string, definitionHash: string, value: unknown) {
  const run = getRun(runId)!;
  const existing = db().prepare("SELECT * FROM answers WHERE run_id = ? AND question_key = ?").get(runId, key) as
    | AnswerRow
    | undefined;
  const json = value === undefined ? null : JSON.stringify(value);
  if (existing) {
    db()
      .prepare(
        `UPDATE answers SET value = ?, status = ?, reviewed = 1,
           original_value = COALESCE(original_value, ?), updated_at = ? WHERE id = ?`,
      )
      .run(json, json === null ? "not_found" : "answered", existing.value, now(), existing.id);
  } else {
    insertAnswer({
      run_id: runId,
      source_id: run.source_id,
      version_id: run.version_id,
      question_key: key,
      definition_hash: definitionHash,
      status: json === null ? "not_found" : "answered",
      value: json,
      original_value: null,
      evidence: "[]",
      confidence: null,
      confidence_reasons: JSON.stringify(["preenchido manualmente na revisão"]),
      reused_from: null,
      reviewed: 1,
    });
  }
}
