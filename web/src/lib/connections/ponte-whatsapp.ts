/**
 * Acesso do coletor `whatsapp` à ponte local do WhatsApp, só para leitura.
 *
 * Duas portas, as duas sem envio de mensagem:
 *  - o banco SQLite da ponte, aberto em modo somente leitura (`readonly` + `query_only`): nenhuma escrita passa;
 *  - a API HTTP local da ponte, por um cliente com lista fechada de rotas. A única liberada é `POST /media`
 *    (baixa a mídia de uma mensagem já recebida). Qualquer outra rota é recusada antes de chegar à rede.
 *
 * Nenhuma mensagem de erro leva o identificador da conversa, o caminho do disco ou o texto vindo da ponte.
 */
import Database from "better-sqlite3";
import path from "node:path";
import { ItemIgnorado, type ContextoDoColetor } from "./types";

/** As únicas rotas da ponte que o coletor chama. Nenhuma envia mensagem. */
export const ROTAS_DA_PONTE = ["POST /media"] as const;
export type RotaDaPonte = (typeof ROTAS_DA_PONTE)[number];

export const PONTE_PADRAO = "http://127.0.0.1:8765";
const LOCAIS = ["127.0.0.1", "localhost", "[::1]"];
/** Baixar uma mídia pode pedir o reenvio ao celular: espera mais que uma chamada comum. */
const ESPERA_MS = 120_000;

/** Endereço da ponte no web/.env. Só vale na própria máquina: a ponte não tem senha. */
export function enderecoDaPonte(env: ContextoDoColetor["env"]): URL {
  const bruto = env.COLETOR_WHATSAPP_PONTE?.trim() || PONTE_PADRAO;
  let url: URL;
  try {
    url = new URL(bruto);
  } catch {
    throw new Error("COLETOR_WHATSAPP_PONTE inválido no web/.env: use o endereço local da ponte, como http://127.0.0.1:8765.");
  }
  if (!ehLocal(url)) throw new Error(SO_LOCAL);
  return url;
}

const SO_LOCAL = "COLETOR_WHATSAPP_PONTE inválido no web/.env: a ponte só é chamada nesta máquina (http://127.0.0.1:porta).";
const ehLocal = (url: URL) =>
  url.protocol === "http:" && LOCAIS.includes(url.hostname) && url.pathname === "/" && !url.search && !url.username && !url.password;

/** Recusa de rota fora da lista: o coletor nunca envia mensagem. */
export class RotaRecusada extends Error {}

/**
 * Falhas definitivas que a ponte devolve (500 com um destes textos): a mensagem não existe mais ou não tem mais
 * mídia. Só essas pulam o áudio, e só com o texto exato da ponte: outra falha que cite "não encontrada" ou
 * "sem mídia" (sessão caída, servidor ocupado) é passageira. O texto da ponte não vai para a tela, só o motivo fixo.
 */
const DEFINITIVAS: [RegExp, string][] = [
  [/^Mensagem não encontrada\.$/, "a ponte não tem mais essa mensagem"],
  [/^Mensagem sem mídia\b/, "a mensagem não tem mais os dados para baixar o áudio"],
];

/**
 * Cliente da ponte. `pedir` só chama rota da lista e só numa ponte desta máquina; qualquer outra coisa lança erro
 * sem tocar na rede.
 * Falha definitiva do item (acima) vira ItemIgnorado: o áudio é pulado com aviso. Qualquer outra falha (ponte fora
 * do ar, 500 com outro texto, outro status) lança erro comum: a coleta para, o áudio não é gravado e a próxima
 * coleta tenta de novo do mesmo ponto.
 */
export function clienteDaPonte(base: URL, f: typeof fetch) {
  return async function pedir(rota: string, corpo: Record<string, unknown>, titulo: string): Promise<Record<string, unknown>> {
    if (!(ROTAS_DA_PONTE as readonly string[]).includes(rota)) {
      throw new RotaRecusada(`Rota ${rota} recusada: o coletor do WhatsApp só lê da ponte e nunca envia mensagem.`);
    }
    if (!ehLocal(base)) throw new RotaRecusada(SO_LOCAL);
    const [metodo, caminho] = rota.split(" ");
    const url = new URL(caminho, base);
    let res: Response;
    try {
      res = await f(url, {
        method: metodo,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(corpo),
        redirect: "error",
        signal: AbortSignal.timeout(ESPERA_MS),
      });
    } catch {
      throw new Error(`A ponte do WhatsApp não respondeu em ${url.host}: confira se ela está rodando.`);
    }
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    const erro = res.status === 500 && json && typeof json.error === "string" ? json.error : null;
    const definitiva = erro === null ? undefined : DEFINITIVAS.find(([re]) => re.test(erro))?.[1];
    if (definitiva) throw new ItemIgnorado(`${titulo} pulado: ${definitiva}.`);
    if (erro !== null) throw new Error(`A ponte do WhatsApp não conseguiu baixar um áudio (500): a coleta para e tenta de novo na próxima.`);
    if (!res.ok || !json) throw new Error(`A ponte do WhatsApp respondeu ${res.status} em ${rota}: confira a versão da ponte.`);
    return json;
  };
}

export type BancoDaPonte = Database.Database;

/** Abre o banco da ponte só para leitura. Quem chama fecha (`close`) no fim da coleta. */
export function abrirBancoDaPonte(dados: string): BancoDaPonte {
  try {
    const db = new Database(path.join(dados, "whatsapp.db"), { readonly: true, fileMustExist: true });
    db.pragma("query_only = ON");
    db.pragma("busy_timeout = 5000");
    return db;
  } catch (err) {
    const code = (err as { code?: string })?.code;
    throw new Error(`O banco da ponte do WhatsApp não pode ser lido${code ? ` (${code})` : ""}: confira COLETOR_WHATSAPP_DADOS.`);
  }
}
