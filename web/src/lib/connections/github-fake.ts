/** GitHub simulado para os testes do coletor (só as rotas que o coletor github-issues usa). */
import type { GhComment, GhIssue } from "./github-issues";

export interface GithubFalso {
  issues: GhIssue[];
  comentarios: Record<number, GhComment[]>;
  /** Força uma resposta de erro em todas as chamadas. */
  erro?: { status: number; message: string };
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

export function githubFalso(issues: GhIssue[] = [], comentarios: Record<number, GhComment[]> = {}): GithubFalso {
  const gh: GithubFalso = {
    issues,
    comentarios,
    chamadas: [],
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      gh.chamadas.push({ url: url.toString(), headers: { ...(init?.headers as Record<string, string>) } });
      const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
        new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
      if (gh.erro) return json({ message: gh.erro.message }, gh.erro.status);

      const comments = url.pathname.match(/^\/repos\/[^/]+\/[^/]+\/issues\/(\d+)\/comments$/);
      if (comments) return json(gh.comentarios[Number(comments[1])] ?? []);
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
      const porPagina = gh.porPagina ?? 100;
      const page = Number(q.get("page") ?? 1);
      const fatia = lista.slice((page - 1) * porPagina, page * porPagina);
      const headers: Record<string, string> = {};
      if (page * porPagina < lista.length) {
        const next = new URL(url);
        next.searchParams.set("page", String(page + 1));
        headers.link = `<${next.toString()}>; rel="next"`;
      }
      return json(fatia, 200, headers);
    }) as typeof fetch,
  };
  return gh;
}
