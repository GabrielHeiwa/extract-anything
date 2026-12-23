/** GitHub simulado para os testes dos coletores (só as rotas que github-issues e github-prs usam). */
import type { GhComment, GhIssue } from "./github-issues";
import type { GhArquivo, GhComentarioDeRevisao, GhPull, GhRevisao } from "./github-prs";

/** O que a API de pulls devolve para um pull request (a lista vem pela API de issues). */
export interface PrFalso {
  pull: GhPull;
  arquivos: GhArquivo[];
  revisoes: GhRevisao[];
  comentariosDeRevisao: GhComentarioDeRevisao[];
}

export interface GithubFalso {
  issues: GhIssue[];
  comentarios: Record<number, GhComment[]>;
  prs: Record<number, PrFalso>;
  /** Força uma resposta de erro em todas as chamadas. */
  erro?: { status: number; message: string };
  /** Força uma resposta de erro só no caminho dado (por exemplo, "/repos/dono/repo/pulls/4"). */
  erroEm?: Record<string, { status: number; message: string }>;
  porPagina?: number;
  chamadas: { url: string; headers: Record<string, string> }[];
  fetch: typeof fetch;
}

export function issue(n: number, extra: Partial<GhIssue> = {}): GhIssue {
  return {
    number: n,
    title: `Issue ${n}`,
    body: `Corpo da issue ${n}`,
    state: "closed",
    html_url: `https://github.com/dono/repo/issues/${n}`,
    labels: [{ name: "tipo:bug" }],
    user: { login: "pessoa-teste" },
    comments: 0,
    created_at: "2026-12-01T10:00:00Z",
    updated_at: `2026-12-0${Math.min(n, 9)}T12:00:00Z`,
    closed_at: "2026-12-10T10:00:00Z",
    ...extra,
  };
}

/** Pull request fictício: a entrada na lista de issues e os detalhes da API de pulls. */
export function pr(n: number, extra: Partial<GhPull> = {}, issueExtra: Partial<GhIssue> = {}): { issue: GhIssue; falso: PrFalso } {
  const pull: GhPull = {
    number: n,
    title: `PR ${n}`,
    body: `Descrição do PR ${n}`,
    state: "closed",
    merged_at: "2026-12-10T10:00:00Z",
    html_url: `https://github.com/dono/repo/pull/${n}`,
    user: { login: "pessoa-teste" },
    created_at: "2026-12-01T10:00:00Z",
    closed_at: "2026-12-10T10:00:00Z",
    base: { ref: "dev" },
    head: { ref: `feat/item-${n}` },
    changed_files: 1,
    ...extra,
  };
  return {
    issue: issue(n, { title: pull.title, body: pull.body, html_url: pull.html_url, pull_request: { url: "x" }, ...issueExtra }),
    falso: {
      pull,
      arquivos: [{ filename: `src/item-${n}.ts`, status: "modified", additions: 3, deletions: 1 }],
      revisoes: [],
      comentariosDeRevisao: [],
    },
  };
}

export function githubFalso(
  issues: GhIssue[] = [],
  comentarios: Record<number, GhComment[]> = {},
  prs: Record<number, PrFalso> = {},
): GithubFalso {
  const gh: GithubFalso = {
    issues,
    comentarios,
    prs,
    chamadas: [],
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      gh.chamadas.push({ url: url.toString(), headers: { ...(init?.headers as Record<string, string>) } });
      const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
        new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
      if (gh.erro) return json({ message: gh.erro.message }, gh.erro.status);
      const erroAqui = gh.erroEm?.[url.pathname];
      if (erroAqui) return json({ message: erroAqui.message }, erroAqui.status);

      const comments = url.pathname.match(/^\/repos\/[^/]+\/[^/]+\/issues\/(\d+)\/comments$/);
      if (comments) return json(gh.comentarios[Number(comments[1])] ?? []);
      const pulls = url.pathname.match(/^\/repos\/[^/]+\/[^/]+\/pulls\/(\d+)(?:\/(files|reviews|comments))?$/);
      if (pulls) {
        const p = gh.prs[Number(pulls[1])];
        if (!p) return json({ message: "Not Found" }, 404);
        if (!pulls[2]) return json(p.pull);
        return paginado(url, pulls[2] === "files" ? p.arquivos : pulls[2] === "reviews" ? p.revisoes : p.comentariosDeRevisao);
      }
      if (!/^\/repos\/[^/]+\/[^/]+\/issues$/.test(url.pathname)) return json({ message: "Not Found" }, 404);

      const q = url.searchParams;
      const state = q.get("state") ?? "open";
      const since = q.get("since");
      const labels = q.get("labels")?.split(",") ?? [];
      const lista = gh.issues
        .filter((i) => state === "all" || i.state === state)
        .filter((i) => !since || i.updated_at >= since)
        .filter((i) => labels.every((l) => i.labels.some((x) => (typeof x === "string" ? x : x.name) === l)))
        .sort((a, b) => a.updated_at.localeCompare(b.updated_at));
      return paginado(url, lista);
    }) as typeof fetch,
  };
  function paginado(url: URL, lista: unknown[]) {
    const porPagina = gh.porPagina ?? 100;
    const page = Number(url.searchParams.get("page") ?? 1);
    const fatia = lista.slice((page - 1) * porPagina, page * porPagina);
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (page * porPagina < lista.length) {
      const next = new URL(url);
      next.searchParams.set("page", String(page + 1));
      headers.link = `<${next.toString()}>; rel="next"`;
    }
    return new Response(JSON.stringify(fatia), { status: 200, headers });
  }
  return gh;
}
