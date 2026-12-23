/**
 * Coletor `canal-openbot`: transforma as mensagens de um canal do OpenBot em conteúdos markdown, um por dia ou um
 * por conversa, com autor, data e hora de cada mensagem.
 *
 * O OpenBot não tem uma API de canais para fora: o coletor lê a exportação do canal, um arquivo JSON Lines
 * `<apelido>.jsonl` na pasta liberada em `COLETOR_CANAL_OPENBOT_PASTA` (web/.env). Cada linha é uma mensagem:
 *
 *   {"id": "...", "data": "2026-03-02T12:15:00Z", "autor": "...", "texto": "...", "conversa": "..."}
 *
 * `id`, `data` (ISO) e `texto` são obrigatórios; `autor` e `conversa` (o assunto ou a conversa dentro do canal),
 * opcionais. Mensagem editada entra de novo no fim do arquivo com o mesmo `id`: vale a última linha.
 *
 * Quais canais podem ser lidos fica em `COLETOR_CANAL_OPENBOT_CANAIS`, vazio por padrão: sem a lista, nada é
 * coletado. O arquivo é aberto como na fonte `pasta`: sem seguir link, dentro da pasta liberada, sem caminho do
 * disco nas mensagens. A exportação é lida inteira a cada coleta e a coleta descarta o que não mudou (hash): uma
 * falha no meio não perde nada, porque a próxima coleta lê tudo de novo.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { inteiroDoAmbiente } from "./ambiente";
import { dataBR, relogioDoFuso } from "./fuso";
import { abrirNaRaiz } from "./pasta";
import { semSegredosNoTexto } from "./segredos";
import { ConfigInvalida, ItemIgnorado, type Coletor, type ContextoDoColetor, type ItemColetado, type ListaDoColetor } from "./types";

export interface ConfigCanal {
  /** Apelido do canal em COLETOR_CANAL_OPENBOT_CANAIS (e nome do arquivo da exportação). */
  canal: string;
  /** Um conteúdo por dia ou um por conversa do canal. */
  agrupar: "dia" | "conversa";
}

export const MAX_MB_DA_EXPORTACAO = 25;
const APELIDO = /^[a-z][a-z0-9_-]{0,39}$/;
const SEM_CONVERSA = "sem conversa";
const MAX_LINHAS_NO_AVISO = 5;

export const FALTA_PASTA =
  "Falta COLETOR_CANAL_OPENBOT_PASTA no web/.env: a pasta onde ficam as exportações dos canais (<apelido>.jsonl).";

export function validarConfigCanal(raw: unknown): ConfigCanal {
  const c = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const problems: string[] = [];
  const canal = typeof c.canal === "string" ? c.canal.trim().toLowerCase() : "";
  if (!APELIDO.test(canal)) {
    problems.push('config.canal: o apelido do canal em COLETOR_CANAL_OPENBOT_CANAIS (web/.env), com letras minúsculas, números, "-" ou "_", começando por letra');
  }
  const agrupar = c.agrupar ?? "dia";
  if (agrupar !== "dia" && agrupar !== "conversa") problems.push('config.agrupar: "dia" ou "conversa"');
  if (problems.length) throw new ConfigInvalida(problems);
  return { canal, agrupar: agrupar as ConfigCanal["agrupar"] };
}

export function limitesDoCanal(env: ContextoDoColetor["env"]) {
  const pasta = env.COLETOR_CANAL_OPENBOT_PASTA?.trim();
  if (!pasta) throw new Error(FALTA_PASTA);
  const canais = (env.COLETOR_CANAL_OPENBOT_CANAIS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  const ruim = canais.findIndex((c) => !APELIDO.test(c));
  if (ruim >= 0) {
    throw new Error(`COLETOR_CANAL_OPENBOT_CANAIS inválido no web/.env (item ${ruim + 1}): use apelidos separados por vírgula.`);
  }
  return {
    pasta,
    canais: new Set(canais),
    relogio: relogioDoFuso(env, "COLETOR_CANAL_OPENBOT_FUSO"),
    maxBytes: inteiroDoAmbiente(env, "COLETOR_CANAL_OPENBOT_MAX_MB", MAX_MB_DA_EXPORTACAO, 1, 2048) * 2 ** 20,
  };
}

interface MensagemDoCanal {
  id: string;
  ms: number;
  autor: string;
  texto: string;
  conversa: string;
}

/** Mensagens válidas da exportação (a última linha de cada id vence) e os números das linhas puladas. */
export function lerExportacao(texto: string) {
  const mensagens = new Map<string, MensagemDoCanal>();
  const puladas: number[] = [];
  texto.split("\n").forEach((linha, i) => {
    if (!linha.trim()) return;
    let o: Record<string, unknown>;
    try {
      o = JSON.parse(linha);
    } catch {
      puladas.push(i + 1);
      return;
    }
    const ms = typeof o?.data === "string" ? Date.parse(o.data) : NaN;
    const opcional = (v: unknown) => v === undefined || v === null || typeof v === "string";
    if (typeof o?.id !== "string" || !o.id || Number.isNaN(ms) || typeof o.texto !== "string" || !opcional(o.autor) || !opcional(o.conversa)) {
      puladas.push(i + 1);
      return;
    }
    mensagens.delete(o.id);
    mensagens.set(o.id, {
      id: o.id,
      ms,
      autor: (o.autor as string | null)?.trim() || "Sem autor",
      texto: o.texto,
      conversa: (o.conversa as string | null)?.trim().slice(0, 80) || SEM_CONVERSA,
    });
  });
  return { mensagens: [...mensagens.values()].sort((a, b) => a.ms - b.ms || (a.id < b.id ? -1 : 1)), puladas };
}

/** Abre a exportação do canal; qualquer problema vira erro da coleta, sem o caminho do disco. */
async function lerArquivo(canal: string, lim: ReturnType<typeof limitesDoCanal>) {
  let raiz: string;
  try {
    raiz = await fs.realpath(lim.pasta);
  } catch {
    throw new Error("A pasta das exportações dos canais (COLETOR_CANAL_OPENBOT_PASTA) não existe ou não pode ser lida.");
  }
  const nome = `${canal}.jsonl`;
  let fh;
  try {
    fh = await abrirNaRaiz(raiz, path.join(raiz, nome), nome);
  } catch (err) {
    if (!(err instanceof ItemIgnorado)) throw err;
    throw new Error(`A exportação do canal "${canal}" não pode ser lida: ${err.message.split(" pulado: ")[1] ?? "erro de leitura"}`);
  }
  try {
    if ((await fh.stat()).size > lim.maxBytes) {
      throw new Error(`A exportação do canal "${canal}" passou do teto de ${lim.maxBytes / 2 ** 20} MB (COLETOR_CANAL_OPENBOT_MAX_MB).`);
    }
    return (await fh.readFile()).toString("utf8");
  } finally {
    await fh.close();
  }
}

export const coletorCanalOpenbot: Coletor<ConfigCanal> = {
  tipo: "canal-openbot",
  validarConfig: validarConfigCanal,
  // O cursor não serve aqui: a exportação é lida inteira a cada coleta e a coleta descarta o que não mudou.
  async listarNovos(config, _cursor, ctx): Promise<ListaDoColetor> {
    const lim = limitesDoCanal(ctx.env);
    if (!lim.canais.has(config.canal)) {
      throw new Error(`O canal "${config.canal}" não está em COLETOR_CANAL_OPENBOT_CANAIS no web/.env: só são lidos os canais listados ali.`);
    }
    const { mensagens, puladas } = lerExportacao(await lerArquivo(config.canal, lim));
    const avisos: string[] = [];
    if (puladas.length) {
      const lista = puladas.slice(0, MAX_LINHAS_NO_AVISO).join(", ") + (puladas.length > MAX_LINHAS_NO_AVISO ? "…" : "");
      avisos.push(`${puladas.length} linha(s) da exportação do canal "${config.canal}" pulada(s) por formato inválido (linhas ${lista}).`);
    }
    const porDia = config.agrupar === "dia";
    const grupos = new Map<string, { linhas: string[]; ultimo: number }>();
    for (const m of mensagens) {
      const { dia, hora } = lim.relogio.quando(m.ms);
      const chave = porDia ? dia : m.conversa;
      const g = grupos.get(chave) ?? { linhas: [], ultimo: 0 };
      const texto = semSegredosNoTexto(m.texto, ctx.env).replace(/\n/g, "\n  ");
      g.linhas.push(`- ${porDia ? "" : `${dataBR(dia)} `}${hora} **${m.autor}:** ${texto}`);
      g.ultimo = m.ms;
      grupos.set(chave, g);
    }
    const itens: ItemColetado[] = [...grupos].map(([chave, g]) => {
      const titulo = porDia ? `Canal ${config.canal} ${dataBR(chave)}` : `Canal ${config.canal}: ${chave}`;
      const id = `${config.agrupar}/${chave}`;
      return {
        id_externo: id,
        titulo,
        conteudo: [`# ${titulo}`, "", `Horários em ${lim.relogio.fuso}.`, "", ...g.linhas, ""].join("\n"),
        url: `canal-openbot:${config.canal}/${config.agrupar}/${encodeURIComponent(chave)}`,
        tags: [],
        atualizado_em: new Date(g.ultimo).toISOString(),
      };
    });
    itens.sort((a, b) => (a.atualizado_em < b.atualizado_em ? -1 : a.atualizado_em > b.atualizado_em ? 1 : 0));
    return { itens, cursor: null, avisos };
  },
};
