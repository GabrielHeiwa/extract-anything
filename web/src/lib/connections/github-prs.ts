/**
 * Coletor `github-prs`: cada pull request vira um markdown com a descrição, a lista de arquivos alterados, as
 * revisões e os comentários de revisão (os do código e os da conversa). As labels vão em `tags`.
 *
 * A lista vem da API de issues (que aceita `since` e filtro de labels; a de pulls não aceita), ficando só com
 * os pull requests. O token vem só do ambiente (GITHUB_TOKEN no web/.env); nunca do banco, da API ou da tela.
 */
import { nomeDaLabel, paginas, validarConfigGithubIssues, type GhComment, type GhIssue } from "./github-issues";
import type { Coletor, ItemColetado, ListaDoColetor } from "./types";

/** Mesma configuração das issues: repositório, labels (todas precisam estar no PR) e estado. */
export type ConfigGithubPrs = ReturnType<typeof validarConfigGithubIssues>;

/** Teto de itens lidos da lista por coleta (issues e pull requests juntos, antes do filtro). */
export const MAX_LIDOS_POR_COLETA = 500;
/**
 * Teto de pull requests montados por coleta. Cada um custa de 4 a 5 chamadas à API; o resto entra na próxima
 * coleta pelo cursor.
 */
export const MAX_PRS_POR_COLETA = 50;
/** Arquivos listados por pull request (o total aparece mesmo quando passa disso). */
export const MAX_ARQUIVOS = 300;
export const FALTA_TOKEN_PRS =
  "Falta GITHUB_TOKEN no web/.env. O coletor github-prs precisa de um token com leitura de pull requests do repositório.";

interface GhUser {
  login: string;
}
export interface GhPull {
  number: number;
  title: string;
  body: string | null;
  state: "open" | "closed";
  draft?: boolean;
  merged_at: string | null;
  html_url: string;
  user: GhUser | null;
  created_at: string;
  closed_at: string | null;
  base: { ref: string };
  head: { ref: string };
  changed_files: number;
}
export interface GhArquivo {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  previous_filename?: string;
}
export interface GhRevisao {
  id: number;
  user: GhUser | null;
  body: string | null;
  state: string;
  submitted_at: string | null;
}
export interface GhComentarioDeRevisao {
  id: number;
  user: GhUser | null;
  body: string | null;
  path: string;
  line?: number | null;
  original_line?: number | null;
  created_at: string;
}

export interface DetalhesDoPr {
  pr: GhPull;
  labels: string[];
  arquivos: GhArquivo[];
  revisoes: GhRevisao[];
  comentariosDeRevisao: GhComentarioDeRevisao[];
  conversa: GhComment[];
}

const REVISAO: Record<string, string> = {
  APPROVED: "aprovou",
  CHANGES_REQUESTED: "pediu mudanças",
  COMMENTED: "comentou",
  DISMISSED: "revisão descartada",
};

const quem = (u: GhUser | null) => u?.login ?? "desconhecido";
const texto = (t: string | null | undefined, vazio: string) => t?.trim() || vazio;
/** Ordem estável (data e depois id): a mesma conversa sempre gera o mesmo markdown, e o mesmo hash. */
const porData = <T extends { id: number }>(data: (x: T) => string) => (a: T, b: T) =>
  data(a).localeCompare(data(b)) || a.id - b.id;

function situacao(pr: GhPull) {
  if (pr.merged_at) return "mesclado";
  if (pr.state === "closed") return "fechado sem mesclar";
  return pr.draft ? "aberto (rascunho)" : "aberto";
}

/** Markdown determinístico do pull request (base da idempotência: nada que muda sozinho, como contadores de leitura). */
export function prEmMarkdown(repo: string, d: DetalhesDoPr): string {
  const { pr } = d;
  const linhas = [
    `# ${pr.title}`,
    "",
    `- Pull request: ${repo}#${pr.number} (${situacao(pr)})`,
    `- Link: ${pr.html_url}`,
    `- Labels: ${d.labels.length ? d.labels.join(", ") : "nenhuma"}`,
    `- Aberto por: ${quem(pr.user)} em ${pr.created_at}`,
    `- Branch: ${pr.head.ref} → ${pr.base.ref}`,
  ];
  if (pr.merged_at) linhas.push(`- Mesclado em: ${pr.merged_at}`);
  else if (pr.closed_at) linhas.push(`- Fechado em: ${pr.closed_at}`);
  linhas.push("", "## Descrição", "", texto(pr.body, "_(sem descrição)_"));

  linhas.push("", `## Arquivos alterados (${pr.changed_files})`, "");
  for (const a of d.arquivos) {
    const de = a.previous_filename && a.previous_filename !== a.filename ? ` (antes: ${a.previous_filename})` : "";
    linhas.push(`- ${a.status}: ${a.filename}${de} (+${a.additions} −${a.deletions})`);
  }
  if (!d.arquivos.length) linhas.push("_(nenhum)_");
  const faltam = pr.changed_files - d.arquivos.length;
  if (faltam > 0) linhas.push(`- … e mais ${faltam} arquivo(s) não listado(s)`);

  // Revisão sem texto que só "comentou" é o envelope dos comentários no código: eles aparecem abaixo.
  const revisoes = d.revisoes
    .filter((r) => r.state !== "PENDING" && (r.body?.trim() || r.state !== "COMMENTED"))
    .sort(porData((r) => r.submitted_at ?? ""));
  linhas.push("", `## Revisões (${revisoes.length})`);
  for (const r of revisoes) {
    linhas.push("", `### ${quem(r.user)} ${REVISAO[r.state] ?? r.state} em ${r.submitted_at ?? "?"}`, "", texto(r.body, "_(sem texto)_"));
  }

  const noCodigo = [...d.comentariosDeRevisao].sort(porData((c) => c.created_at));
  linhas.push("", `## Comentários no código (${noCodigo.length})`);
  for (const c of noCodigo) {
    const linha = c.line ?? c.original_line;
    linhas.push("", `### ${quem(c.user)} em ${c.path}${linha ? `:${linha}` : ""} em ${c.created_at}`, "", texto(c.body, "_(vazio)_"));
  }

  linhas.push("", `## Conversa (${d.conversa.length})`);
  for (const c of d.conversa) {
    linhas.push("", `### ${quem(c.user)} em ${c.created_at}`, "", texto(c.body, "_(vazio)_"));
  }
  return linhas.join("\n") + "\n";
}

export const coletorGithubPrs: Coletor<ConfigGithubPrs> = {
  tipo: "github-prs",
  validarConfig: validarConfigGithubIssues,
  async listarNovos(config, cursor, ctx): Promise<ListaDoColetor> {
    const token = ctx.env.GITHUB_TOKEN?.trim();
    if (!token) throw new Error(FALTA_TOKEN_PRS);
    const params = new URLSearchParams({ state: config.estado, sort: "updated", direction: "asc", per_page: "100" });
    if (config.labels.length) params.set("labels", config.labels.join(","));
    if (cursor) params.set("since", cursor);
    const lidos = await paginas<GhIssue>(ctx, token, `/repos/${config.repo}/issues?${params}`, MAX_LIDOS_POR_COLETA);
    let prs = lidos.filter((i) => i.pull_request);
    // O cursor anda por tudo o que foi lido (as issues descartadas também), menos quando o teto de PRs cortou a
    // lista: aí ele para no último PR montado, e a próxima coleta continua dali.
    let ate = lidos.reduce<string | null>((max, i) => (!max || i.updated_at > max ? i.updated_at : max), null);
    if (prs.length > MAX_PRS_POR_COLETA) {
      prs = prs.slice(0, MAX_PRS_POR_COLETA);
      ate = prs.at(-1)!.updated_at;
    }

    const base = `/repos/${config.repo}`;
    const itens: ItemColetado[] = [];
    for (const i of prs) {
      const n = i.number;
      const [pr] = await paginas<GhPull>(ctx, token, `${base}/pulls/${n}`, 1);
      const arquivos = await paginas<GhArquivo>(ctx, token, `${base}/pulls/${n}/files?per_page=100`, MAX_ARQUIVOS);
      const revisoes = await paginas<GhRevisao>(ctx, token, `${base}/pulls/${n}/reviews?per_page=100`);
      const comentariosDeRevisao = await paginas<GhComentarioDeRevisao>(ctx, token, `${base}/pulls/${n}/comments?per_page=100`);
      const conversa = i.comments > 0 ? await paginas<GhComment>(ctx, token, `${base}/issues/${n}/comments?per_page=100`) : [];
      const labels = i.labels.map(nomeDaLabel);
      itens.push({
        id_externo: String(n),
        titulo: `${config.repo}#${n} ${pr.title}`,
        conteudo: prEmMarkdown(config.repo, { pr, labels, arquivos, revisoes, comentariosDeRevisao, conversa }),
        url: pr.html_url,
        tags: labels,
        atualizado_em: i.updated_at,
      });
    }
    return { itens, cursor: ate };
  },
};
