/**
 * Coletor `pasta`: cada arquivo de uma pasta local, num formato que a ingestão já lê, vira um conteúdo do
 * projeto. Arquivo novo ou alterado é percebido pelo hash do conteúdo (a coleta compara com a versão anterior);
 * a data do arquivo não decide nada, porque um arquivo copiado ou descompactado pode manter a data antiga.
 *
 * Segurança: a pasta só pode ficar dentro da raiz que quem administra o servidor liberou em
 * `COLETOR_PASTA_RAIZ` (web/.env). A configuração guarda só o caminho relativo a essa raiz, que nunca aparece
 * no conteúdo, no título nem no endereço da fonte. Links simbólicos e arquivos ocultos ficam de fora, para nada
 * sair da raiz por um atalho.
 *
 * Os nomes das subpastas entram em `tags`: uma regra de escopo pela label `contratos` vale para os arquivos
 * dentro de uma subpasta `contratos`.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { kindFromFilename } from "../kinds";
import { ConfigInvalida, type Coletor, type ContextoDoColetor, type ItemColetado, type ListaDoColetor } from "./types";

export interface ConfigPasta {
  /** Caminho dentro da raiz liberada, com "/" ("." = a raiz inteira). */
  caminho: string;
  /** Também lê as subpastas. */
  subpastas: boolean;
}

/** Teto de arquivos por pasta: acima dele a coleta para com erro, em vez de ler pela metade sem avisar. */
export const MAX_ARQUIVOS_NA_PASTA = 1000;
export const FALTA_RAIZ =
  "Falta COLETOR_PASTA_RAIZ no web/.env. O coletor pasta só lê dentro da pasta que quem administra o servidor liberar ali.";

const SEGMENTO_RUIM = /^\.{1,2}$|[\0\\:*?"<>|]/;

export function validarConfigPasta(raw: unknown): ConfigPasta {
  const c = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const problems: string[] = [];
  // Obrigatório: config vazia não vira "a raiz inteira" sem querer. A raiz inteira é pedida com ".".
  const bruto = typeof c.caminho === "string" ? c.caminho.trim() : "";
  const partes = bruto === "." ? [] : bruto.split("/").filter(Boolean);
  if (!bruto) {
    problems.push('config.caminho: obrigatório (a pasta dentro da raiz liberada, ou "." para a raiz inteira)');
  } else if (bruto.startsWith("/") || bruto.length > 300 || partes.some((p) => SEGMENTO_RUIM.test(p))) {
    problems.push('config.caminho: caminho dentro da raiz liberada, com "/" entre as pastas (sem "..", sem começar com "/")');
  }
  const subpastas = c.subpastas ?? true;
  if (typeof subpastas !== "boolean") problems.push("config.subpastas: true ou false");
  if (problems.length) throw new ConfigInvalida(problems);
  // A saída volta a passar por aqui a cada coleta, então a raiz fica gravada como ".".
  return { caminho: partes.length ? partes.join("/") : ".", subpastas: subpastas as boolean };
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
  if (real !== raiz && !real.startsWith(raiz + path.sep)) {
    throw new Error(`A pasta "${config.caminho}" sai da raiz liberada (por um link) e não é lida.`);
  }
  if (!(await fs.stat(real)).isDirectory()) throw new Error(`"${config.caminho}" não é uma pasta.`);
  return real;
}

interface Arquivo {
  rel: string;
  abs: string;
}

/** Arquivos da pasta em ordem de caminho (estável). Pula ocultos, links e o que a ingestão não lê. */
async function listar(pasta: string, subpastas: boolean): Promise<Arquivo[]> {
  const out: Arquivo[] = [];
  const visitar = async (dir: string, rel: string) => {
    const entradas = (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entradas) {
      if (e.name.startsWith(".") || e.isSymbolicLink()) continue;
      const relDoItem = rel ? `${rel}/${e.name}` : e.name;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (subpastas) await visitar(abs, relDoItem);
      } else if (e.isFile()) {
        // Sem extensão fica de fora (um arquivo chamado só "md" não é markdown, e a coleta grava pela extensão).
        const kind = path.extname(e.name) ? kindFromFilename(e.name) : null;
        if (!kind || kind === "web") continue;
        if (out.length >= MAX_ARQUIVOS_NA_PASTA) {
          throw new Error(`A pasta tem mais de ${MAX_ARQUIVOS_NA_PASTA} arquivos lidos pela ingestão: divida em fontes menores (subpastas).`);
        }
        out.push({ rel: relDoItem, abs });
      }
    }
  };
  await visitar(pasta, "");
  return out;
}

export const coletorPasta: Coletor<ConfigPasta> = {
  tipo: "pasta",
  validarConfig: validarConfigPasta,
  // O cursor não serve aqui: a pasta é lida inteira a cada coleta e a coleta descarta, pelo hash, o que não mudou.
  async listarNovos(config, _cursor, ctx): Promise<ListaDoColetor> {
    const pasta = await pastaDaFonte(config, ctx.env);
    const itens: ItemColetado[] = [];
    for (const a of await listar(pasta, config.subpastas)) {
      const info = await fs.stat(a.abs);
      itens.push({
        id_externo: a.rel,
        titulo: a.rel,
        arquivo: a.abs,
        // Endereço sem o caminho do disco: só o caminho dentro da raiz liberada.
        url: `pasta:${config.caminho === "." ? "" : `${config.caminho}/`}${a.rel}`,
        tags: a.rel.split("/").slice(0, -1),
        atualizado_em: info.mtime.toISOString(),
      });
    }
    return { itens, cursor: null };
  },
};
