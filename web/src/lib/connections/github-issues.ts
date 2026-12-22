/**
 * Coletor `github-issues`: cada issue (com os comentários em ordem) vira um markdown.
 * O token vem só do ambiente (GITHUB_TOKEN no web/.env); nunca do banco, da API ou da tela.
 */
import { repoGithubValido } from "./github-repo";
import { ConfigInvalida, type Coletor, type ContextoDoColetor, type ItemColetado, type ListaDoColetor } from "./types";

export interface ConfigGithubIssues {
  /** "dono/nome" */
  repo: string;
  /** Só issues com todas estas labels (vazio = todas). */
  labels: string[];
  estado: "open" | "closed" | "all";
}

const API = "https://api.github.com";
/**
 * Teto de itens lidos por coleta (issues e pull requests juntos, antes do filtro). A lista vem em ordem de
 * atualização, então o resto entra na próxima coleta pelo cursor.
 */
export const MAX_ISSUES_POR_COLETA = 500;
export const FALTA_TOKEN =
  "Falta GITHUB_TOKEN no web/.env. O coletor github-issues precisa de um token com leitura de issues do repositório.";

interface GhLabel {
  name: string;
}
interface GhUser {
  login: string;
}
export interface GhIssue {
  number: number;
  title: string;
  body: string | null;
  state: "open" | "closed";
  html_url: string;
  labels: (GhLabel | string)[];
  user: GhUser | null;
  comments: number;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  pull_request?: unknown;
}
export interface GhComment {
  body: string | null;
  user: GhUser | null;
  created_at: string;
}

export function validarConfigGithubIssues(raw: unknown): ConfigGithubIssues {
  const problems: string[] = [];
  const c = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const repo = typeof c.repo === "string" ? c.repo.trim() : "";
  if (!repoGithubValido(repo)) problems.push('config.repo: use o formato "dono/nome"');
  const labels = c.labels ?? [];
  if (!Array.isArray(labels) || labels.some((l) => typeof l !== "string" || !l.trim() || l.includes(","))) {
    problems.push("config.labels: lista de nomes de label (sem vírgula)");
  }
  const estado = c.estado ?? "all";
  if (estado !== "open" && estado !== "closed" && estado !== "all") {
    problems.push('config.estado: "open", "closed" ou "all"');
  }
  if (problems.length) throw new ConfigInvalida(problems);
  return { repo, labels: (labels as string[]).map((l) => l.trim()), estado: estado as ConfigGithubIssues["estado"] };
}

/** Resposta de erro do GitHub, com o status (quem chama decide se pula o item ou para a coleta). */
export class ErroDoGithub extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

function mensagemDeErro(status: number, caminho: string, detalhe: string) {
  const dica =
    status === 401
      ? " (token inválido ou expirado: confira o GITHUB_TOKEN no web/.env)"
      : status === 404
        ? " (repositório não encontrado ou o token não tem acesso a ele)"
        : status === 403 || status === 429
          ? " (sem permissão ou limite de requisições do GitHub; tente de novo mais tarde)"
          : "";
  return `GitHub respondeu ${status} em ${caminho}: ${detalhe}${dica}`;
}

/** Base da API. GITHUB_API_URL serve para GitHub Enterprise e para o GitHub simulado do teste ponta a ponta. */
export const baseDaApi = (env: ContextoDoColetor["env"]) => (env.GITHUB_API_URL?.trim() || API).replace(/\/+$/, "");

function proximaPagina(link: string | null, base: string): string | null {
  if (!link) return null;
  for (const parte of link.split(",")) {
    const m = parte.match(/<([^>]+)>\s*;\s*rel="next"/);
    // Só segue para a mesma API: o token nunca vai para outro endereço.
    if (m && m[1].startsWith(`${base}/`)) return m[1];
  }
  return null;
}

export async function paginas<T>(ctx: ContextoDoColetor, token: string, caminho: string, limite = Infinity): Promise<T[]> {
  const out: T[] = [];
  const base = baseDaApi(ctx.env);
  let url: string | null = `${base}${caminho}`;
  const rotulo = caminho.split("?")[0];
  while (url && out.length < limite) {
    const res = await ctx.fetch(url, {
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "user-agent": "extract-anything",
        "x-github-api-version": "2022-11-28",
      },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      let detalhe = res.statusText || "erro";
      try {
        const body = (await res.json()) as { message?: string };
        if (body.message) detalhe = body.message;
      } catch {}
      throw new ErroDoGithub(res.status, mensagemDeErro(res.status, rotulo, detalhe));
    }
    // Rota de um item só (ex.: um pull request) devolve um objeto: vira uma lista de um.
    const corpo = (await res.json()) as T[] | T;
    out.push(...(Array.isArray(corpo) ? corpo : [corpo]));
    url = proximaPagina(res.headers.get("link"), base);
  }
  return out.slice(0, limite);
}

export const nomeDaLabel = (l: GhLabel | string) => (typeof l === "string" ? l : l.name);

/** Markdown determinístico da issue: o mesmo conteúdo sempre gera o mesmo hash (base da idempotência). */
export function issueEmMarkdown(repo: string, issue: GhIssue, comentarios: GhComment[]): string {
  const labels = issue.labels.map(nomeDaLabel);
  const linhas = [
    `# ${issue.title}`,
    "",
    `- Issue: ${repo}#${issue.number} (${issue.state === "closed" ? "fechada" : "aberta"})`,
    `- Link: ${issue.html_url}`,
    `- Labels: ${labels.length ? labels.join(", ") : "nenhuma"}`,
    `- Aberta por: ${issue.user?.login ?? "desconhecido"} em ${issue.created_at}`,
  ];
  if (issue.closed_at) linhas.push(`- Fechada em: ${issue.closed_at}`);
  linhas.push("", "## Descrição", "", issue.body?.trim() || "_(sem descrição)_");
  linhas.push("", `## Comentários (${comentarios.length})`);
  for (const c of comentarios) {
    linhas.push("", `### ${c.user?.login ?? "desconhecido"} em ${c.created_at}`, "", c.body?.trim() || "_(vazio)_");
  }
  return linhas.join("\n") + "\n";
}

export const coletorGithubIssues: Coletor<ConfigGithubIssues> = {
  tipo: "github-issues",
  validarConfig: validarConfigGithubIssues,
  async listarNovos(config, cursor, ctx): Promise<ListaDoColetor> {
    const token = ctx.env.GITHUB_TOKEN?.trim();
    if (!token) throw new Error(FALTA_TOKEN);
    const params = new URLSearchParams({ state: config.estado, sort: "updated", direction: "asc", per_page: "100" });
    if (config.labels.length) params.set("labels", config.labels.join(","));
    if (cursor) params.set("since", cursor);
    const lidos = await paginas<GhIssue>(ctx, token, `/repos/${config.repo}/issues?${params}`, MAX_ISSUES_POR_COLETA);
    // O cursor anda por tudo o que foi lido, inclusive os pull requests descartados abaixo: se o teto
    // só trouxer PRs, a próxima coleta começa depois deles em vez de ler os mesmos de novo.
    const ate = lidos.reduce<string | null>((max, i) => (!max || i.updated_at > max ? i.updated_at : max), null);
    // A API de issues também devolve pull requests; eles ficam para o coletor github-prs.
    const issues = lidos.filter((i) => !i.pull_request);
    const itens: ItemColetado[] = [];
    for (const issue of issues) {
      const comentarios =
        issue.comments > 0
          ? await paginas<GhComment>(ctx, token, `/repos/${config.repo}/issues/${issue.number}/comments?per_page=100`)
          : [];
      itens.push({
        id_externo: String(issue.number),
        titulo: `${config.repo}#${issue.number} ${issue.title}`,
        conteudo: issueEmMarkdown(config.repo, issue, comentarios),
        url: issue.html_url,
        tags: issue.labels.map(nomeDaLabel),
        atualizado_em: issue.updated_at,
      });
    }
    return { itens, cursor: ate };
  },
};
