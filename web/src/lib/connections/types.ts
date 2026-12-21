/**
 * Fonte conectada: configurada uma vez no projeto, coleta sozinha na agenda e manda cada item para a fila atual
 * (normalize → extract) como um conteúdo do projeto.
 *
 * O banco usa nomes em inglês como o resto do schema; a API usa os nomes do contrato combinado com a tela (pt-BR).
 */

/** Tipos de coletor. Só `github-issues` existe hoje; os outros já têm lugar no modelo. */
export const TIPOS_DE_CONEXAO = ["github-issues", "github-prs", "pasta", "url", "whatsapp", "canal-openbot"] as const;
export type TipoDeConexao = (typeof TIPOS_DE_CONEXAO)[number];

export type EstadoDaConexao = "ativa" | "na_fila" | "coletando" | "pausada" | "erro";

/** Linha da tabela `connections`. `config` é JSON sem credenciais (tokens ficam só no .env). */
export interface ConnectionRow {
  id: string;
  project_id: string;
  type: TipoDeConexao;
  name: string;
  config: string;
  interval_min: number;
  paused: number;
  cursor: string | null;
  next_run_at: string | null;
  collecting_since: string | null;
  created_at: string;
  updated_at: string;
}

export interface ConnectionRunRow {
  id: string;
  connection_id: string;
  status: "running" | "done" | "error";
  started_at: string;
  finished_at: string | null;
  new_count: number;
  updated_count: number;
  same_count: number;
  error: string | null;
}

export interface ConnectionItemRow {
  id: string;
  connection_id: string;
  external_id: string;
  version: number;
  content_hash: string;
  source_id: string | null;
  run_id: string;
  title: string;
  url: string;
  tags: string;
  external_updated_at: string;
  superseded_at: string | null;
  created_at: string;
}

// ---------- contrato do coletor ----------

/** O que todo coletor devolve por item (contrato único, seção 11.1 da proposta). */
export interface ItemColetado {
  /** Identificador estável na origem (ex.: número da issue). */
  id_externo: string;
  titulo: string;
  /** Texto do item. Hoje todos os coletores entregam texto (markdown); `arquivo` fica para coletores de arquivo. */
  conteudo?: string;
  /** Caminho de um arquivo local já baixado (alternativa a `conteudo`). */
  arquivo?: string;
  url: string;
  tags: string[];
  /** Data de atualização na origem (ISO). Vira o cursor da próxima coleta. */
  atualizado_em: string;
}

export interface ContextoDoColetor {
  fetch: typeof fetch;
  env: Record<string, string | undefined>;
}

export interface Coletor<C> {
  tipo: TipoDeConexao;
  /** Valida a configuração vinda da API. Lança `ConfigInvalida` com a lista de problemas. */
  validarConfig(raw: unknown): C;
  /** Itens criados ou alterados desde o cursor (null = desde o início), em ordem de atualização. */
  listarNovos(config: C, cursor: string | null, ctx: ContextoDoColetor): Promise<ListaDoColetor>;
}

export interface ListaDoColetor {
  itens: ItemColetado[];
  /**
   * Até onde a origem foi lida (maior data de atualização vista), contando o que o coletor descartou
   * (ex.: pull requests na lista de issues). null = não andou. Sem isso, uma página só de descartados
   * deixaria o cursor parado e a coleta presa nela para sempre.
   */
  cursor: string | null;
}

export class ConfigInvalida extends Error {
  constructor(public problems: string[]) {
    super(`Configuração inválida: ${problems.join("; ")}`);
  }
}

// ---------- contrato da API (combinado com a tela) ----------

export interface Coleta {
  id: string;
  inicio: string;
  /** null enquanto a coleta roda. */
  fim: string | null;
  /** null enquanto a coleta roda. */
  ok: boolean | null;
  novos: number;
  atualizados: number;
  iguais: number;
  erro: string | null;
}

export interface Conexao {
  id: string;
  projeto_id: string;
  tipo: TipoDeConexao;
  nome: string;
  config: Record<string, unknown>;
  agenda_min: number;
  pausada: boolean;
  estado: EstadoDaConexao;
  proxima_coleta: string | null;
  ultima_coleta: Coleta | null;
  itens_total: number;
  criada_em: string;
  atualizada_em: string;
}

export interface ItemDaConexao {
  id_externo: string;
  titulo: string;
  url: string;
  tags: string[];
  versao: number;
  resultado: "novo" | "atualizado";
  coleta_id: string;
  /** Conteúdo do projeto criado para esta versão (null se a pessoa apagou o conteúdo). */
  source_id: string | null;
  atualizado_em: string;
  coletado_em: string;
}
