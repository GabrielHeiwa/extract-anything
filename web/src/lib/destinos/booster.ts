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
 *  - Sigilo fora da lista (publico, kaisen, dominio, privado ou secreto), inclusive escrito de outro jeito
 *    ("Publico", "público"), bloqueia, como no Galileu: na dúvida, não sai.
 *  - Escopo com cliente nunca é público, como no Galileu: `sigilo=publico` junto com `cliente=...` bloqueia, e
 *    nenhum nome de cliente chega a um arquivo público (coluna Escopo, nome do arquivo ou link de download).
 *  - Com sigilo `publico`, toda célula das colunas do modelo passa pelo filtro de nomes (nomes.ts), com a mesma
 *    lista do Galileu (`GALILEU_NOMES_PROIBIDOS_FILE`), antes do corte de 2.000 caracteres. Sem lista, o arquivo
 *    público não sai. A coluna "Escopo" sai como está (ela é decidida em código); por isso um escopo público com
 *    um nome da lista em qualquer chave ("projeto=acme") bloqueia, pela mesma regra do cliente (nomeNoEscopo).
 *  - Célula que começaria uma fórmula na planilha ("=", "+", "-", "@", tab, CR) sai neutralizada (formula.ts).
 *
 * Módulo puro (sem banco): o envio, a montagem do arquivo e os testes usam as mesmas regras.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import { formatarEscopo, type Escopo } from "../connections/escopo";
import { neutralizarFormula } from "../formula";
import type { CampoDoDestino } from "./mapa";
import { EnvioBloqueado, type PedidoGalileu } from "./galileu";
import { filtrarNomes, lerListaDeNomes, type NomeProibido } from "./nomes";

export const COLUNA_DO_ESCOPO = "Escopo";
/** Limites do leitor do Booster (`schema.ts` e `types.ts`). */
export const MAX_CELULA = 2000;
export const MAX_LINHAS = 10000;
/**
 * Quanto do texto de uma célula passa pelo filtro antes do corte. Bem acima de 2.000, para um nome que começa
 * antes do corte ser achado inteiro; um nome só escaparia se tivesse milhares de espaços no meio.
 */
export const LIMITE_DO_FILTRO = MAX_CELULA * 10;

/** Os mesmos níveis de sigilo do Galileu (galileu.ts), escritos só assim. */
export const SIGILOS = ["publico", "kaisen", "dominio", "privado", "secreto"] as const;

/** Sigilo que pede o filtro de nomes em todas as células. Escopo com cliente nunca é público. */
export const ehPublico = (escopo: Escopo) => escopo.sigilo === "publico" && escopo.cliente === undefined;

/** Por que um conteúdo com este escopo não entra no arquivo, ou null. */
export function problemaDoEscopo(escopo: Escopo): string | null {
  if (!formatarEscopo(escopo)) return "conteúdo sem escopo não entra no arquivo";
  const { sigilo, cliente } = escopo;
  if (sigilo !== undefined && !(SIGILOS as readonly string[]).includes(sigilo))
    return `sigilo "${sigilo}" não existe (use publico, kaisen, dominio, privado ou secreto): na dúvida, o arquivo não sai`;
  if (sigilo === "publico" && cliente !== undefined)
    return "escopo com cliente nunca é público, como no Galileu: tire o cliente ou troque o sigilo, e o arquivo sai";
  return null;
}

/**
 * O escopo como ele aparece fora do extract-anything: na coluna "Escopo", no nome do arquivo, no cartão e na
 * nota do envio. É o escopo inteiro ("cliente=acme, projeto=demo"): um arquivo público nunca tem cliente
 * (problemaDoEscopo) nem nome da lista (nomeNoEscopo), então nenhum dos dois sai num arquivo público.
 */
export const rotuloDoEscopo = (escopo: Escopo) => formatarEscopo(escopo);

export const NOME_NO_ESCOPO =
  "escopo público com um nome da lista proibida: troque o sigilo ou o escopo, e o arquivo sai (um arquivo público não leva esse nome)";

/**
 * Se o rótulo do escopo tem um nome da lista, em qualquer chave ou valor ("projeto=acme", "empresa=ACME"). Hífen,
 * ponto, sublinhado e barra contam como espaço aqui, para "acme-vendas" e "acme.sul" também pegarem. O nome
 * colado em outra palavra ("acmeapp") não pega, como no filtro (nomes.ts).
 */
export const nomeNoEscopo = (escopo: Escopo, nomes: NomeProibido[]) =>
  filtrarNomes(rotuloDoEscopo(escopo).replace(/[-_./\\]+/g, " "), nomes).trocas > 0;

/**
 * Nome do arquivo de um escopo: legível e com um pedaço do hash do escopo, para dois escopos que viram o mesmo
 * texto ("cliente=a/b" e "cliente=a.b") não darem o mesmo nome.
 */
export function nomeDoArquivo(modelo: string, escopo: Escopo, formato: "csv" | "json") {
  const texto = rotuloDoEscopo(escopo);
  const legivel = texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\w-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 80);
  const hash = createHash("sha256").update(formatarEscopo(escopo)).digest("hex").slice(0, 8);
  return `booster-${modelo}-${legivel || "escopo"}-${hash}.${formato}`;
}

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

function dataValida(ano: string, mes: string, dia: string) {
  const d = new Date(Date.UTC(Number(ano), Number(mes) - 1, Number(dia)));
  return d.getUTCFullYear() === Number(ano) && d.getUTCMonth() === Number(mes) - 1 && d.getUTCDate() === Number(dia);
}

/** Um valor do registro como texto do Booster, ainda sem o corte de 2.000 caracteres. */
function textoDaCelula(valor: unknown, campo: CampoDoDestino): string {
  if (valor === undefined || valor === null) return "";
  let texto: string;
  if (typeof valor === "number") {
    // Número da resposta: vírgula decimal e sem milhar, que o Booster lê sem ambiguidade ("1.234" seria mil e
    // duzentos e trinta e quatro para ele). 15 algarismos, como as planilhas: 0,1 + 0,2 sai "0,3", e -0 sai "0".
    const n = Number(valor.toPrecision(15)) || 0;
    texto = Number.isFinite(valor) ? n.toLocaleString("pt-BR", { useGrouping: false, maximumFractionDigits: 20 }) : "";
  } else if (Array.isArray(valor)) texto = valor.map((v) => textoDaCelula(v, campo)).filter(Boolean).join(", ");
  else texto = String(valor).trim();
  if (campo.tipo === "data") {
    // Data que não existe ("2026-13-45") sai como veio: o Booster aponta o erro, em vez de ler outra data.
    const m = DATA_ISO.exec(texto);
    if (m && dataValida(m[1], m[2], m[3])) texto = `${m[3]}/${m[2]}/${m[1]}`;
  }
  return texto;
}

const cortar = (texto: string) => (texto.length > MAX_CELULA ? `${texto.slice(0, MAX_CELULA - 1)}…` : texto);

/** Um valor do registro como célula do Booster (sem filtro de nomes). */
export const celula = (valor: unknown, campo: CampoDoDestino) => cortar(textoDaCelula(valor, campo));

export interface Planilha {
  colunas: string[];
  linhas: string[][];
  /** Nomes trocados pelo filtro (só no escopo público). */
  trocas: number;
}

/**
 * Monta as linhas de um escopo. Com `nomes`, toda célula das colunas do modelo passa pelo filtro, antes do corte
 * de 2.000 caracteres (um nome no ponto do corte não sai pela metade). A coluna do escopo não passa: ela é
 * decidida em código e precisa sair igual em todo arquivo.
 */
export function montarPlanilha(campos: CampoDoDestino[], registros: Record<string, unknown>[], escopo: Escopo, nomes?: NomeProibido[]): Planilha {
  let trocas = 0;
  const textoDoEscopo = rotuloDoEscopo(escopo);
  const linhas = registros.map((r) => [
    ...campos.map((c) => {
      const texto = textoDaCelula(r[c.nome], c);
      if (!nomes || !texto) return cortar(texto);
      const f = filtrarNomes(texto.slice(0, LIMITE_DO_FILTRO), nomes);
      trocas += f.trocas;
      return cortar(f.texto);
    }),
    textoDoEscopo,
  ]);
  return { colunas: [...campos.map((c) => c.titulo), COLUNA_DO_ESCOPO], linhas, trocas };
}

/**
 * Valor de uma célula como ele sai no CSV e no JSON: fórmula neutralizada (formula.ts) e, se o apóstrofo passar
 * do limite do Booster, cortado de novo.
 */
const valorDeSaida = (v: string) => cortar(neutralizarFormula(v));

const celulaCsv = (bruto: string) => {
  const v = valorDeSaida(bruto);
  return /[";\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
};

/** CSV igual ao `toCsv` do Booster: BOM, ";" e CRLF. */
export function csvDoBooster(p: Pick<Planilha, "colunas" | "linhas">): string {
  return `\uFEFF${[p.colunas, ...p.linhas].map((l) => l.map(celulaCsv).join(";")).join("\r\n")}\r\n`;
}

/** JSON com a lista de registros, cada um com as colunas do modelo. */
export function jsonDoBooster(p: Pick<Planilha, "colunas" | "linhas">): string {
  return JSON.stringify(
    { registros: p.linhas.map((l) => Object.fromEntries(p.colunas.map((c, i) => [c, valorDeSaida(l[i] ?? "")]))) },
    null,
    2,
  );
}

export interface ResultadoBooster {
  ids: string[];
  trocas: number;
  nota: string;
}

/**
 * Job `send` de um destino do Booster: não grava em lugar nenhum, só confere se o registro pode entrar no arquivo
 * (escopo e sigilo conhecidos; escopo público precisa da lista de nomes). O arquivo é montado na hora do download,
 * sempre com a última extração de cada conteúdo.
 */
export async function enviarAoBooster(
  pedido: PedidoGalileu,
  campos: CampoDoDestino[],
  env: Record<string, string | undefined> = process.env,
): Promise<ResultadoBooster> {
  const problema = problemaDoEscopo(pedido.escopo);
  if (problema) throw new EnvioBloqueado(problema);
  let nomes: NomeProibido[] | undefined;
  if (ehPublico(pedido.escopo)) {
    const lista = lerNomesDoBooster(env);
    if ("erro" in lista) throw new EnvioBloqueado(lista.erro);
    if (nomeNoEscopo(pedido.escopo, lista.nomes)) throw new EnvioBloqueado(NOME_NO_ESCOPO);
    nomes = lista.nomes;
  }
  const { trocas } = montarPlanilha(campos, pedido.registros, pedido.escopo, nomes);
  return { ids: [], trocas, nota: `${pedido.registros.length} registro(s) no arquivo do escopo ${rotuloDoEscopo(pedido.escopo)}` };
}
