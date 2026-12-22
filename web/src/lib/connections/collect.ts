/**
 * Uma coleta de uma fonte conectada: pede os itens novos ao coletor e manda cada item para a fila atual
 * (normalize → extract) como um conteúdo do projeto.
 *
 * Idempotência pela chave (fonte, id_externo, hash do conteúdo): item igual à versão mais recente não
 * reprocessa; item editado vira uma nova versão (novo conteúdo) e a anterior sai das listas do projeto.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { UPLOAD_DIR } from "../config";
import { newId, now, parseJson } from "../db";
import { kindFromFilename } from "../kinds";
import { enqueue } from "../queue";
import { insertSource } from "../repo";
import { sha256 } from "../stable";
import { coletorDe, COLETORES, type Coletores } from "./collectors";
import { resolverEscopo, type Escopo, type RegraDeEscopo } from "./escopo";
import {
  claimConnection,
  finishRun,
  getConnectionRow,
  insertItemVersion,
  latestItem,
  releaseConnection,
  startRun,
} from "./repo";
import type { ConnectionRow, ItemColetado } from "./types";

export interface DepsDaColeta {
  fetch?: typeof fetch;
  env?: Record<string, string | undefined>;
  coletores?: Coletores;
}

export type ResultadoDoItem = "novo" | "atualizado" | "igual";

const slug = (s: string) => s.replace(/[^\p{L}\p{N}._-]+/gu, "-").slice(0, 80) || "item";

async function conteudoDoItem(item: ItemColetado) {
  if (item.conteudo !== undefined) {
    return { buf: Buffer.from(item.conteudo, "utf8"), ext: "md", mime: "text/markdown" };
  }
  if (item.arquivo) {
    const ext = path.extname(item.arquivo).slice(1).toLowerCase();
    return { buf: await fs.readFile(item.arquivo), ext, mime: null };
  }
  throw new Error(`Item ${item.id_externo} veio sem conteúdo nem arquivo`);
}

/** Grava um item: igual à versão mais recente → nada; senão cria o conteúdo e a nova versão. */
export async function gravarItem(conn: ConnectionRow, runId: string, item: ItemColetado): Promise<ResultadoDoItem> {
  const { buf, ext, mime } = await conteudoDoItem(item);
  const hash = sha256(buf);
  const anterior = latestItem(conn.id, item.id_externo);
  if (anterior?.content_hash === hash) return "igual";

  const versao = (anterior?.version ?? 0) + 1;
  const fileName = `${slug(item.id_externo)}-v${versao}.${ext}`;
  const kind = kindFromFilename(fileName, mime);
  if (!kind || kind === "web") throw new Error(`Item ${item.id_externo}: formato .${ext} não suportado`);
  const sourceId = newId();
  const dir = path.join(UPLOAD_DIR, sourceId);
  await fs.mkdir(dir, { recursive: true });
  const filePath = path.join(dir, fileName);
  await fs.writeFile(filePath, buf);
  // Escopo decidido aqui, por código, com as regras da fonte (lidas agora: valem as mais recentes) e as labels
  // do item. Vai no mesmo INSERT do conteúdo, antes de qualquer job: o modelo nunca decide nem muda o escopo.
  const regrasDaFonte = getConnectionRow(conn.id) ?? conn;
  const escopo = resolverEscopo(
    parseJson<Escopo>(regrasDaFonte.scope_default, {}),
    parseJson<RegraDeEscopo[]>(regrasDaFonte.scope_rules, []),
    item.tags,
  );
  const source = insertSource({
    id: sourceId,
    projectId: conn.project_id,
    kind,
    name: versao > 1 ? `${item.titulo} (v${versao})` : item.titulo,
    origin: item.url,
    filePath,
    mime,
    size: buf.length,
    sha256: hash,
    scope:
      escopo.estado === "resolvido"
        ? { status: "resolved", escopo: escopo.escopo, note: escopo.origem }
        : { status: "needs_scope", escopo: null, note: escopo.motivo },
  });
  insertItemVersion(
    {
      connection_id: conn.id,
      external_id: item.id_externo,
      version: versao,
      content_hash: hash,
      source_id: source.id,
      run_id: runId,
      title: item.titulo,
      url: item.url,
      tags: JSON.stringify(item.tags),
      external_updated_at: item.atualizado_em,
    },
    anterior?.id,
  );
  enqueue("normalize", { sourceId: source.id });
  return anterior ? "atualizado" : "novo";
}

/** Tira segredos da mensagem de erro antes de gravar no banco (a tela mostra esse texto). */
function semSegredos(msg: string, env: Record<string, string | undefined>) {
  let out = msg;
  for (const [k, v] of Object.entries(env)) {
    if (v && v.length >= 8 && /TOKEN|KEY|SECRET|PASSWORD/i.test(k)) out = out.split(v).join("***");
  }
  return out;
}

/**
 * Roda uma coleta. Devolve null se a fonte já está coletando (ou não existe): nunca há duas coletas
 * da mesma fonte ao mesmo tempo.
 */
export async function coletar(connectionId: string, deps: DepsDaColeta = {}) {
  const env = deps.env ?? process.env;
  const inicio = now();
  if (!claimConnection(connectionId, inicio)) return null;
  const conn = getConnectionRow(connectionId)!;
  const runId = startRun(conn.id, inicio);
  const counts = { novos: 0, atualizados: 0, iguais: 0 };
  let cursor = conn.cursor;
  let erro: string | null = null;
  const avisos: string[] = [];
  try {
    const coletor = coletorDe(conn.type, deps.coletores ?? COLETORES);
    const config = coletor.validarConfig(parseJson(conn.config, {}));
    const lista = await coletor.listarNovos(config, conn.cursor, { fetch: deps.fetch ?? fetch, env });
    avisos.push(...(lista.avisos ?? []).map((a) => semSegredos(a, env)));
    for (const item of lista.itens) {
      const r = await gravarItem(conn, runId, item);
      if (r === "novo") counts.novos++;
      else if (r === "atualizado") counts.atualizados++;
      else counts.iguais++;
      if (!cursor || item.atualizado_em > cursor) cursor = item.atualizado_em;
    }
    // Tudo gravado: o cursor pula também o que o coletor leu e descartou. Com erro no meio, fica no
    // último item gravado, e a próxima coleta retoma dali.
    if (lista.cursor && (!cursor || lista.cursor > cursor)) cursor = lista.cursor;
  } catch (err) {
    erro = semSegredos((err as Error).message || String(err), env);
  } finally {
    finishRun(runId, counts, erro, avisos);
    releaseConnection(conn.id, cursor, conn.config, now());
  }
  return { runId, ...counts, erro, avisos };
}
