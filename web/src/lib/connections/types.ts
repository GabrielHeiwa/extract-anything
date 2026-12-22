/**
 * Fonte conectada: configurada uma vez no projeto, coleta sozinha na agenda e manda cada item para a fila atual
 * (normalize → extract) como um conteúdo do projeto.
 *
 * O banco usa nomes em inglês como o resto do schema; a API usa os nomes do contrato combinado com a tela (pt-BR).
 */
import type { FileHandle } from "node:fs/promises";
import type { Escopo, RegraDeEscopo } from "./escopo";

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
  /** JSON { chave: valor }: escopo padrão de todo item da fonte (escopo.ts). */
  scope_default: string;
  /** JSON [{ label, escopo }]: regras por label, que vencem o padrão. */
  scope_rules: string;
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
  /** JSON [texto] ou null: avisos da coleta (item pulado, teto atingido). */
  warnings: string | null;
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
  /** Assinatura barata da origem (ItemColetado.assinatura) da última leitura. */
  signature: string | null;
}

// ---------- contrato do coletor ----------

/** Arquivo local de um item: a coleta lê em pedaços, calculando o hash, sem carregar tudo na memória. */
export interface ArquivoDoItem {
  /** Extensão sem o ponto, minúscula: decide o formato do conteúdo. */
  ext: string;
  /** Teto em bytes, conferido durante a leitura (o arquivo pode crescer depois de listado). */
  maxBytes: number;
  /**
   * Abre o arquivo já conferido pelo coletor (por exemplo: sem seguir link, dentro da raiz). Lança
   * `ItemIgnorado` quando o arquivo não pode ou não deve ser lido.
   */
  abrir(): Promise<FileHandle>;
}

/** O que todo coletor devolve por item (contrato único, seção 11.1 da proposta). */
export interface ItemColetado {
  /** Identificador estável na origem (ex.: número da issue). */
  id_externo: string;
  titulo: string;
  /** Texto do item. Hoje todos os coletores entregam texto (markdown); `arquivo` fica para coletores de arquivo. */
  conteudo?: string;
  /** Arquivo local (alternativa a `conteudo`). */
  arquivo?: ArquivoDoItem;
  /**
   * Assinatura barata da origem (ex.: tamanho e datas do arquivo). Igual à da versão mais recente = nada mudou,
   * e a coleta nem lê o conteúdo. Sem ela, a coleta sempre lê e compara pelo hash.
   */
  assinatura?: string;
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
  /**
   * O que a coleta pulou e seguiu (ex.: um item com defeito, o teto da coleta atingido). Não vira erro: a fonte
   * continua ativa e os outros itens entram; o texto aparece na coleta, para alguém olhar.
   */
  avisos?: string[];
}

/**
 * Um item que não pode ser gravado nesta coleta (arquivo sem permissão, grande demais, trocado por um atalho):
 * vira aviso e a coleta segue com os outros. A mensagem vai para a tela: nunca leva o caminho do disco.
 */
export class ItemIgnorado extends Error {}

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
  /** O que a coleta pulou e seguiu (vazio = nada). */
  avisos: string[];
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
  /** Escopo padrão de todo item da fonte ({} = sem padrão). */
  escopo_padrao: Escopo;
  /** Regras por label: vencem o padrão nas chaves que definem. */
  regras_escopo: RegraDeEscopo[];
  /** Itens da fonte que estão em "precisa de escopo" (fora da exportação até alguém decidir). */
  sem_escopo: number;
  criada_em: string;
  atualizada_em: string;
}

/** Escopo gravado no conteúdo do item. null em `escopo_estado` = o conteúdo foi apagado do projeto. */
export type EstadoDoEscopo = "resolvido" | "precisa";

/** Conteúdo que ficou sem escopo e espera uma decisão humana (de fonte conectada, upload manual ou site). */
export interface ItemSemEscopo {
  source_id: string;
  /** Upload manual ou site, fora das fontes conectadas. */
  enviado_a_mao: boolean;
  /** null se veio à mão ou se a fonte conectada foi apagada depois da coleta. */
  conexao_id: string | null;
  conexao_nome: string | null;
  id_externo: string | null;
  titulo: string;
  url: string;
  tags: string[];
  motivo: string;
  coletado_em: string;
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
  /** Escopo gravado no conteúdo (null enquanto precisa de escopo ou se o conteúdo foi apagado). */
  escopo: Escopo | null;
  escopo_estado: EstadoDoEscopo | null;
  /** De onde veio o escopo, ou por que o item precisa de escopo. */
  escopo_nota: string | null;
  atualizado_em: string;
  coletado_em: string;
}
