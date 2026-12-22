/**
 * Destino Galileu: grava cada registro do mapa como um cartão no banco do Galileu (Postgres).
 *
 * Segurança:
 *  - Conecta como o usuário de banco do agente (sem acesso de administrador). Usuário superusuário ou que
 *    ignora as políticas de linha (BYPASSRLS) é recusado antes de qualquer escrita.
 *  - Senha e chave do agente vêm de arquivos (`*_FILE`, fora do repositório) e vão como parâmetro, nunca no
 *    texto do SQL nem em log.
 *  - Só escreve pelas funções e permissões do agente: `galileu.fontes` (a fonte de onde veio) e
 *    `galileu.registrar` (o cartão, ligado à fonte). Tudo numa transação: ou entram todos os cartões, ou nenhum.
 *  - O sigilo vem do escopo do conteúdo, decidido em código antes da extração, nunca da resposta do modelo.
 *  - Título, resumo público e título da fonte passam pelo filtro de nomes (nomes.ts). Com sigilo `publico`,
 *    todo texto enviado passa (conteúdo, tecnologias e o endereço da fonte). Sem lista de nomes, nada sai.
 *  - O endereço da fonte vai sem usuário e senha e sem o que vem depois de "?" ou "#" (pode ter token ou nome).
 *    Vale também para o título da fonte quando ele é um endereço (página sem título, link direto de arquivo).
 *    Endereço que não dá para ler ou decodificar não vai (na dúvida, não manda). Site com acento, guardado na
 *    forma "xn--" (punycode), é conferido nas duas formas: a legível e o "xn--" que sai.
 *  - Quando o corte tirou algo que separa uma página de outra (consulta, usuário, rota depois de "#/" ou "#!"),
 *    a referência da fonte é `extract-anything:<id>`, para páginas diferentes não virarem uma fonte só.
 */
import fs from "node:fs";
import { domainToUnicode } from "node:url";
import type { Escopo } from "../connections/escopo";
import { TIPOS_DE_CARTAO } from "./catalogo";
import { filtrarNomes, lerListaDeNomes, type NomeProibido } from "./nomes";

/** Envio que não pode sair como está (configuração, escopo, nomes). Não adianta tentar de novo sozinho. */
export class EnvioBloqueado extends Error {}

export interface ConfigGalileu {
  url: string;
  senha: string;
  chave: string;
  nomes: NomeProibido[];
}

/** Lê a configuração do .env. Os segredos vêm de arquivos; a mensagem de erro cita só o nome da variável. */
export function lerConfigGalileu(env: Record<string, string | undefined> = process.env): ConfigGalileu {
  const ler = (variavel: string) => {
    const arquivo = env[variavel];
    if (!arquivo) throw new EnvioBloqueado(`configure ${variavel} no .env (caminho de um arquivo)`);
    try {
      return fs.readFileSync(arquivo, "utf8");
    } catch {
      throw new EnvioBloqueado(`não consegui ler o arquivo de ${variavel}`);
    }
  };
  const url = env.GALILEU_URL ?? "";
  if (!url) throw new EnvioBloqueado("configure GALILEU_URL no .env");
  let senhaNaUrl = false;
  try {
    senhaNaUrl = !!new URL(url).password;
  } catch {
    throw new EnvioBloqueado("GALILEU_URL não é uma URL postgres://");
  }
  if (senhaNaUrl) throw new EnvioBloqueado("tire a senha de GALILEU_URL: ela vai em GALILEU_AGENTE_SENHA_FILE");
  const senha = ler("GALILEU_AGENTE_SENHA_FILE").trim();
  const chave = ler("GALILEU_CHAVE_FILE").trim();
  if (!senha || !chave) throw new EnvioBloqueado("arquivo de senha ou de chave do Galileu vazio");
  let nomes: NomeProibido[];
  try {
    nomes = lerListaDeNomes(ler("GALILEU_NOMES_PROIBIDOS_FILE"));
  } catch (err) {
    if (err instanceof EnvioBloqueado) throw err;
    throw new EnvioBloqueado(`GALILEU_NOMES_PROIBIDOS_FILE: ${(err as Error).message}`);
  }
  if (!nomes.length) throw new EnvioBloqueado("lista de nomes proibidos vazia: sem filtro de nomes, nada é enviado");
  return { url, senha, chave, nomes };
}

// ---------- sigilo ----------

const NIVEL: Record<string, number> = { publico: 0, kaisen: 1, dominio: 2, cliente: 3, privado: 4, secreto: 5 };
const CLIENTE = /^[a-z0-9][a-z0-9-]*$/;

/**
 * Traduz o escopo do conteúdo para o sigilo do Galileu. Chaves usadas: `sigilo` (publico, kaisen, dominio,
 * privado ou secreto), `cliente` (vira `cliente:<nome>`) e `dominio`. Com sigilo e cliente, vale o mais restrito.
 * Sem sigilo nem cliente, ou com valor fora da lista, bloqueia: o código não adivinha a quem o dado pertence.
 */
export function sigiloDoEscopo(escopo: Escopo, dominioFixo?: string) {
  const { sigilo, cliente } = escopo;
  // Object.hasOwn: só os níveis da lista (o `in` aceitaria "toString", "constructor"...).
  if (sigilo !== undefined && (!Object.hasOwn(NIVEL, sigilo) || sigilo === "cliente"))
    throw new EnvioBloqueado(`sigilo "${sigilo}" não existe no Galileu (use publico, kaisen, dominio, privado ou secreto)`);
  if (cliente !== undefined && !CLIENTE.test(cliente))
    throw new EnvioBloqueado("cliente do escopo fora do formato do Galileu (minúsculas, números e hífen)");
  if (sigilo === undefined && cliente === undefined)
    throw new EnvioBloqueado("o escopo do conteúdo não diz o sigilo (sigilo=...) nem o cliente (cliente=...)");
  const porCliente = cliente !== undefined ? `cliente:${cliente}` : undefined;
  const escopoGalileu =
    sigilo === undefined ? porCliente! : porCliente && NIVEL.cliente > NIVEL[sigilo] ? porCliente : sigilo;
  const dominio = escopo.dominio ?? dominioFixo;
  if (!dominio) throw new EnvioBloqueado("sem domínio: defina dominio no escopo do conteúdo ou um valor fixo no mapa");
  return { escopo: escopoGalileu, cliente: cliente ?? null, dominio };
}

// ---------- cartões ----------

export interface PedidoGalileu {
  /** Registros do mapa de/para (campos do catálogo do Galileu). */
  registros: Record<string, unknown>[];
  escopo: Escopo;
  fonte: { id: string; nome: string; origem: string; tipo: string };
}

const ENDERECO_WEB = /^https?:\/\//i;

/**
 * Endereço web que pode sair: sem usuário e senha e sem o que vem depois de "?" ou "#". `cortou` diz se saiu algo
 * que separa uma página de outra (consulta, usuário, rota depois de "#/" ou "#!"). Null se não for endereço válido.
 */
function limparEndereco(endereco: string) {
  let u: URL;
  try {
    u = new URL(endereco.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const cortou = Boolean(u.username || u.password || u.search || /^#[/!]/.test(u.hash));
  return { url: u.origin + u.pathname, site: u.hostname, cortou };
}

/**
 * Endereço como texto para o filtro: decodifica %20 e afins (até 3 vezes, por causa do %2520) e lê de dois jeitos,
 * com "-", "_", ".", "+" e "/" como espaço e com tudo que não é letra ou número como espaço. Null se não der para
 * decodificar (um "%" solto, por exemplo).
 */
function textosDoEndereco(endereco: string): string[] | null {
  let texto = endereco;
  for (let i = 0; i < 3 && /%[0-9a-f]{2}/i.test(texto); i++) {
    try {
      texto = decodeURIComponent(texto);
    } catch {
      return null;
    }
  }
  if (/%[0-9a-f]{2}/i.test(texto)) return null;
  // Site com acento vem como "xn--..." (punycode): sem isto, "acme-demonstração" vira "xn--acme-demonstrao-xkb1e".
  // Confere as duas formas: a legível e o texto "xn--" que é o que sai (nele o nome pode estar inteiro).
  const legivel = texto.replace(/xn--[a-z0-9-]+/gi, (p) => domainToUnicode(p) || p);
  return [texto, legivel].flatMap((t) => [t.replace(/[-_.+/]+/g, " "), t.replace(/[^\p{L}\p{N}]+/gu, " ")]);
}

/** O endereço tem nome da lista, ou não dá para conferir. */
function enderecoComNome(endereco: string, nomes: NomeProibido[]) {
  const textos = textosDoEndereco(endereco);
  return !textos || textos.some((t) => filtrarNomes(t, nomes).trocas > 0);
}

/**
 * Título da fonte quando ele é um endereço: o mesmo corte da `url`. Com nome no caminho, vai só o site; com nome
 * também no site (ou endereço ilegível), um título neutro. Vale em todos os níveis, porque o título sempre passa
 * pelo filtro.
 */
function tituloDeEndereco(endereco: string, nomes: NomeProibido[]) {
  const limpo = limparEndereco(endereco);
  if (!limpo) return "página web";
  const original = endereco.trim().replace(/[?#].*$/s, "");
  if (!enderecoComNome(limpo.url, nomes) && !enderecoComNome(original, nomes)) return limpo.url;
  return enderecoComNome(limpo.site, nomes) ? "página web" : limpo.site;
}

/** Monta os cartões já filtrados e conferidos. Problema em qualquer um bloqueia o envio inteiro. */
export function montarCartoes(pedido: PedidoGalileu, nomes: NomeProibido[]) {
  let trocas = 0;
  const filtrar = (v: unknown) => {
    const r = filtrarNomes(String(v ?? ""), nomes);
    trocas += r.trocas;
    return r.texto;
  };
  const dominioFixo = pedido.registros.find((r) => typeof r.dominio === "string")?.dominio as string | undefined;
  const sigilo = sigiloDoEscopo(pedido.escopo, dominioFixo);
  // Cartão público: qualquer um lê tudo, então todo texto passa pelo filtro, não só título e resumo.
  const publico = sigilo.escopo === "publico";
  const doEscopo = (v: unknown) => (publico ? filtrar(v) : String(v ?? ""));
  const cartoes = pedido.registros.map((r, i) => {
    const c = {
      tipo: String(r.tipo ?? ""),
      titulo: filtrar(r.titulo),
      conteudo: doEscopo(r.conteudo),
      resumo_publico: filtrar(r.resumo_publico),
      tecnologias: Array.isArray(r.tecnologias) ? r.tecnologias.map(doEscopo) : [],
      ...(r.valido_ate ? { valido_ate: String(r.valido_ate) } : {}),
      ...sigilo,
    };
    const problemas = [
      !TIPOS_DE_CARTAO.includes(c.tipo) && `tipo "${c.tipo}" inválido`,
      (c.titulo.length < 5 || c.titulo.length > 120) && "título fora de 5 a 120 caracteres",
      !c.conteudo.trim() && "conteúdo vazio",
      (c.resumo_publico.length < 20 || c.resumo_publico.length > 700) && "resumo público fora de 20 a 700 caracteres",
      c.valido_ate && !/^\d{4}-\d{2}-\d{2}$/.test(c.valido_ate) && "válido até não é uma data AAAA-MM-DD",
    ].filter(Boolean);
    if (problemas.length) throw new EnvioBloqueado(`cartão ${i + 1}: ${problemas.join(", ")}`);
    return c;
  });
  // Sem usuário, senha e o que vem depois de "?" ou "#" (token, nome de quem abriu). Público: se o endereço tem
  // nome, ou não dá para conferir, não vai.
  const origem = String(pedido.fonte.origem ?? "");
  const limpo = ENDERECO_WEB.test(origem.trim()) ? limparEndereco(origem) : null;
  let url = limpo?.url ?? null;
  if (url && publico && (enderecoComNome(url, nomes) || enderecoComNome(origem.trim().replace(/[?#].*$/s, ""), nomes))) url = null;
  const nome = String(pedido.fonte.nome ?? "");
  const fonte = {
    // Corte que tirou algo que separa páginas: a referência é a do extract-anything, não o endereço cortado.
    referencia: url && !limpo?.cortou ? url : `extract-anything:${pedido.fonte.id}`,
    tipo: pedido.fonte.tipo,
    url,
    titulo: filtrar(ENDERECO_WEB.test(nome.trim()) ? tituloDeEndereco(nome, nomes) : nome),
    ...sigilo,
  };
  return { cartoes, fonte, trocas };
}

// ---------- gravação ----------

/** O pedaço do cliente `pg` que usamos (os testes passam um falso). */
export interface ClientePg {
  query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  end(): Promise<void>;
}

export type Conectar = (cfg: ConfigGalileu) => Promise<ClientePg>;

/**
 * Opções da conexão em campos separados: com `connectionString`, o pg troca a senha passada pela da URL
 * (que não tem senha) e a conexão falha.
 */
export function opcoesDaConexao(cfg: Pick<ConfigGalileu, "url" | "senha">) {
  const u = new URL(cfg.url);
  return {
    host: decodeURIComponent(u.hostname),
    port: u.port ? Number(u.port) : 5432,
    user: decodeURIComponent(u.username),
    database: decodeURIComponent(u.pathname.replace(/^\//, "")),
    password: cfg.senha,
    ssl: ["require", "verify-full", "verify-ca"].includes(u.searchParams.get("sslmode") ?? "") || undefined,
    connectionTimeoutMillis: 10_000,
  };
}

const conectarPg: Conectar = async (cfg) => {
  const { default: pg } = await import("pg");
  const client = new pg.Client(opcoesDaConexao(cfg));
  await client.connect();
  return client;
};

export interface ResultadoGalileu {
  ids: string[];
  fonte: string;
  trocas: number;
}

export async function enviarAoGalileu(
  pedido: PedidoGalileu,
  cfg: ConfigGalileu = lerConfigGalileu(),
  conectar: Conectar = conectarPg,
): Promise<ResultadoGalileu> {
  const { cartoes, fonte, trocas } = montarCartoes(pedido, cfg.nomes);
  const db = await conectar(cfg);
  try {
    const papel = (await db.query("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user")).rows[0];
    if (!papel || papel.rolsuper || papel.rolbypassrls)
      throw new EnvioBloqueado("o usuário do banco tem acesso de administrador: use o usuário do agente");
    if (!cartoes.length) return { ids: [], fonte: fonte.referencia, trocas };
    await db.query("BEGIN");
    try {
      await db.query("SELECT set_config('galileu.chave', $1, true)", [cfg.chave]);
      const existe = await db.query("SELECT 1 FROM galileu.fontes WHERE referencia = $1", [fonte.referencia]);
      if (!existe.rows.length)
        await db.query(
          `INSERT INTO galileu.fontes (referencia, tipo, url, titulo, dominio, dono, escopo, cliente)
           VALUES ($1, $2, $3, $4, $5, galileu.agente_atual(), $6, $7)`,
          [fonte.referencia, fonte.tipo, fonte.url, fonte.titulo, fonte.dominio, fonte.escopo, fonte.cliente],
        );
      const ids: string[] = [];
      for (const c of cartoes) {
        const r = await db.query("SELECT galileu.registrar($1::jsonb, $2::text[], '{}'::text[]) AS r", [
          JSON.stringify(c),
          [fonte.referencia],
        ]);
        ids.push(String((r.rows[0]?.r as { id?: string } | undefined)?.id ?? ""));
      }
      await db.query("COMMIT");
      return { ids, fonte: fonte.referencia, trocas };
    } catch (err) {
      await db.query("ROLLBACK").catch(() => {});
      throw err;
    }
  } finally {
    await db.end().catch(() => {});
  }
}
