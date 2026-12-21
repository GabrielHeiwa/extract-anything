import assert from "node:assert/strict";
import { test } from "node:test";
import { githubFalso, issue } from "./github-fake";
import { coletorGithubIssues, FALTA_TOKEN, issueEmMarkdown, validarConfigGithubIssues } from "./github-issues";
import { ConfigInvalida } from "./types";

const TOKEN = "token-de-teste-123";
const env = { GITHUB_TOKEN: TOKEN };
const config = { repo: "dono/repo", labels: [], estado: "closed" as const };

test("validarConfig: aceita o formato dono/nome e aplica padrões", () => {
  assert.deepEqual(validarConfigGithubIssues({ repo: " dono/repo " }), { repo: "dono/repo", labels: [], estado: "all" });
  assert.deepEqual(validarConfigGithubIssues({ repo: "a/b", labels: ["x"], estado: "closed" }), {
    repo: "a/b",
    labels: ["x"],
    estado: "closed",
  });
});

test("validarConfig: junta todos os problemas", () => {
  assert.throws(
    () => validarConfigGithubIssues({ repo: "sem-barra", labels: ["a,b"], estado: "fechada" }),
    (err: unknown) => err instanceof ConfigInvalida && err.problems.length === 3,
  );
});

test("listarNovos: pagina, ignora pull requests e monta o markdown com os comentários em ordem", async () => {
  const gh = githubFalso(
    [
      issue(1),
      issue(2, { comments: 2, labels: [{ name: "cliente:exemplo" }, "tipo:feature"] }),
      issue(3, { pull_request: { url: "x" } }),
      issue(4),
    ],
    {
      2: [
        { body: "primeiro", user: { login: "a" }, created_at: "2026-12-02T13:00:00Z" },
        { body: "segundo", user: { login: "b" }, created_at: "2026-12-02T14:00:00Z" },
      ],
    },
  );
  gh.porPagina = 2;
  const { itens } = await coletorGithubIssues.listarNovos(config, null, { fetch: gh.fetch, env });

  assert.deepEqual(
    itens.map((i) => i.id_externo),
    ["1", "2", "4"],
  );
  const dois = itens[1];
  assert.equal(dois.titulo, "dono/repo#2 Issue 2");
  assert.equal(dois.url, "https://github.com/dono/repo/issues/2");
  assert.deepEqual(dois.tags, ["cliente:exemplo", "tipo:feature"]);
  assert.equal(dois.atualizado_em, "2026-12-02T12:00:00Z");
  assert.match(dois.conteudo!, /^# Issue 2\n/);
  assert.match(dois.conteudo!, /Labels: cliente:exemplo, tipo:feature/);
  assert.ok(dois.conteudo!.indexOf("primeiro") < dois.conteudo!.indexOf("segundo"));
  assert.match(dois.conteudo!, /## Comentários \(2\)/);

  const lista = gh.chamadas.filter((c) => c.url.includes("/issues?"));
  assert.equal(lista.length, 2, "duas páginas da lista");
  const q = new URL(lista[0].url).searchParams;
  assert.equal(q.get("state"), "closed");
  assert.equal(q.get("sort"), "updated");
  assert.equal(q.get("direction"), "asc");
  assert.equal(q.get("since"), null);
  // Só a issue com comentários busca comentários.
  assert.deepEqual(
    gh.chamadas.filter((c) => c.url.includes("/comments")).map((c) => new URL(c.url).pathname),
    ["/repos/dono/repo/issues/2/comments"],
  );
  assert.ok(gh.chamadas.every((c) => c.headers.authorization === `Bearer ${TOKEN}`));
});

test("listarNovos: manda o cursor como since e o filtro de labels", async () => {
  const gh = githubFalso([issue(1), issue(5, { labels: [{ name: "a" }, { name: "b" }] })]);
  const { itens } = await coletorGithubIssues.listarNovos(
    { ...config, labels: ["a", "b"] },
    "2026-12-03T00:00:00Z",
    { fetch: gh.fetch, env },
  );
  assert.deepEqual(
    itens.map((i) => i.id_externo),
    ["5"],
  );
  const q = new URL(gh.chamadas[0].url).searchParams;
  assert.equal(q.get("since"), "2026-12-03T00:00:00Z");
  assert.equal(q.get("labels"), "a,b");
});

test("listarNovos: o cursor anda também pelos pull requests descartados", async () => {
  const gh = githubFalso([issue(1, { pull_request: {} }), issue(2, { pull_request: {} })]);
  const lista = await coletorGithubIssues.listarNovos(config, null, { fetch: gh.fetch, env });
  assert.deepEqual(lista.itens, []);
  assert.equal(lista.cursor, "2026-12-02T12:00:00Z");
  // Nada lido: o cursor não anda.
  assert.equal((await coletorGithubIssues.listarNovos(config, null, { fetch: githubFalso([]).fetch, env })).cursor, null);
});

test("validarConfig: recusa repo com '..', '.' ou fora do formato dono/nome", () => {
  for (const repo of ["../..", "dono/..", "dono/.", "../repo", "dono/repo/x", "dono/repo?x=1", "-dono/repo", ""]) {
    assert.throws(() => validarConfigGithubIssues({ repo }), ConfigInvalida, repo);
  }
});

test("listarNovos: sem GITHUB_TOKEN falha com mensagem clara e não chama o GitHub", async () => {
  const gh = githubFalso([issue(1)]);
  await assert.rejects(coletorGithubIssues.listarNovos(config, null, { fetch: gh.fetch, env: {} }), {
    message: FALTA_TOKEN,
  });
  assert.equal(gh.chamadas.length, 0);
});

test("listarNovos: erro do GitHub vira mensagem com dica e sem o token", async () => {
  const gh = githubFalso([issue(1)]);
  gh.erro = { status: 404, message: "Not Found" };
  await assert.rejects(coletorGithubIssues.listarNovos(config, null, { fetch: gh.fetch, env }), (err: Error) => {
    assert.match(err.message, /GitHub respondeu 404 em \/repos\/dono\/repo\/issues: Not Found/);
    assert.match(err.message, /não tem acesso/);
    assert.ok(!err.message.includes(TOKEN));
    return true;
  });
});

test("listarNovos: não segue paginação para fora da API do GitHub (o token não vaza)", async () => {
  const chamadas: string[] = [];
  const fetchFalso = (async (input: string | URL | Request) => {
    chamadas.push(String(input));
    return new Response(JSON.stringify([issue(1)]), {
      headers: { link: '<https://outro-site.example/roubar?page=2>; rel="next"' },
    });
  }) as typeof fetch;
  const { itens } = await coletorGithubIssues.listarNovos(config, null, { fetch: fetchFalso, env });
  assert.equal(itens.length, 1);
  assert.equal(chamadas.length, 1);
});

test("listarNovos: GITHUB_API_URL troca a base (GitHub Enterprise ou simulado) e a paginação fica nela", async () => {
  const chamadas: string[] = [];
  const base = "http://127.0.0.1:9999/api/v3";
  const fetchFalso = (async (input: string | URL | Request) => {
    const url = String(input);
    chamadas.push(url);
    const pagina2 = url.includes("page=2");
    return new Response(JSON.stringify([issue(pagina2 ? 2 : 1)]), {
      headers: pagina2 ? {} : { link: `<${base}/repos/dono/repo/issues?page=2>; rel="next"` },
    });
  }) as typeof fetch;
  const { itens } = await coletorGithubIssues.listarNovos(config, null, {
    fetch: fetchFalso,
    env: { ...env, GITHUB_API_URL: `${base}/` },
  });
  assert.equal(itens.length, 2);
  assert.ok(chamadas.every((u) => u.startsWith(`${base}/repos/dono/repo/issues`)));
});

test("issueEmMarkdown: determinístico (mesma issue, mesmo texto)", () => {
  const i = issue(7, { body: null, labels: [] });
  const a = issueEmMarkdown("dono/repo", i, []);
  assert.equal(a, issueEmMarkdown("dono/repo", { ...i }, []));
  assert.match(a, /_\(sem descrição\)_/);
  assert.match(a, /Labels: nenhuma/);
});
