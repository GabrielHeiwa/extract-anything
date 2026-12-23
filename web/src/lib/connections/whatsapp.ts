/**
 * Coletor `whatsapp`: lê uma conversa pela ponte local do WhatsApp que já roda nesta máquina, só para leitura.
 * Cada dia da conversa vira um conteúdo em markdown (hora, autor e texto) e cada áudio vira um conteúdo à parte,
 * como arquivo, para a transcrição local da ingestão. Imagem, vídeo, documento e figurinha aparecem só como
 * marcação no dia ("[imagem não coletada]").
 *
 * Nunca envia mensagem: o banco da ponte é aberto somente leitura e a API da ponte passa por um cliente que só
 * chama `POST /media` (ponte-whatsapp.ts). O coletor não tem nenhum outro caminho até o WhatsApp.
 *
 * Quais conversas podem ser lidas fica no web/.env (`COLETOR_WHATSAPP_CONVERSAS=apelido=conversa,...`), vazio por
 * padrão: sem a lista, nada é coletado. A fonte guarda só o apelido; o identificador da conversa (que pode ter um
 * número de telefone) nunca vai para o banco, a tela, o conteúdo ou as mensagens.
 *
 * Cursor: data da última mensagem gravada. Cada coleta relê as últimas 48 horas antes do cursor, para pegar
 * mensagem editada, apagada ou atrasada; o dia que não mudou sai como "igual" pelo hash. Limite conhecido: o
 * histórico antigo que a ponte receber depois (mais velho que a janela) não entra.
 */
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { kindFromFilename } from "../kinds";
import { inteiroDoAmbiente } from "./ambiente";
import { dataBR, relogioDoFuso } from "./fuso";
import { abrirNaRaiz } from "./pasta";
import { abrirBancoDaPonte, clienteDaPonte, enderecoDaPonte, type BancoDaPonte } from "./ponte-whatsapp";
import { semSegredosNoTexto } from "./segredos";
import { ConfigInvalida, ItemIgnorado, type Coletor, type ContextoDoColetor, type ItemColetado, type ListaDoColetor } from "./types";

export interface ConfigWhatsapp {
  /** Apelido da conversa em COLETOR_WHATSAPP_CONVERSAS. */
  conversa: string;
}

export const DIAS_POR_COLETA = 30;
export const MAX_MB_POR_AUDIO = 25;
/** Quanto cada coleta relê antes do cursor (edição, mensagem apagada ou atrasada). */
export const JANELA_S = 48 * 3600;
/** Um dia no relógio local tem no máximo 25 horas (horário de verão): margem para ler o dia inteiro. */
const DIA_S = 26 * 3600;

const APELIDO = /^[a-z][a-z0-9_-]{0,39}$/;
const CONVERSA = /^[^@\s,=]+@(?:g\.us|s\.whatsapp\.net|lid)$/;
const MIDIA: Record<string, string> = { image: "imagem", video: "vídeo", document: "documento", sticker: "figurinha" };
const EXT_DO_AUDIO: Record<string, string> = {
  "audio/ogg": "ogg", "audio/mpeg": "mp3", "audio/mp4": "m4a", "audio/aac": "aac", "audio/wav": "wav", "audio/x-wav": "wav",
  "audio/flac": "flac", "audio/opus": "opus", "audio/amr": "amr", "audio/webm": "webm",
};

export const FALTA_DADOS =
  "Falta COLETOR_WHATSAPP_DADOS no web/.env: a pasta de dados da ponte local do WhatsApp (onde fica o whatsapp.db).";

export function validarConfigWhatsapp(raw: unknown): ConfigWhatsapp {
  const c = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const conversa = typeof c.conversa === "string" ? c.conversa.trim().toLowerCase() : "";
  if (!APELIDO.test(conversa)) {
    throw new ConfigInvalida([
      'config.conversa: o apelido da conversa em COLETOR_WHATSAPP_CONVERSAS (web/.env), com letras minúsculas, números, "-" ou "_", começando por letra',
    ]);
  }
  return { conversa };
}

/** apelido → conversa, do web/.env. A mensagem de erro nunca repete o valor (pode ter número de telefone). */
export function conversasDoAmbiente(env: ContextoDoColetor["env"]): Map<string, string> {
  const out = new Map<string, string>();
  const pares = (env.COLETOR_WHATSAPP_CONVERSAS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  pares.forEach((par, i) => {
    const igual = par.indexOf("=");
    const apelido = par.slice(0, igual).trim().toLowerCase();
    const conversa = par.slice(igual + 1).trim();
    if (igual < 1 || !APELIDO.test(apelido) || !CONVERSA.test(conversa) || out.has(apelido)) {
      throw new Error(
        `COLETOR_WHATSAPP_CONVERSAS inválido no web/.env (item ${i + 1}): use apelido=conversa separados por vírgula, sem apelido repetido.`,
      );
    }
    out.set(apelido, conversa);
  });
  return out;
}

export function limitesDoWhatsapp(env: ContextoDoColetor["env"]) {
  const dados = env.COLETOR_WHATSAPP_DADOS?.trim();
  if (!dados) throw new Error(FALTA_DADOS);
  return {
    dados,
    relogio: relogioDoFuso(env, "COLETOR_WHATSAPP_FUSO"),
    ponte: enderecoDaPonte(env),
    // Mínimo de 7: a janela de 48 horas relê até 3 dias, e a coleta precisa andar além dela.
    dias: inteiroDoAmbiente(env, "COLETOR_WHATSAPP_DIAS_POR_COLETA", DIAS_POR_COLETA, 7, 3650),
    maxBytes: inteiroDoAmbiente(env, "COLETOR_WHATSAPP_MAX_MB", MAX_MB_POR_AUDIO, 1, 2048) * 2 ** 20,
  };
}

interface Mensagem {
  id: string;
  from_me: number;
  sender: string | null;
  push_name: string | null;
  ts: number;
  text: string | null;
  media_type: string | null;
  mimetype: string | null;
  file_name: string | null;
  duration: number | null;
  media_path: string | null;
}

interface Dia {
  dia: string;
  /** Tem mensagem depois da janela: entra na coleta. */
  novo: boolean;
  linhas: string[];
  audios: { m: Mensagem; hora: string; autor: string }[];
  ultimo: number;
}

const iso = (ts: number) => new Date(ts * 1000).toISOString();
const duracao = (s: number | null) => (s && s > 0 ? ` de ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : "");

type Contato = { name: string | null; notify: string | null; verified_name: string | null } | undefined;

/**
 * Nome de quem escreveu: da agenda, do perfil da própria mensagem ou um apelido estável. Nunca o identificador nem
 * o telefone. Resolvido por mensagem (o nome do perfil não depende de qual mensagem a janela leu primeiro) e
 * filtrado de segredo antes de entrar em linha, título ou aviso.
 */
function autores(db: BancoDaPonte, env: ContextoDoColetor["env"]) {
  const contato = db.prepare("SELECT name, notify, verified_name FROM contacts WHERE jid = ? OR lid = ? LIMIT 1");
  const contatos = new Map<string, Contato>();
  return (m: Mensagem) => {
    if (m.from_me) return "Eu";
    const chave = m.sender ?? "";
    if (!contatos.has(chave)) contatos.set(chave, (chave ? contato.get(chave, chave) : undefined) as Contato);
    const c = contatos.get(chave);
    const nome = c?.name || m.push_name || c?.notify || c?.verified_name;
    const limpo = nome ? semSegredosNoTexto(nome, env).replace(/\s+/g, " ").trim() : "";
    return limpo || `Participante ${createHash("sha256").update(chave).digest("hex").slice(0, 6)}`;
  };
}

/** Dias da conversa a partir da janela do cursor, inteiros, em ordem, até o teto de dias por coleta. */
function lerDias(db: BancoDaPonte, conversa: string, cursor: string | null, lim: ReturnType<typeof limitesDoWhatsapp>, env: ContextoDoColetor["env"]) {
  const corte = cursor ? Math.floor(Date.parse(cursor) / 1000) - JANELA_S : null;
  const stmt = db.prepare(
    `SELECT id, from_me, sender, push_name, ts, text, media_type, mimetype, file_name, duration, media_path
       FROM messages WHERE chat_jid = ? AND ts >= ? ORDER BY ts, id`,
  );
  const autorDe = autores(db, env);
  const dias: Dia[] = [];
  let atual = null as Dia | null;
  let cheio = false;
  const fechar = () => atual?.novo && dias.push(atual);
  for (const m of stmt.iterate(conversa, corte === null ? 0 : corte - DIA_S) as Iterable<Mensagem>) {
    const { dia, hora } = lim.relogio.quando(m.ts * 1000);
    if (atual?.dia !== dia) {
      fechar();
      if (dias.length >= lim.dias) {
        cheio = true;
        break;
      }
      atual = { dia, novo: false, linhas: [], audios: [], ultimo: m.ts };
    }
    const d: Dia = atual!;
    // A janela inclui o instante exato de 48 horas antes do cursor.
    d.novo ||= corte === null || m.ts >= corte;
    d.ultimo = m.ts;
    const autor = autorDe(m);
    const texto = m.text ? semSegredosNoTexto(m.text, env).replace(/\n/g, "\n  ") : "";
    let linha: string;
    if (m.media_type === "audio") {
      linha = `[áudio${duracao(m.duration)}: entra como conteúdo à parte]`;
      d.audios.push({ m, hora, autor });
    } else if (m.media_type) {
      linha = `[${MIDIA[m.media_type] ?? "mídia"} não coletada]${texto ? ` ${texto}` : ""}`;
    } else if (texto) {
      linha = texto;
    } else continue;
    d.linhas.push(`- ${hora} **${autor}:** ${linha}`);
  }
  if (!cheio) fechar();
  return { dias, cheio };
}

function extDoAudio(m: Mensagem) {
  const doNome = m.file_name ? path.extname(m.file_name).slice(1).toLowerCase() : "";
  const ext = doNome || EXT_DO_AUDIO[(m.mimetype ?? "").split(";")[0].trim().toLowerCase()] || "";
  return /^[a-z0-9]{1,5}$/.test(ext) ? ext : "";
}

const existe = (p: string) => fs.stat(p).then((s) => s.isFile(), () => false);

export const coletorWhatsapp: Coletor<ConfigWhatsapp> = {
  tipo: "whatsapp",
  validarConfig: validarConfigWhatsapp,
  async listarNovos(config, cursor, ctx): Promise<ListaDoColetor> {
    const lim = limitesDoWhatsapp(ctx.env);
    const conversa = conversasDoAmbiente(ctx.env).get(config.conversa);
    if (!conversa) {
      throw new Error(
        `A conversa "${config.conversa}" não está em COLETOR_WHATSAPP_CONVERSAS no web/.env: só são lidas as conversas listadas ali.`,
      );
    }
    let dados: string;
    try {
      dados = await fs.realpath(lim.dados);
    } catch {
      throw new Error("A pasta de dados da ponte (COLETOR_WHATSAPP_DADOS) não existe ou não pode ser lida.");
    }
    const db = abrirBancoDaPonte(dados);
    let lidos: ReturnType<typeof lerDias>;
    try {
      lidos = lerDias(db, conversa, cursor, lim, ctx.env);
    } finally {
      db.close();
    }
    const pedir = clienteDaPonte(lim.ponte, ctx.fetch);
    const avisos: string[] = [];
    const itens: ItemColetado[] = [];
    const base = `whatsapp:${config.conversa}`;
    const origem = createHash("sha256").update(conversa).digest("hex").slice(0, 6);
    for (const d of lidos.dias) {
      itens.push({
        id_externo: d.dia,
        titulo: `WhatsApp ${config.conversa} ${dataBR(d.dia)}`,
        conteudo: [`# WhatsApp: ${config.conversa}, ${dataBR(d.dia)}`, "", `Horários em ${lim.relogio.fuso}.`, "", ...d.linhas, ""].join("\n"),
        url: `${base}/${d.dia}`,
        tags: [],
        atualizado_em: iso(d.ultimo),
      });
      for (const { m, hora, autor } of d.audios) {
        const titulo = `Áudio ${config.conversa} ${dataBR(d.dia)} ${hora}, ${autor}`;
        const ext = extDoAudio(m);
        if (kindFromFilename(`a.${ext}`) !== "audio") {
          avisos.push(`${titulo} pulado: formato${ext ? ` .${ext}` : " desconhecido"} não é lido pela transcrição.`);
          continue;
        }
        itens.push({
          id_externo: `audio/${m.id}`,
          titulo,
          arquivo: {
            ext,
            maxBytes: lim.maxBytes,
            abrir: async () => {
              let caminho = m.media_path && (await existe(path.resolve(dados, m.media_path))) ? m.media_path : null;
              if (!caminho) {
                const r = await pedir("POST /media", { chat_jid: conversa, id: m.id }, titulo);
                if (typeof r.path !== "string") throw new Error("A ponte do WhatsApp respondeu sem o arquivo do áudio: confira a versão da ponte.");
                caminho = r.path;
              }
              let raiz: string;
              try {
                raiz = await fs.realpath(path.join(dados, "media"));
              } catch {
                throw new ItemIgnorado(`${titulo} pulado: a pasta de mídia da ponte não existe.`);
              }
              return abrirNaRaiz(raiz, path.resolve(dados, caminho), titulo);
            },
          },
          // O áudio de uma mensagem não muda: gravado uma vez, nem abre de novo. A assinatura liga o áudio à origem
          // (apelido, conversa e ID): trocar a conversa da fonte, ou o que o apelido aponta no web/.env, baixa o
          // áudio de novo mesmo com o mesmo ID. Da conversa vão só 24 bits de hash: muitos números possíveis dão o
          // mesmo valor, então o banco não guarda nada que identifique a conversa.
          assinatura: `audio:${config.conversa}:${origem}:${m.id}`,
          url: `${base}/audio/${m.id}`,
          tags: ["audio"],
          atualizado_em: iso(m.ts),
        });
      }
    }
    if (lidos.cheio) {
      avisos.push(`A coleta parou em ${lim.dias} dias de conversa (teto COLETOR_WHATSAPP_DIAS_POR_COLETA): o resto entra nas próximas coletas.`);
    }
    // No mesmo instante, o áudio vem antes do dia: se ele falhar, o dia não é gravado e o cursor não passa dele.
    const ordem = (i: ItemColetado) => `${i.atualizado_em}${i.id_externo.startsWith("audio/") ? 0 : 1}`;
    itens.sort((a, b) => (ordem(a) < ordem(b) ? -1 : ordem(a) > ordem(b) ? 1 : 0));
    return { itens, cursor: null, avisos };
  },
};
