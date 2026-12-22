/**
 * Uma coleta de uma fonte conectada: pede os itens novos ao coletor e manda cada item para a fila atual
 * (normalize → extract) como um conteúdo do projeto.
 *
 * Idempotência pela chave (fonte, id_externo, hash do conteúdo): item igual à versão mais recente não
 * reprocessa; item editado vira uma nova versão (novo conteúdo) e a anterior sai das listas do projeto.
 */
import { createHash } from "node:crypto";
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
  updateItemSignature,
} from "./repo";
import type { SourceKind } from "../types";
import { ItemIgnorado, type ArquivoDoItem, type ConnectionItemRow, type ConnectionRow, type ItemColetado } from "./types";

export interface DepsDaColeta {
  fetch?: typeof fetch;
  env?: Record<string, string | undefined>;
  coletores?: Coletores;
}

export type ResultadoDoItem = "novo" | "atualizado" | "igual";

const slug = (s: string) => s.replace(/[^\p{L}\p{N}._-]+/gu, "-").slice(0, 80) || "item";

/** Tamanho do pedaço lido de cada vez: o arquivo nunca fica inteiro na memória. */
export const PEDACO = 1 << 20;

const codigoDoErro = (err: unknown) => (err as NodeJS.ErrnoException)?.code ?? "erro de leitura";

/**
 * Copia o arquivo do item para `destino` em pedaços, calculando o hash no caminho. Passou do teto ou falhou a
 * leitura: ItemIgnorado, com o título do item e sem caminho do disco.
 */
async function copiarArquivo(item: ItemColetado, arquivo: ArquivoDoItem, destino: string) {
  const fh = await arquivo.abrir();
  try {
    const out = await fs.open(destino, "wx");
    try {
      const hash = createHash("sha256");
      const buf = Buffer.allocUnsafe(PEDACO);
      let tamanho = 0;
      for (;;) {
        let lidos: number;
        try {
          ({ bytesRead: lidos } = await fh.read(buf, 0, PEDACO, null));
        } catch (err) {
          throw new ItemIgnorado(`Arquivo ${item.titulo} pulado: falha ao ler (${codigoDoErro(err)}).`);
        }
        if (!lidos) break;
        tamanho += lidos;
        if (tamanho > arquivo.maxBytes) {
          throw new ItemIgnorado(`Arquivo ${item.titulo} pulado: passou do teto de ${Math.floor(arquivo.maxBytes / 2 ** 20)} MB.`);
        }
        const pedaco = buf.subarray(0, lidos);
        hash.update(pedaco);
        await out.write(pedaco);
      }
      return { hash: hash.digest("hex"), tamanho };
    } finally {
      await out.close();
    }
  } finally {
    await fh.close();
  }
}

interface ConteudoLido {
  hash: string;
  tamanho: number;
  ext: string;
  mime: string | null;
  /** Texto do item, gravado só se for uma versão nova. */
  buf?: Buffer;
  /** Cópia provisória do arquivo dentro de UPLOAD_DIR (mesmo disco: o rename no fim é barato). */
  provisorio?: string;
}

async function lerConteudo(item: ItemColetado): Promise<ConteudoLido> {
  if (item.conteudo !== undefined) {
    const buf = Buffer.from(item.conteudo, "utf8");
    return { hash: sha256(buf), tamanho: buf.length, ext: "md", mime: "text/markdown", buf };
  }
  if (item.arquivo) {
    await fs.mkdir(UPLOAD_DIR, { recursive: true });
    const provisorio = path.join(UPLOAD_DIR, `.coleta-${newId()}.tmp`);
    try {
      return { ...(await copiarArquivo(item, item.arquivo, provisorio)), ext: item.arquivo.ext, mime: null, provisorio };
    } catch (err) {
      await fs.rm(provisorio, { force: true });
      throw err;
    }
  }
  throw new Error(`Item ${item.id_externo} veio sem conteúdo nem arquivo`);
}

/** Grava um item: igual à versão mais recente → nada; senão cria o conteúdo e a nova versão. */
export async function gravarItem(conn: ConnectionRow, runId: string, item: ItemColetado): Promise<ResultadoDoItem> {
  const anterior = latestItem(conn.id, item.id_externo);
  // Mesma assinatura (tamanho e datas do arquivo) da última leitura: nada mudou, nem abre o arquivo.
  if (item.assinatura && anterior?.signature === item.assinatura) return "igual";

  const lido = await lerConteudo(item);
  const { hash, ext, mime } = lido;
  try {
    if (anterior?.content_hash === hash) {
      if (item.assinatura) updateItemSignature(anterior.id, item.assinatura);
      return "igual";
    }
    const versao = (anterior?.version ?? 0) + 1;
    const fileName = `${slug(item.id_externo)}-v${versao}.${ext}`;
    const kind = kindFromFilename(fileName, mime);
    if (!kind || kind === "web") throw new Error(`Item ${item.id_externo}: formato .${ext} não suportado`);
    const sourceId = newId();
    const dir = path.join(UPLOAD_DIR, sourceId);
    await fs.mkdir(dir, { recursive: true });
    const filePath = path.join(dir, fileName);
    if (lido.provisorio) await fs.rename(lido.provisorio, filePath);
    else await fs.writeFile(filePath, lido.buf!);
    gravarFonte(conn, runId, item, { anterior, versao, sourceId, kind, filePath, mime, tamanho: lido.tamanho, hash });
    return anterior ? "atualizado" : "novo";
  } finally {
    // Depois do rename o provisório já não existe; nos outros casos (igual, formato, erro) ele sai aqui.
    if (lido.provisorio) await fs.rm(lido.provisorio, { force: true });
  }
}

function gravarFonte(
  conn: ConnectionRow,
  runId: string,
  item: ItemColetado,
  v: {
    anterior: ConnectionItemRow | undefined;
    versao: number;
    sourceId: string;
    kind: SourceKind;
    filePath: string;
    mime: string | null;
    tamanho: number;
    hash: string;
  },
) {
  const { anterior, versao, sourceId, kind, filePath, mime, hash } = v;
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
    size: v.tamanho,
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
      signature: item.assinatura ?? null,
    },
    anterior?.id,
  );
  enqueue("normalize", { sourceId: source.id });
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
      let r: ResultadoDoItem;
      try {
        r = await gravarItem(conn, runId, item);
      } catch (err) {
        // Um item ilegível não barra os outros: vira aviso e a coleta segue.
        if (!(err instanceof ItemIgnorado)) throw err;
        avisos.push(semSegredos(err.message, env));
        continue;
      }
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
