import path from "node:path";

// turbopackIgnore: caminho de dados em runtime, não deve entrar no file tracing do build.
export const DATA_DIR = path.resolve(/*turbopackIgnore: true*/ process.env.DATA_DIR ?? path.join(process.cwd(), "..", "data"));
export const UPLOAD_DIR = path.join(DATA_DIR, "uploads");
export const DB_PATH = path.join(DATA_DIR, "extract-anything.db");
export const INGEST_URL = (process.env.INGEST_URL ?? "http://127.0.0.1:8001").replace(/\/$/, "");
export const OPENAI_MODEL = process.env.OPENAI_MODEL ?? "gpt-4.1-mini";
export const CONSISTENCY_TEMPERATURE = Number(process.env.CONSISTENCY_TEMPERATURE ?? 1);
export const MAX_CONTENT_CHARS = Number(process.env.MAX_CONTENT_CHARS ?? 400_000);
export const EXTRACT_CONCURRENCY = Number(process.env.EXTRACT_CONCURRENCY ?? 3);
/** Máximo de perguntas enviadas numa mesma chamada ao LLM. */
export const QUESTIONS_PER_CALL = 25;
