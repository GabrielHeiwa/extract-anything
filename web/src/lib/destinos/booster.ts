/**
 * Destino Booster Reports: monta a planilha (CSV ou JSON) que um modelo do Booster Reports V2 já lê.
 *
 * O formato segue o leitor e o `toCsv` do Booster (github.com/GabrielHeiwa/booster-reports-v2,
 * `packages/core/src/parse.ts` e `schema.ts`, commit 7861c8a, licença MIT):
 *  - CSV com BOM, separador ";", fim de linha CRLF e aspas só na célula que tem `"`, `;` ou quebra de linha;
 *  - JSON `{"registros": [{coluna: valor}]}` (o Booster lê a primeira lista de registros do objeto);
 *  - cabeçalho com as colunas do modelo, com o mesmo nome e na mesma ordem, e no fim a coluna "Escopo";
 *  - número no jeito brasileiro ("96,5", sem separador de milhar), data DD/MM/AAAA, célula com até 2.000
 *    caracteres; o Booster lê até 10.000 linhas por arquivo.
 *
 * Segurança:
 *  - Um arquivo por escopo: escopos diferentes nunca saem no mesmo arquivo. O escopo vai em toda linha, na
 *    coluna "Escopo", e vem do conteúdo (decidido em código antes da extração), nunca da resposta.
 *  - Com sigilo `publico`, toda célula das colunas do modelo passa pelo filtro de nomes (nomes.ts), com a mesma
 *    lista do Galileu (`GALILEU_NOMES_PROIBIDOS_FILE`). Sem lista, o arquivo público não sai.
 *
 * Módulo puro (sem banco): o envio, a montagem do arquivo e os testes usam as mesmas regras.
 */
import fs from "node:fs";
import { formatarEscopo, type Escopo } from "../connections/escopo";
import type { CampoDoDestino } from "./mapa";
import { EnvioBloqueado, type PedidoGalileu } from "./galileu";
import { filtrarNomes, lerListaDeNomes, type NomeProibido } from "./nomes";

export const COLUNA_DO_ESCOPO = "Escopo";
/** Limites do leitor do Booster (`schema.ts` e `types.ts`). */
export const MAX_CELULA = 2000;
export const MAX_LINHAS = 10000;

/** Sigilo que pede o filtro de nomes em todas as células. */
export const ehPublico = (escopo: Escopo) => escopo.sigilo === "publico";

/** Lê a lista de nomes do .env. Devolve a lista ou o motivo de não ter (cita só o nome da variável). */
export function lerNomesDoBooster(env: Record<string, string | undefined> = process.env): { nomes: NomeProibido[] } | { erro: string } {
  const arquivo = env.GALILEU_NOMES_PROIBIDOS_FILE;
  if (!arquivo) return { erro: "configure GALILEU_NOMES_PROIBIDOS_FILE no .env: sem filtro de nomes, o arquivo público não sai" };
  let texto: string;
  try {
    texto = fs.readFileSync(arquivo, "utf8");
  } catch {
    return { erro: "não consegui ler o arquivo de GALILEU_NOMES_PROIBIDOS_FILE" };
  }
  try {
    const nomes = lerListaDeNomes(texto);
    return nomes.length ? { nomes } : { erro: "lista de nomes proibidos vazia: sem filtro de nomes, o arquivo público não sai" };
  } catch (err) {
    return { erro: `GALILEU_NOMES_PROIBIDOS_FILE: ${(err as Error).message}` };
  }
}

const DATA_ISO = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/;

/** Um valor do registro como célula do Booster. */
export function celula(valor: unknown, campo: CampoDoDestino): string {
  if (valor === undefined || valor === null) return "";
  let texto: string;
  if (typeof valor === "number") {
    // Número da resposta: vírgula decimal e sem milhar, que o Booster lê sem ambiguidade ("1.234" seria mil e
    // duzentos e trinta e quatro para ele).
    texto = Number.isFinite(valor) ? valor.toLocaleString("pt-BR", { useGrouping: false, maximumFractionDigits: 20 }) : "";
  } else if (Array.isArray(valor)) texto = valor.map((v) => celula(v, campo)).filter(Boolean).join(", ");
  else texto = String(valor).trim();
  if (campo.tipo === "data") {
    const m = DATA_ISO.exec(texto);
    if (m) texto = `${m[3]}/${m[2]}/${m[1]}`;
  }
  return texto.length > MAX_CELULA ? `${texto.slice(0, MAX_CELULA - 1)}…` : texto;
}

export interface Planilha {
  colunas: string[];
  linhas: string[][];
  /** Nomes trocados pelo filtro (só no escopo público). */
  trocas: number;
}

/**
 * Monta as linhas de um escopo. Com `nomes`, toda célula das colunas do modelo passa pelo filtro; a coluna do
 * escopo não (ela é decidida em código e precisa sair igual em todo arquivo).
 */
export function montarPlanilha(campos: CampoDoDestino[], registros: Record<string, unknown>[], escopo: Escopo, nomes?: NomeProibido[]): Planilha {
  let trocas = 0;
  const textoDoEscopo = formatarEscopo(escopo);
  const linhas = registros.map((r) => [
    ...campos.map((c) => {
      const texto = celula(r[c.nome], c);
      if (!nomes || !texto) return texto;
      const f = filtrarNomes(texto, nomes);
      trocas += f.trocas;
      return f.texto.length > MAX_CELULA ? `${f.texto.slice(0, MAX_CELULA - 1)}…` : f.texto;
    }),
    textoDoEscopo,
  ]);
  return { colunas: [...campos.map((c) => c.titulo), COLUNA_DO_ESCOPO], linhas, trocas };
}

const celulaCsv = (v: string) => (/[";\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** CSV igual ao `toCsv` do Booster: BOM, ";" e CRLF. */
export function csvDoBooster(p: Pick<Planilha, "colunas" | "linhas">): string {
  return `\uFEFF${[p.colunas, ...p.linhas].map((l) => l.map(celulaCsv).join(";")).join("\r\n")}\r\n`;
}

/** JSON com a lista de registros, cada um com as colunas do modelo. */
export function jsonDoBooster(p: Pick<Planilha, "colunas" | "linhas">): string {
  return JSON.stringify({ registros: p.linhas.map((l) => Object.fromEntries(p.colunas.map((c, i) => [c, l[i] ?? ""]))) }, null, 2);
}

export interface ResultadoBooster {
  ids: string[];
  trocas: number;
  nota: string;
}

/**
 * Job `send` de um destino do Booster: não grava em lugar nenhum, só confere se o registro pode entrar no arquivo
 * (escopo público precisa da lista de nomes). O arquivo é montado na hora do download, sempre com a última
 * extração de cada conteúdo.
 */
export async function enviarAoBooster(
  pedido: PedidoGalileu,
  campos: CampoDoDestino[],
  env: Record<string, string | undefined> = process.env,
): Promise<ResultadoBooster> {
  if (!formatarEscopo(pedido.escopo)) throw new EnvioBloqueado("conteúdo sem escopo não entra no arquivo");
  let nomes: NomeProibido[] | undefined;
  if (ehPublico(pedido.escopo)) {
    const lista = lerNomesDoBooster(env);
    if ("erro" in lista) throw new EnvioBloqueado(lista.erro);
    nomes = lista.nomes;
  }
  const { trocas } = montarPlanilha(campos, pedido.registros, pedido.escopo, nomes);
  return { ids: [], trocas, nota: `${pedido.registros.length} registro(s) no arquivo do escopo ${formatarEscopo(pedido.escopo)}` };
}
