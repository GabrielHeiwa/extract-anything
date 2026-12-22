/** Fila de jobs simples sobre o SQLite (sem Redis). Um único worker consome. */
import { db, newId, now, parseJson } from "./db";

export type JobType = "normalize" | "extract" | "send";
export const MAX_ATTEMPTS = 3;

export interface Job<P = Record<string, unknown>> {
  id: string;
  type: JobType;
  payload: P;
  attempts: number;
}

export function enqueue(type: JobType, payload: Record<string, unknown>) {
  const id = newId();
  db()
    .prepare("INSERT INTO jobs (id, type, payload, status, created_at) VALUES (?, ?, ?, 'queued', ?)")
    .run(id, type, JSON.stringify(payload), now());
  return id;
}

export function claimNext(type: JobType): Job | undefined {
  const row = db()
    .prepare(
      `UPDATE jobs SET status = 'running', locked_at = ?, attempts = attempts + 1
       WHERE id = (SELECT id FROM jobs WHERE type = ? AND status = 'queued' ORDER BY created_at LIMIT 1)
       RETURNING id, type, payload, attempts`,
    )
    .get(now(), type) as { id: string; type: JobType; payload: string; attempts: number } | undefined;
  if (!row) return undefined;
  return { ...row, payload: parseJson(row.payload, {}) };
}

export function completeJob(id: string) {
  db().prepare("UPDATE jobs SET status = 'done', finished_at = ?, error = NULL WHERE id = ?").run(now(), id);
}

/** Falha: volta para a fila até MAX_ATTEMPTS; depois fica como erro. */
export function failJob(job: Job, error: string): boolean {
  const retry = job.attempts < MAX_ATTEMPTS;
  db()
    .prepare("UPDATE jobs SET status = ?, error = ?, finished_at = ? WHERE id = ?")
    .run(retry ? "queued" : "error", error, retry ? null : now(), job.id);
  return retry;
}

/** Ao iniciar o worker, jobs que estavam rodando (worker caiu) voltam para a fila. */
export function requeueStale() {
  return db().prepare("UPDATE jobs SET status = 'queued', locked_at = NULL WHERE status = 'running'").run().changes;
}

export function queueStats() {
  return db()
    .prepare("SELECT type, status, COUNT(*) AS n FROM jobs GROUP BY type, status")
    .all() as { type: JobType; status: string; n: number }[];
}
