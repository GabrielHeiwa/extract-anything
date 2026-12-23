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
  if (url.protocol !== "http:" || !LOCAIS.includes(url.hostname) || url.pathname !== "/" || url.search || url.username) {
    throw new Error("COLETOR_WHATSAPP_PONTE inválido no web/.env: a ponte só é chamada nesta máquina (http://127.0.0.1:porta).");
  }
  return url;
}

/** Recusa de rota fora da lista: o coletor nunca envia mensagem. */
export class RotaRecusada extends Error {}

/** Motivos conhecidos que a ponte devolve; o resto vira um motivo genérico (o texto da ponte não vai para a tela). */
const MOTIVOS: [RegExp, string][] = [
  [/não encontrada/i, "a ponte não tem mais essa mensagem"],
  [/sem mídia/i, "a mensagem não tem mais os dados para baixar o áudio"],
];

/**
 * Cliente da ponte. `pedir` só chama rota da lista; qualquer outra lança `RotaRecusada` sem tocar na rede.
 * Erro da ponte (resposta 500) vira ItemIgnorado: o item é pulado com aviso e volta na janela da próxima coleta.
 * Ponte fora do ar ou resposta estranha lança erro comum: a coleta para e o cursor não anda.
 */
export function clienteDaPonte(base: URL, f: typeof fetch) {
  return async function pedir(rota: string, corpo: Record<string, unknown>, titulo: string): Promise<Record<string, unknown>> {
    if (!(ROTAS_DA_PONTE as readonly string[]).includes(rota)) {
      throw new RotaRecusada(`Rota ${rota} recusada: o coletor do WhatsApp só lê da ponte e nunca envia mensagem.`);
    }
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
    if (res.status === 500 && json && typeof json.error === "string") {
      const motivo = MOTIVOS.find(([re]) => re.test(json.error as string))?.[1] ?? "a ponte não conseguiu baixar o áudio";
      throw new ItemIgnorado(`${titulo} pulado: ${motivo}.`);
    }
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
