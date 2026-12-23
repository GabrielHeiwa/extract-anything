/**
 * Os tipos de destino e os campos que cada um recebe.
 *
 * Galileu: banco de cartões de conhecimento (Postgres). Cada registro vira um cartão. O sigilo (`escopo`) e o
 * cliente nunca vêm do mapa: saem do escopo do conteúdo, decidido em código antes da extração.
 *
 * Booster Reports: um arquivo (CSV ou JSON) por escopo, no formato que o Booster lê (mais abaixo).
 */
import type { CampoDoDestino } from "./mapa";

export type TipoDeDestino = "galileu" | "booster-romaneio" | "booster-contracheque" | "booster-vendas" | "booster-resumo";

export const TIPOS_DE_CARTAO = ["erro", "decisao", "regra-de-negocio", "aprendizado", "padrao"];

export const CAMPOS_GALILEU: CampoDoDestino[] = [
  { nome: "tipo", titulo: "Tipo do cartão", tipo: "texto", obrigatorio: true, valores: TIPOS_DE_CARTAO },
  { nome: "titulo", titulo: "Título", tipo: "texto", obrigatorio: true },
  { nome: "conteudo", titulo: "Conteúdo", tipo: "texto", obrigatorio: true, juntaVarios: true },
  { nome: "resumo_publico", titulo: "Resumo público", tipo: "texto", obrigatorio: true },
  { nome: "tecnologias", titulo: "Tecnologias", tipo: "lista", obrigatorio: false },
  { nome: "valido_ate", titulo: "Válido até", tipo: "data", obrigatorio: false },
  { nome: "dominio", titulo: "Domínio", tipo: "texto", obrigatorio: true, protegido: true },
];

/**
 * Booster Reports V2: gerador de relatórios em PDF a partir de planilha (github.com/GabrielHeiwa/booster-reports-v2,
 * `packages/core/src/templates.ts` e `columns.ts`, commit 7861c8a, licença MIT). O destino não grava em lugar
 * nenhum: monta o arquivo (CSV ou JSON) que o Booster já lê, e a pessoa abre o modelo lá e traz o arquivo.
 *
 * Um tipo de destino por modelo do Booster. Os campos são as colunas da planilha de exemplo do modelo, com o mesmo
 * nome e na mesma ordem, para o Booster ligar tudo sozinho; os sinônimos são os do Booster para essas colunas.
 * Todas são obrigatórias no mapa porque o modelo usa todas (o valor fixo resolve a que a resposta não tem).
 */
export type ModeloDoBooster = "romaneio" | "contracheque" | "vendas" | "resumo";

const coluna = (nome: string, titulo: string, tipo: CampoDoDestino["tipo"] = "texto", sinonimos?: string[]): CampoDoDestino => ({
  nome,
  titulo,
  tipo,
  obrigatorio: true,
  ...(sinonimos ? { sinonimos } : {}),
});

export const MODELOS_DO_BOOSTER: Record<ModeloDoBooster, { nome: string; campos: CampoDoDestino[] }> = {
  romaneio: {
    nome: "Romaneio de carga",
    campos: [
      coluna("destino", "Destino", "texto", ["cidade", "municipio", "localidade", "praca"]),
      coluna("pedido", "Pedido", "texto", ["nota", "nf", "notafiscal", "documento", "numero"]),
      coluna("cliente", "Cliente", "texto", ["destinatario", "razaosocial", "nome", "recebedor"]),
      coluna("endereco", "Endereço", "texto", ["rua", "logradouro", "local"]),
      coluna("volumes", "Volumes", "numero", ["volume", "vol", "vols", "qtd", "quantidade", "caixas"]),
      coluna("peso", "Peso", "numero", ["kg", "pesokg", "pesobruto"]),
    ],
  },
  contracheque: {
    nome: "Contracheque",
    campos: [
      coluna("funcionario", "Funcionário", "texto", ["colaborador", "empregado", "nome"]),
      coluna("cargo", "Cargo", "texto", ["funcao"]),
      coluna("codigo", "Código", "texto", ["cod", "rubrica", "evento"]),
      coluna("descricao", "Descrição", "texto", ["historico", "verba"]),
      coluna("referencia", "Referência"),
      coluna("proventos", "Proventos", "numero", ["provento", "vencimentos", "creditos"]),
      coluna("descontos", "Descontos", "numero", ["desconto", "debitos"]),
    ],
  },
  vendas: {
    nome: "Vendas com subtotais",
    campos: [
      coluna("vendedor", "Vendedor", "texto", ["representante", "consultor"]),
      coluna("data", "Data", "data"),
      coluna("cliente", "Cliente", "texto", ["destinatario", "razaosocial", "nome", "recebedor"]),
      coluna("produto", "Produto", "texto", ["item", "mercadoria"]),
      coluna("regiao", "Região", "texto", ["estado", "uf"]),
      coluna("quantidade", "Quantidade", "numero", ["qtd", "qtde", "unidades"]),
      coluna("valor", "Valor", "numero", ["total", "preco", "valortotal", "faturamento"]),
    ],
  },
  resumo: {
    nome: "Resumo gerencial",
    campos: [
      coluna("mes", "Mês", "texto", ["periodo", "competencia"]),
      coluna("area", "Área", "texto", ["setor", "departamento", "centrodecusto"]),
      coluna("receita", "Receita", "numero", ["faturamento", "entrada", "entradas"]),
      coluna("despesa", "Despesa", "numero", ["custo", "saida", "saidas", "gasto"]),
    ],
  },
};

export interface TipoNoCatalogo {
  titulo: string;
  campos: CampoDoDestino[];
  /** Para os destinos do Booster: o modelo de relatório que abre o arquivo. */
  booster?: { modelo: ModeloDoBooster; nome: string };
}

const booster = (modelo: ModeloDoBooster): TipoNoCatalogo => ({
  titulo: `Booster Reports · ${MODELOS_DO_BOOSTER[modelo].nome}`,
  campos: MODELOS_DO_BOOSTER[modelo].campos,
  booster: { modelo, nome: MODELOS_DO_BOOSTER[modelo].nome },
});

export const TIPOS: Record<TipoDeDestino, TipoNoCatalogo> = {
  galileu: { titulo: "Galileu (banco de cartões)", campos: CAMPOS_GALILEU },
  "booster-romaneio": booster("romaneio"),
  "booster-contracheque": booster("contracheque"),
  "booster-vendas": booster("vendas"),
  "booster-resumo": booster("resumo"),
};

export const TIPOS_DE_DESTINO = Object.keys(TIPOS) as TipoDeDestino[];

/** Quando enviar: ao terminar a extração ou só depois que nada mais precisa de revisão. */
export const ENVIAR_QUANDO = ["concluido", "revisado"] as const;
export type EnviarQuando = (typeof ENVIAR_QUANDO)[number];

/** Entrada inválida na API de destinos; vira 400 com a lista de problemas. */
export class DestinoInvalido extends Error {
  constructor(
    public problems: string[],
    public titulo = "Destino inválido",
  ) {
    super(`${titulo}: ${problems.join("; ")}`);
  }
}
