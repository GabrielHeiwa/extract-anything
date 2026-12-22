/**
 * Mapa de/para: liga os campos das respostas de um questionário aos campos de um destino (ex.: um banco).
 *
 * A sugestão automática segue o modelo de `suggestMapping`/`applyMapping` do Booster Reports V2
 * (github.com/GabrielHeiwa/booster-reports-v2, `packages/core/src/columns.ts`, commit 7861c8a, licença MIT):
 * mesmo nome, depois sinônimo, depois nome parecido, e cada campo da resposta é usado uma vez só.
 * Aqui o "relatório" é o destino e a "planilha" são os campos da resposta.
 *
 * Regras daqui:
 *  - Um campo do destino pode juntar vários campos da resposta num texto só (`juntaVarios`), em blocos
 *    "Título: valor". Ex.: o conteúdo de um cartão junta problema, causa e correção.
 *  - Campo `protegido` (ex.: domínio) nunca vem da resposta: só de valor fixo ou do escopo. O modelo não decide
 *    a quem o dado pertence.
 *  - Valor fixo vale para todo registro (ex.: `tipo = aprendizado`). Com campo da resposta, ele só entra
 *    quando a resposta veio vazia.
 *  - Um mapa usa no máximo uma lista da resposta (ex.: `cartoes[]`): cada item dela vira um registro.
 *  - O mapa é por versão do questionário. Na versão nova, o que ainda existe continua; o resto é sugerido
 *    de novo, e a tela mostra o que ficou sem par.
 *
 * Módulo puro (sem banco): a API, o envio e a tela usam as mesmas regras.
 */
import type { Questionnaire } from "../questionnaire";
import type { JSONSchema } from "../types";

/** Um campo que a resposta tem. `caminho` é a chave (`resumo`), o campo de objeto (`autor.nome`) ou o de lista (`cartoes[].titulo`). */
export interface CampoDaResposta {
  caminho: string;
  titulo: string;
  /** Pergunta-lista de onde o campo vem (`cartoes`), ou null se a resposta tem um valor só. */
  lista: string | null;
}

export interface CampoDoDestino {
  nome: string;
  titulo: string;
  /** `numero`: número da resposta fica número no registro (o destino formata). */
  tipo: "texto" | "lista" | "data" | "numero";
  obrigatorio: boolean;
  /** Valores aceitos (ex.: o tipo do cartão). */
  valores?: string[];
  /** Outros nomes do campo, já sem acento e minúsculos, além dos da lista geral. */
  sinonimos?: string[];
  juntaVarios?: boolean;
  protegido?: boolean;
}

export interface ItemDoMapa {
  destino: string;
  /** Campos da resposta, em ordem. Vazio = sem par (ou só valor fixo). */
  origens: string[];
}

export interface Mapa {
  itens: ItemDoMapa[];
  fixos: Record<string, string>;
}

export type Motivo = "anterior" | "nome" | "sinonimo" | "parecido";

export interface Sugestao {
  mapa: Mapa;
  /** Por que cada campo do destino ganhou o par que ganhou, para a pessoa conferir. */
  motivos: Record<string, Motivo>;
  /** Campos do destino sem par nem valor fixo. */
  semPar: string[];
  /** Campos da resposta que nenhum campo do destino usa. */
  sobrando: string[];
  /** Pares do mapa anterior cujo campo da resposta não existe mais nesta versão. */
  sumiram: { destino: string; origem: string }[];
}

/** Sem acento, minúsculo e só letras e números: "Onde vale" e "onde_vale" ficam iguais. (Igual ao Booster.) */
export const normalizarNome = (texto: string): string =>
  texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

/** Outros nomes comuns para os campos dos destinos. */
const SINONIMOS: Record<string, string[]> = {
  titulo: ["nome", "assunto", "cabecalho", "title"],
  conteudo: ["descricao", "texto", "corpo", "detalhes", "problema", "causa", "correcao", "solucao", "ondevale", "fontes", "contexto"],
  resumopublico: ["resumo", "sumario", "resumoexterno"],
  tecnologias: ["tecnologia", "ferramentas", "stack", "tags"],
  tipo: ["categoria", "natureza", "classe"],
  validoate: ["validade", "expiraem", "vencimento"],
};

const ultimoTrecho = (caminho: string) => caminho.slice(caminho.lastIndexOf(".") + 1).replace(/\[\]$/, "");

/** "onde_vale" → "Onde vale", para campo sem `title`. */
const rotulo = (chave: string) => {
  const t = chave.replace(/[_-]+/g, " ").trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
};

const tipoDe = (schema: JSONSchema | undefined): string | undefined =>
  Array.isArray(schema?.type) ? schema.type.find((t: string) => t !== "null") : schema?.type;

/** Os campos que as respostas do questionário têm, abrindo objetos e listas de objetos um nível. */
export function camposDaResposta(questionario: Questionnaire): CampoDaResposta[] {
  const campos: CampoDaResposta[] = [];
  for (const q of questionario.questions) {
    const tipo = tipoDe(q.schema);
    const itens = q.schema.items as JSONSchema | undefined;
    const props = (s: JSONSchema | undefined) => Object.entries((s?.properties ?? {}) as Record<string, JSONSchema>);
    if (tipo === "array" && tipoDe(itens) === "object" && props(itens).length) {
      for (const [k, s] of props(itens)) campos.push({ caminho: `${q.key}[].${k}`, titulo: `${q.title} › ${s.title ?? rotulo(k)}`, lista: q.key });
    } else if (tipo === "object" && props(q.schema).length) {
      for (const [k, s] of props(q.schema)) campos.push({ caminho: `${q.key}.${k}`, titulo: `${q.title} › ${s.title ?? rotulo(k)}`, lista: null });
    } else {
      campos.push({ caminho: q.key, titulo: q.title, lista: null });
    }
  }
  return campos;
}

/** Sugestão para um grupo de campos (uma lista mais os campos de valor único). Igual ao Booster, em três passadas. */
function sugerirNoGrupo(destino: CampoDoDestino[], campos: CampoDaResposta[], fixos: Record<string, string>) {
  const origens = new Map<string, string[]>(destino.map((d) => [d.nome, []]));
  const motivos: Record<string, Motivo> = {};
  const livres = new Set(campos.map((c) => c.caminho));
  const abertos = destino.filter((d) => !d.protegido && !(d.nome in fixos));
  const sinonimos = (d: CampoDoDestino) => [...(SINONIMOS[normalizarNome(d.nome)] ?? []), ...(d.sinonimos ?? [])];
  const pegar = (d: CampoDoDestino, motivo: Motivo, casa: (chave: string) => boolean, todos = false) => {
    if (origens.get(d.nome)!.length) return;
    const achados = [...livres].filter((c) => casa(normalizarNome(ultimoTrecho(c))));
    for (const c of todos ? achados : achados.slice(0, 1)) {
      origens.get(d.nome)!.push(c);
      livres.delete(c);
      motivos[d.nome] = motivo;
    }
  };
  for (const d of abertos) pegar(d, "nome", (k) => k === normalizarNome(d.nome));
  for (const d of abertos) pegar(d, "sinonimo", (k) => sinonimos(d).includes(k), d.juntaVarios);
  // Parecido só para texto livre: num campo com valores fechados, um palpite errado passaria despercebido.
  for (const d of abertos.filter((d) => !d.valores)) {
    const palavras = [normalizarNome(d.nome), ...sinonimos(d)];
    pegar(d, "parecido", (k) => palavras.some((p) => p.length > 3 && k.includes(p)));
  }
  return { origens, motivos, achados: Object.keys(motivos).length };
}

/**
 * Sugere o mapa para uma versão do questionário. Com o mapa da versão anterior, mantém os pares cujo campo
 * ainda existe e sugere só o resto.
 */
export function sugerirMapa(destino: CampoDoDestino[], campos: CampoDaResposta[], anterior?: Mapa): Sugestao {
  const existe = new Set(campos.map((c) => c.caminho));
  const fixos = Object.fromEntries(
    Object.entries(anterior?.fixos ?? {}).filter(([k]) => destino.some((d) => d.nome === k)),
  );
  const mantidos = new Map<string, string[]>();
  const sumiram: Sugestao["sumiram"] = [];
  for (const item of anterior?.itens ?? []) {
    const d = destino.find((x) => x.nome === item.destino);
    if (!d || d.protegido) continue;
    const ficam = item.origens.filter((o) => existe.has(o));
    item.origens.filter((o) => !existe.has(o)).forEach((origem) => sumiram.push({ destino: item.destino, origem }));
    if (ficam.length) mantidos.set(d.nome, ficam);
  }
  const usados = new Set([...mantidos.values()].flat());
  const listaMantida = campos.find((c) => usados.has(c.caminho) && c.lista)?.lista;

  // Cada lista é um grupo; escolhe o que casa mais campos (empate: a primeira lista do questionário).
  const listas = [...new Set(campos.map((c) => c.lista).filter((l): l is string => !!l))];
  const grupos = (listaMantida ? [listaMantida] : listas.length ? listas : [null]).map((lista) =>
    campos.filter((c) => !usados.has(c.caminho) && (c.lista === null || c.lista === lista)),
  );
  const faltam = destino.filter((d) => !mantidos.has(d.nome));
  const melhor = grupos
    .map((g) => sugerirNoGrupo(faltam, g, fixos))
    .reduce((a, b) => (b.achados > a.achados ? b : a));

  const motivos: Record<string, Motivo> = { ...melhor.motivos };
  const itens = destino.map((d): ItemDoMapa => {
    const manteve = mantidos.get(d.nome);
    if (manteve) motivos[d.nome] = "anterior";
    return { destino: d.nome, origens: manteve ?? melhor.origens.get(d.nome) ?? [] };
  });
  const mapa = { itens, fixos };
  return { mapa, motivos, ...pares(destino, campos, mapa), sumiram };
}

/** O que ficou sem par dos dois lados. */
export function pares(destino: CampoDoDestino[], campos: CampoDaResposta[], mapa: Mapa) {
  const usados = new Set(mapa.itens.flatMap((i) => i.origens));
  return {
    semPar: destino
      .filter((d) => !(d.nome in mapa.fixos) && !mapa.itens.find((i) => i.destino === d.nome)?.origens.length)
      .map((d) => d.nome),
    sobrando: campos.filter((c) => !usados.has(c.caminho)).map((c) => c.caminho),
  };
}

const LIMITE_FIXO = 500;

/** Problemas que impedem salvar o mapa. Lista vazia = pode salvar. */
export function validarMapa(destino: CampoDoDestino[], campos: CampoDaResposta[], mapa: Mapa): string[] {
  const problemas: string[] = [];
  const porCaminho = new Map(campos.map((c) => [c.caminho, c]));
  const nomes = new Set(destino.map((d) => d.nome));
  const listas = new Set<string>();
  const vistos = new Set<string>();
  for (const item of mapa.itens) {
    const d = destino.find((x) => x.nome === item.destino);
    if (!d) {
      problemas.push(`O destino não tem o campo "${item.destino}".`);
      continue;
    }
    if (vistos.has(d.nome)) problemas.push(`O campo "${d.titulo}" aparece duas vezes no mapa.`);
    vistos.add(d.nome);
    if (d.protegido && item.origens.length) problemas.push(`"${d.titulo}" não pode vir da resposta: use um valor fixo ou o escopo.`);
    if (!d.juntaVarios && item.origens.length > 1) problemas.push(`"${d.titulo}" aceita um campo só da resposta.`);
    for (const o of item.origens) {
      const c = porCaminho.get(o);
      if (!c) problemas.push(`A resposta não tem o campo "${o}".`);
      else if (c.lista) listas.add(c.lista);
    }
  }
  if (listas.size > 1) problemas.push(`O mapa usa mais de uma lista da resposta (${[...listas].join(", ")}): escolha uma.`);
  for (const [nome, valor] of Object.entries(mapa.fixos)) {
    const d = destino.find((x) => x.nome === nome);
    if (!nomes.has(nome) || !d) problemas.push(`O destino não tem o campo "${nome}" para receber um valor fixo.`);
    else if (typeof valor !== "string" || !valor.trim() || valor.length > LIMITE_FIXO)
      problemas.push(`O valor fixo de "${d.titulo}" precisa ter de 1 a ${LIMITE_FIXO} caracteres.`);
    else if (d.valores && !d.valores.includes(valor)) problemas.push(`"${valor}" não é um valor aceito em "${d.titulo}".`);
  }
  for (const d of destino) {
    if (!d.obrigatorio || d.protegido) continue;
    const item = mapa.itens.find((i) => i.destino === d.nome);
    if (!item?.origens.length && !(d.nome in mapa.fixos)) problemas.push(`"${d.titulo}" é obrigatório: escolha um campo ou um valor fixo.`);
  }
  return problemas;
}

/** Lê um caminho num objeto de resposta (`cartoes[].titulo` dentro de um item já é `titulo`). */
function ler(resposta: Record<string, unknown>, item: Record<string, unknown> | null, caminho: string): unknown {
  const lista = caminho.indexOf("[].");
  if (lista >= 0) return item?.[caminho.slice(lista + 3)];
  const ponto = caminho.indexOf(".");
  if (ponto < 0) return resposta[caminho];
  const obj = resposta[caminho.slice(0, ponto)];
  return obj && typeof obj === "object" ? (obj as Record<string, unknown>)[caminho.slice(ponto + 1)] : undefined;
}

const vazio = (v: unknown) =>
  v === undefined || v === null || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && !v.length);

const comoTexto = (v: unknown): string =>
  typeof v === "string" ? v.trim() : Array.isArray(v) ? v.map(comoTexto).filter(Boolean).join(", ") : typeof v === "object" ? JSON.stringify(v) : String(v);

/**
 * Monta os registros que vão para o destino. Cada item da lista usada vira um registro; sem lista, a resposta
 * inteira vira um registro só. Campo sem valor fica fora do registro (o destino decide se pode).
 */
export function aplicarMapa(
  destino: CampoDoDestino[],
  campos: CampoDaResposta[],
  mapa: Mapa,
  resposta: Record<string, unknown>,
): Record<string, unknown>[] {
  const porCaminho = new Map(campos.map((c) => [c.caminho, c]));
  const lista = mapa.itens.flatMap((i) => i.origens).map((o) => porCaminho.get(o)?.lista).find(Boolean);
  const itens: (Record<string, unknown> | null)[] = lista
    ? (Array.isArray(resposta[lista]) ? (resposta[lista] as unknown[]) : []).filter(
        (x): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x),
      )
    : [null];

  return itens.map((item) => {
    const registro: Record<string, unknown> = {};
    for (const d of destino) {
      const origens = mapa.itens.find((i) => i.destino === d.nome)?.origens ?? [];
      const valores = origens.map((o) => ({ o, v: ler(resposta, item, o) })).filter(({ v }) => !vazio(v));
      let valor: unknown;
      if (d.tipo === "lista") valor = valores.flatMap(({ v }) => (Array.isArray(v) ? v : [v])).map(comoTexto).filter(Boolean);
      else if (valores.length > 1)
        valor = valores.map(({ o, v }) => `${porCaminho.get(o)?.titulo.split(" › ").pop() ?? o}: ${comoTexto(v)}`).join("\n\n");
      else if (valores.length) valor = d.tipo === "numero" && typeof valores[0].v === "number" ? valores[0].v : comoTexto(valores[0].v);
      if (vazio(valor) && d.nome in mapa.fixos) valor = d.tipo === "lista" ? [mapa.fixos[d.nome]] : mapa.fixos[d.nome];
      if (!vazio(valor)) registro[d.nome] = valor;
    }
    return registro;
  });
}
