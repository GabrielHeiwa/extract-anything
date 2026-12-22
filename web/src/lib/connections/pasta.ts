/**
 * Coletor `pasta`: cada arquivo de uma pasta local, num formato que a ingestão já lê, vira um conteúdo do
 * projeto. Arquivo novo ou alterado é percebido pelo hash do conteúdo (a coleta compara com a versão anterior).
 * Tamanho e datas do arquivo servem só de pré-filtro: iguais aos da última leitura, a coleta nem abre o arquivo;
 * diferentes, ela lê e compara pelo hash (um arquivo copiado ou descompactado pode manter a data antiga).
 *
 * Segurança: a pasta só pode ficar dentro da raiz que quem administra o servidor liberou em
 * `COLETOR_PASTA_RAIZ` (web/.env). A configuração guarda só o caminho relativo a essa raiz, que nunca aparece
 * no conteúdo, no título, no endereço da fonte nem nas mensagens. Links simbólicos, pastas e arquivos ocultos
 * ficam de fora. Cada arquivo é aberto sem seguir link e conferido pelo próprio descritor aberto: se alguém o
 * trocar por um atalho entre a listagem e a leitura, ele é pulado com aviso.
 *
 * Os nomes das subpastas entram em `tags`: uma regra de escopo pela label `contratos` vale para os arquivos
 * dentro de uma subpasta `contratos`.
 */
import { constants as fsc, type Stats } from "node:fs";
import fs, { type FileHandle } from "node:fs/promises";
import path from "node:path";
import { ACCEPT, kindFromFilename } from "../kinds";
import { inteiroDoAmbiente } from "./ambiente";
import { ConfigInvalida, ItemIgnorado, type Coletor, type ContextoDoColetor, type ItemColetado, type ListaDoColetor } from "./types";

export interface ConfigPasta {
  /** Caminho dentro da raiz liberada, com "/" ("." = a raiz inteira). */
  caminho: string;
  /** Também lê as subpastas. */
  subpastas: boolean;
}

/**
 * Padrões dos limites, trocados no web/.env. Acima do teto de arquivos a coleta para com erro, em vez de ler
 * pela metade sem avisar; arquivo acima do teto de tamanho é pulado com aviso.
 */
export const MAX_ARQUIVOS_NA_PASTA = 1000;
export const MAX_MB_POR_ARQUIVO = 25;
/** Imagens: a ingestão lê (como documento escaneado), mas a pasta não. */
const IMAGENS = ["png", "jpg", "jpeg", "tif", "tiff", "bmp", "webp"];
/**
 * Tipos que a pasta pode ler: só textos e documentos (sem vídeo, sem áudio e sem imagem). É o limite de
 * COLETOR_PASTA_TIPOS, que só pode escolher entre eles.
 */
export const TIPOS_DA_PASTA = ACCEPT.split(",")
  .map((e) => e.slice(1))
  .filter((e) => kindFromFilename(`a.${e}`) === "document" && !IMAGENS.includes(e));
/** Arquivos de configuração (que podem guardar credenciais): só entram se COLETOR_PASTA_TIPOS pedir. */
export const SO_SE_PEDIR = ["json", "xml", "yaml", "yml"];
/** Padrão sem COLETOR_PASTA_TIPOS: os tipos da pasta menos os de configuração. */
export const TIPOS_PADRAO_DA_PASTA = TIPOS_DA_PASTA.filter((e) => !SO_SE_PEDIR.includes(e));

/** Tipo que a ingestão conhece mas a pasta nunca lê: vira aviso, para ninguém achar que entrou. */
function foraDaPasta(ext: string) {
  if (IMAGENS.includes(ext)) return "imagem";
  const tipo = kindFromFilename(`a.${ext}`);
  return tipo === "video" ? "vídeo" : tipo === "audio" ? "áudio" : null;
}
const MAX_NOMES_NO_AVISO = 5;

export const FALTA_RAIZ =
  "Falta COLETOR_PASTA_RAIZ no web/.env. O coletor pasta só lê dentro da pasta que quem administra o servidor liberar ali.";

/** Segmento proibido no caminho: oculto (começa com ".", o que inclui "." e "..") ou com caractere inválido. */
const SEGMENTO_RUIM = /^\.|[\0\\:*?"<>|]/;

export function validarConfigPasta(raw: unknown): ConfigPasta {
  const c = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const problems: string[] = [];
  // Obrigatório: config vazia não vira "a raiz inteira" sem querer. A raiz inteira é pedida com ".".
  const bruto = typeof c.caminho === "string" ? c.caminho.trim() : "";
  const partes = bruto === "." ? [] : bruto.split("/").filter(Boolean);
  if (!bruto) {
    problems.push('config.caminho: obrigatório (a pasta dentro da raiz liberada, ou "." para a raiz inteira)');
  } else if (bruto.startsWith("/") || bruto.length > 300 || partes.some((p) => SEGMENTO_RUIM.test(p))) {
    problems.push(
      'config.caminho: caminho dentro da raiz liberada, com "/" entre as pastas (sem "..", sem pasta oculta, sem começar com "/")',
    );
  }
  const subpastas = c.subpastas ?? true;
  if (typeof subpastas !== "boolean") problems.push("config.subpastas: true ou false");
  if (problems.length) throw new ConfigInvalida(problems);
  // A saída volta a passar por aqui a cada coleta, então a raiz fica gravada como ".".
  return { caminho: partes.length ? partes.join("/") : ".", subpastas: subpastas as boolean };
}

/** Limites e tipos do web/.env, conferidos a cada coleta. */
export function limitesDaPasta(env: ContextoDoColetor["env"]) {
  const brutos = env.COLETOR_PASTA_TIPOS?.trim();
  const tipos = brutos ? brutos.split(/[\s,]+/).filter(Boolean).map((t) => t.replace(/^\./, "").toLowerCase()) : TIPOS_PADRAO_DA_PASTA;
  const fora = tipos.filter((t) => !TIPOS_DA_PASTA.includes(t));
  if (fora.length) {
    throw new Error(
      `COLETOR_PASTA_TIPOS inválido no web/.env: ${fora.join(", ")} não é lido pela pasta (só textos e documentos).`,
    );
  }
  return {
    tipos: new Set(tipos),
    maxArquivos: inteiroDoAmbiente(env, "COLETOR_PASTA_MAX_ARQUIVOS", MAX_ARQUIVOS_NA_PASTA, 1, 100_000),
    maxBytes: inteiroDoAmbiente(env, "COLETOR_PASTA_MAX_MB", MAX_MB_POR_ARQUIVO, 1, 2048) * 2 ** 20,
  };
}

/** `alvo` é a raiz ou fica dentro dela (path.relative: "raiz-outra" não passa por "raiz"). */
export function dentroDaRaiz(raiz: string, alvo: string) {
  const rel = path.relative(raiz, alvo);
  return rel === "" || (rel.split(path.sep)[0] !== ".." && !path.isAbsolute(rel));
}

/** Algum trecho do caminho, a partir da raiz, é oculto. */
const temOculto = (raiz: string, alvo: string) =>
  path
    .relative(raiz, alvo)
    .split(path.sep)
    .some((s) => s.startsWith("."));

/** Motivo de um erro do disco, sem o caminho (a mensagem do Node traz o caminho inteiro). */
function motivo(err: unknown) {
  const code = (err as NodeJS.ErrnoException)?.code;
  if (code === "EACCES" || code === "EPERM") return "sem permissão de leitura";
  if (code === "ENOENT") return "sumiu durante a coleta";
  if (code === "ELOOP") return "virou um atalho (link)";
  return code ? `erro ${code}` : "erro de leitura";
}

/** Lê a raiz liberada e a pasta da fonte, conferindo (já sem links) que a pasta continua dentro da raiz. */
async function pastaDaFonte(config: ConfigPasta, env: ContextoDoColetor["env"]) {
  const bruta = env.COLETOR_PASTA_RAIZ?.trim();
  if (!bruta) throw new Error(FALTA_RAIZ);
  let raiz: string;
  try {
    raiz = await fs.realpath(bruta);
  } catch {
    throw new Error("A raiz do coletor pasta (COLETOR_PASTA_RAIZ) não existe ou não pode ser lida.");
  }
  const pedida = path.join(raiz, ...config.caminho.split("/").filter((p) => p && p !== "."));
  let real: string;
  try {
    real = await fs.realpath(pedida);
  } catch {
    throw new Error(`A pasta "${config.caminho}" não existe dentro da raiz liberada.`);
  }
  if (!dentroDaRaiz(raiz, real) || temOculto(raiz, real)) {
    throw new Error(`A pasta "${config.caminho}" sai da raiz liberada ou cai numa pasta oculta (por um link) e não é lida.`);
  }
  if (!(await fs.stat(real)).isDirectory()) throw new Error(`"${config.caminho}" não é uma pasta.`);
  return { raiz, pasta: real };
}

/** Caminho real do arquivo aberto, pelo descritor (Linux: /proc). Sem /proc, confere pelo nome e pelo inode. */
async function caminhoDoDescritor(fh: FileHandle, abs: string, info: Stats) {
  try {
    return await fs.readlink(`/proc/self/fd/${fh.fd}`);
  } catch {
    const real = await fs.realpath(abs);
    const peloNome = await fs.stat(real);
    if (peloNome.dev !== info.dev || peloNome.ino !== info.ino) return null;
    return real;
  }
}

/**
 * Abre o arquivo sem seguir link e confere pelo descritor aberto: arquivo comum, um só nome no disco, dentro da
 * raiz e fora de pasta oculta. Qualquer falha vira ItemIgnorado com o caminho relativo, nunca o do disco.
 */
export async function abrirNaRaiz(raiz: string, abs: string, rel: string): Promise<FileHandle> {
  const pulado = (porque: string) => new ItemIgnorado(`Arquivo ${rel} pulado: ${porque}.`);
  let fh: FileHandle;
  try {
    fh = await fs.open(abs, fsc.O_RDONLY | (fsc.O_NOFOLLOW ?? 0) | (fsc.O_NONBLOCK ?? 0));
  } catch (err) {
    throw pulado(motivo(err));
  }
  try {
    const info = await fh.stat();
    if (!info.isFile()) throw pulado("não é mais um arquivo comum");
    // Um link físico tem o mesmo conteúdo com outro nome, que pode estar fora da raiz: o descritor não mostra.
    if (info.nlink > 1) throw pulado("tem mais de um nome no disco (link físico) e não é lido");
    const real = await caminhoDoDescritor(fh, abs, info);
    if (!real || !dentroDaRaiz(raiz, real) || temOculto(raiz, real)) throw pulado("saiu da pasta liberada (trocado por um atalho)");
    return fh;
  } catch (err) {
    await fh.close();
    throw err instanceof ItemIgnorado ? err : pulado(motivo(err));
  }
}

interface Arquivo {
  rel: string;
  abs: string;
  ext: string;
  info: Stats;
}

const porNome = (a: { name: string }, b: { name: string }) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/**
 * Arquivos da pasta em ordem de caminho (estável). Pula ocultos, links e os tipos fora da lista. Subpasta
 * ilegível, arquivo grande demais e vídeo, áudio ou imagem viram aviso, e a listagem segue.
 */
async function listar(pasta: string, subpastas: boolean, limites: ReturnType<typeof limitesDaPasta>, avisos: string[]) {
  const out: Arquivo[] = [];
  // Vídeo, áudio e imagem: um aviso por tipo, com alguns nomes, em vez de um aviso por arquivo.
  const pulados = new Map<string, string[]>();
  const visitar = async (dir: string, rel: string) => {
    let entradas;
    try {
      entradas = (await fs.readdir(dir, { withFileTypes: true })).sort(porNome);
    } catch (err) {
      if (!rel) throw new Error(`A pasta da fonte não pode ser lida (${motivo(err)}).`);
      avisos.push(`Subpasta ${rel} pulada: ${motivo(err)}.`);
      return;
    }
    for (const e of entradas) {
      if (e.name.startsWith(".") || e.isSymbolicLink()) continue;
      const relDoItem = rel ? `${rel}/${e.name}` : e.name;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (subpastas) await visitar(abs, relDoItem);
        continue;
      }
      // Sem extensão fica de fora (um arquivo chamado só "md" não é markdown, e a coleta grava pela extensão).
      const ext = path.extname(e.name).slice(1).toLowerCase();
      if (!e.isFile() || !ext) continue;
      if (!limites.tipos.has(ext)) {
        const tipo = foraDaPasta(ext);
        if (tipo) pulados.set(tipo, [...(pulados.get(tipo) ?? []), relDoItem]);
        continue;
      }
      if (out.length >= limites.maxArquivos) {
        throw new Error(`A pasta tem mais de ${limites.maxArquivos} arquivos lidos pela ingestão: divida em fontes menores (subpastas).`);
      }
      let info: Stats;
      try {
        info = await fs.lstat(abs);
      } catch (err) {
        avisos.push(`Arquivo ${relDoItem} pulado: ${motivo(err)}.`);
        continue;
      }
      if (info.size > limites.maxBytes) {
        avisos.push(`Arquivo ${relDoItem} pulado: passou do teto de ${limites.maxBytes / 2 ** 20} MB.`);
        continue;
      }
      out.push({ rel: relDoItem, abs, ext, info });
    }
  };
  await visitar(pasta, "");
  for (const [tipo, nomes] of pulados) {
    const lista = nomes.slice(0, MAX_NOMES_NO_AVISO).join(", ") + (nomes.length > MAX_NOMES_NO_AVISO ? ` e mais ${nomes.length - MAX_NOMES_NO_AVISO}` : "");
    const lido = tipo === "imagem" ? "lida" : "lido";
    avisos.push(
      nomes.length === 1
        ? `Arquivo ${lista} pulado: ${tipo} não é ${lido} pela pasta (só textos e documentos).`
        : `${nomes.length} arquivos pulados: ${tipo} não é ${lido} pela pasta (só textos e documentos): ${lista}.`,
    );
  }
  return out;
}

export const coletorPasta: Coletor<ConfigPasta> = {
  tipo: "pasta",
  validarConfig: validarConfigPasta,
  // O cursor não serve aqui: a pasta é lida inteira a cada coleta e a coleta descarta o que não mudou.
  async listarNovos(config, _cursor, ctx): Promise<ListaDoColetor> {
    const limites = limitesDaPasta(ctx.env);
    const { raiz, pasta } = await pastaDaFonte(config, ctx.env);
    const avisos: string[] = [];
    const itens: ItemColetado[] = [];
    for (const a of await listar(pasta, config.subpastas, limites, avisos)) {
      itens.push({
        id_externo: a.rel,
        titulo: a.rel,
        arquivo: { ext: a.ext, maxBytes: limites.maxBytes, abrir: () => abrirNaRaiz(raiz, a.abs, a.rel) },
        // ctime muda a cada escrita e não pode ser forjado por quem copia mantendo a data; o inode muda quando
        // um editor salva por cima com outro arquivo.
        assinatura: `${a.info.size}:${a.info.mtimeMs}:${a.info.ctimeMs}:${a.info.ino}`,
        // Endereço sem o caminho do disco: só o caminho dentro da raiz liberada.
        url: `pasta:${config.caminho === "." ? "" : `${config.caminho}/`}${a.rel}`,
        tags: a.rel.split("/").slice(0, -1),
        atualizado_em: a.info.mtime.toISOString(),
      });
    }
    return { itens, cursor: null, avisos };
  },
};
