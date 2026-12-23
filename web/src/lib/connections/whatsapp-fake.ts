/**
 * Ponte local do WhatsApp simulada para os testes: um banco com o mesmo esquema da ponte e uma API falsa que registra
 * cada chamada. Conversas, pessoas e mensagens fictícias.
 */
import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const GRUPO = "grupo-teste@g.us";
export const ANA = "ana-exemplo@s.whatsapp.net";
export const BRUNO = "bruno-exemplo@lid";
export const SEM_NOME = "pessoa-sem-nome@s.whatsapp.net";

export interface MensagemFalsa {
  id: string;
  /** "AAAA-MM-DD HH:MM" no horário de Brasília (UTC-3). */
  quando: string;
  de?: string;
  eu?: boolean;
  texto?: string;
  midia?: "audio" | "image" | "document";
  mimetype?: string;
  arquivo?: string;
  duracao?: number;
  /** Áudio já baixado pela ponte: grava o arquivo em media/ e o caminho na mensagem. */
  baixado?: string;
}

export const ts = (quando: string) => Date.parse(`${quando.replace(" ", "T")}:00-03:00`) / 1000;

/** Pasta de dados da ponte com o banco (mesmas tabelas e colunas da ponte) e as mensagens dadas. */
export function ponteComMensagens(mensagens: MensagemFalsa[], conversa = GRUPO) {
  const dados = fs.mkdtempSync(path.join(os.tmpdir(), "ea-ponte-"));
  fs.mkdirSync(path.join(dados, "media"));
  const db = new Database(path.join(dados, "whatsapp.db"));
  db.exec(`
    CREATE TABLE chats (jid TEXT PRIMARY KEY, name TEXT, is_group INTEGER NOT NULL DEFAULT 0, last_ts INTEGER, unread INTEGER, archived INTEGER);
    CREATE TABLE contacts (jid TEXT PRIMARY KEY, lid TEXT, pn TEXT, name TEXT, notify TEXT, verified_name TEXT);
    CREATE TABLE messages (chat_jid TEXT NOT NULL, id TEXT NOT NULL, remote_jid TEXT, from_me INTEGER NOT NULL DEFAULT 0,
      sender TEXT, push_name TEXT, ts INTEGER NOT NULL, type TEXT, text TEXT, media_type TEXT, mimetype TEXT, file_name TEXT,
      duration INTEGER, quoted_id TEXT, raw TEXT, media_path TEXT, transcript TEXT, transcript_meta TEXT, PRIMARY KEY (chat_jid, id));
    CREATE TABLE notify_outbox (message_id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, next_at INTEGER NOT NULL);
  `);
  db.prepare("INSERT INTO chats (jid, name, is_group) VALUES (?, 'Grupo de teste', 1)").run(conversa);
  db.prepare("INSERT INTO contacts (jid, name) VALUES (?, 'Ana Exemplo')").run(ANA);
  db.prepare("INSERT INTO contacts (jid, lid, notify) VALUES ('bruno-exemplo@s.whatsapp.net', ?, 'Bruno')").run(BRUNO);
  db.close();
  const ponte = { dados, conversa, gravar: (m: MensagemFalsa[]) => gravar(ponte, m) };
  gravar(ponte, mensagens);
  return ponte;
}

function gravar(ponte: { dados: string; conversa: string }, mensagens: MensagemFalsa[]) {
  const db = new Database(path.join(ponte.dados, "whatsapp.db"));
  const ins = db.prepare(
    `INSERT OR REPLACE INTO messages (chat_jid, id, from_me, sender, ts, type, text, media_type, mimetype, file_name, duration, raw, media_path)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const m of mensagens) {
    let caminho: string | null = null;
    if (m.baixado !== undefined) {
      caminho = path.join(ponte.dados, "media", `${m.id}.ogg`);
      fs.writeFileSync(caminho, m.baixado);
    }
    ins.run(
      ponte.conversa, m.id, m.eu ? 1 : 0, m.eu ? "me" : (m.de ?? ANA), ts(m.quando), m.midia ? `${m.midia}Message` : "conversation",
      m.texto ?? null, m.midia ?? null, m.mimetype ?? (m.midia === "audio" ? "audio/ogg; codecs=opus" : null), m.arquivo ?? null,
      m.duracao ?? null, m.midia ? "{}" : null, caminho,
    );
  }
  db.close();
}

export interface Chamada {
  metodo: string;
  url: string;
  corpo: Record<string, unknown>;
}

/**
 * API falsa da ponte. `POST /media` grava o áudio em media/ e devolve o caminho, como a ponte de verdade; as
 * outras rotas da ponte existem aqui (inclusive uma de envio) só para o teste provar que o coletor nunca as chama.
 */
export function apiDaPonte(dados: string, opcoes: { foraDoAr?: boolean; erro?: string; caminho?: string } = {}) {
  const chamadas: Chamada[] = [];
  const f = (async (entrada: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(entrada));
    const corpo = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    chamadas.push({ metodo: init?.method ?? "GET", url: url.href, corpo });
    if (opcoes.foraDoAr) throw new TypeError("fetch failed");
    const json = (status: number, v: unknown) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
    if (opcoes.erro) return json(500, { error: opcoes.erro });
    if (`${init?.method} ${url.pathname}` === "POST /media") {
      const caminho = opcoes.caminho ?? path.join(dados, "media", `${corpo.id}.ogg`);
      fs.writeFileSync(caminho, `áudio fictício ${corpo.id}`);
      return json(200, { path: caminho });
    }
    if (`${init?.method} ${url.pathname}` === "POST /send") return json(200, { enviado: true });
    return new Response(null, { status: 404 });
  }) as typeof fetch;
  return { fetch: f, chamadas };
}

export const ambiente = (dados: string, extra: Record<string, string> = {}) => ({
  COLETOR_WHATSAPP_DADOS: dados,
  COLETOR_WHATSAPP_CONVERSAS: `time=${GRUPO}`,
  ...extra,
});
