import assert from "node:assert/strict";
import { test } from "node:test";
import { githubFalso, issue, pr } from "./github-fake";
import { coletorGithubPrs, FALTA_TOKEN_PRS, MAX_ARQUIVOS, MAX_PRS_POR_COLETA, prEmMarkdown, type DetalhesDoPr } from "./github-prs";
import { ConfigInvalida } from "./types";

// Repositório, pessoas e pull requests fictícios; nada chama um GitHub de verdade.
const TOKEN = "token-de-teste-123";
const env = { GITHUB_TOKEN: TOKEN };
const config = coletorGithubPrs.validarConfig({ repo: "dono/repo", estado: "all" });
const ctx = (gh: ReturnType<typeof githubFalso>, e: Record<string, string | undefined> = env) => ({ fetch: gh.fetch, env: e });

test("validarConfig: mesma regra das issues (dono/nome, labels e estado)", () => {
  assert.deepEqual(coletorGithubPrs.validarConfig({ repo: " dono/repo " }), { repo: "dono/repo", labels: [], estado: "all" });
  for (const repo of ["../..", "dono/..", "sem-barra", ""]) {
    assert.throws(() => coletorGithubPrs.validarConfig({ repo }), ConfigInvalida, repo);
  }
});

test("coleta: só os pull requests da lista viram itens, com labels em tags", async () => {
  const p1 = pr(1, {}, { labels: [{ name: "tipo:feature" }, { name: "cliente:demo" }] });
  const p3 = pr(3);
  const gh = githubFalso([p1.issue, issue(2), p3.issue], {}, { 1: p1.falso, 3: p3.falso });
  const r = await coletorGithubPrs.listarNovos(config, null, ctx(gh));

  assert.deepEqual(r.itens.map((i) => i.id_externo), ["1", "3"]);
  const [item] = r.itens;
  assert.equal(item.titulo, "dono/repo#1 PR 1");
  assert.equal(item.url, "https://github.com/dono/repo/pull/1");
  assert.deepEqual(item.tags, ["tipo:feature", "cliente:demo"]);
  assert.equal(item.atualizado_em, "2026-12-01T12:00:00Z");
  assert.equal(item.arquivo, undefined);
  assert.match(item.conteudo!, /^# PR 1\n/);
  // O cursor anda também pela issue descartada.
  assert.equal(r.cursor, "2026-12-03T12:00:00Z");
  for (const c of gh.chamadas) assert.equal(c.headers.authorization, `Bearer ${TOKEN}`);
  const lista = new URL(gh.chamadas[0].url);
  assert.equal(lista.pathname, "/repos/dono/repo/issues");
  assert.equal(lista.searchParams.get("state"), "all");
  assert.equal(lista.searchParams.get("since"), null);
});

test("coleta: o cursor e as labels vão para a lista; sem comentário na conversa, não busca a conversa", async () => {
  const p = pr(5);
  const gh = githubFalso([p.issue], {}, { 5: p.falso });
  const comLabel = coletorGithubPrs.validarConfig({ repo: "dono/repo", labels: ["tipo:feature", "time:web"] });
  await coletorGithubPrs.listarNovos(comLabel, "2026-12-01T00:00:00Z", ctx(gh));
  const q = new URL(gh.chamadas[0].url).searchParams;
  assert.equal(q.get("since"), "2026-12-01T00:00:00Z");
  assert.equal(q.get("labels"), "tipo:feature,time:web");
  assert.ok(!gh.chamadas.some((c) => c.url.includes("/issues/5/comments")));
});

test("markdown: descrição, arquivos, revisões, comentários no código e conversa", async () => {
  const p = pr(7, { body: "Corrige a fila.\n\nPasso a passo no corpo.", changed_files: 2 }, { comments: 1 });
  p.falso.arquivos = [
    { filename: "src/fila.ts", status: "modified", additions: 10, deletions: 2 },
    { filename: "src/nova.ts", status: "renamed", additions: 0, deletions: 0, previous_filename: "src/velha.ts" },
  ];
  p.falso.revisoes = [
    { id: 3, user: { login: "revisora-teste" }, body: "Pode mesclar.", state: "APPROVED", submitted_at: "2026-12-05T10:00:00Z" },
    { id: 2, user: { login: "revisora-teste" }, body: "", state: "COMMENTED", submitted_at: "2026-12-04T10:00:00Z" },
    { id: 1, user: { login: "revisora-teste" }, body: "Falta um teste.", state: "CHANGES_REQUESTED", submitted_at: "2026-12-03T10:00:00Z" },
    { id: 4, user: { login: "rascunho" }, body: "ainda escrevendo", state: "PENDING", submitted_at: null },
  ];
  p.falso.comentariosDeRevisao = [
    { id: 11, user: { login: "revisora-teste" }, body: "Esse limite fica fixo?", path: "src/fila.ts", line: 42, created_at: "2026-12-04T10:00:00Z" },
    { id: 12, user: null, body: "Linha antiga.", path: "src/nova.ts", line: null, original_line: 8, created_at: "2026-12-04T11:00:00Z" },
  ];
  const gh = githubFalso([p.issue], { 7: [{ body: "Obrigada!", user: { login: "pessoa-teste" }, created_at: "2026-12-06T10:00:00Z" }] }, { 7: p.falso });
  const [item] = (await coletorGithubPrs.listarNovos(config, null, ctx(gh))).itens;
  const md = item.conteudo!;

  assert.match(md, /- Pull request: dono\/repo#7 \(mesclado\)/);
  assert.match(md, /- Branch: feat\/item-7 → dev/);
  assert.match(md, /## Descrição\n\nCorrige a fila\.\n\nPasso a passo no corpo\./);
  assert.match(md, /## Arquivos alterados \(2\)\n\n- modified: src\/fila\.ts \(\+10 −2\)\n- renamed: src\/nova\.ts \(antes: src\/velha\.ts\) \(\+0 −0\)/);
  // A revisão pendente e a revisão vazia que só embrulha comentários no código ficam de fora; a ordem é a da data.
  assert.match(md, /## Revisões \(2\)/);
  assert.ok(md.indexOf("pediu mudanças em 2026-12-03") < md.indexOf("aprovou em 2026-12-05"));
  assert.ok(!md.includes("ainda escrevendo"));
  assert.match(md, /## Comentários no código \(2\)\n\n### revisora-teste em src\/fila\.ts:42 em 2026-12-04T10:00:00Z\n\nEsse limite fica fixo\?/);
  assert.match(md, /### desconhecido em src\/nova\.ts:8 em/);
  assert.match(md, /## Conversa \(1\)\n\n### pessoa-teste em 2026-12-06T10:00:00Z\n\nObrigada!/);
});

test("markdown: a mesma conversa em outra ordem dá o mesmo texto (o hash da idempotência não muda à toa)", () => {
  const { falso } = pr(8);
  const revisoes = [
    { id: 1, user: { login: "a" }, body: "um", state: "COMMENTED", submitted_at: "2026-12-03T10:00:00Z" },
    { id: 2, user: { login: "b" }, body: "dois", state: "APPROVED", submitted_at: "2026-12-03T10:00:00Z" },
  ];
  const comentarios = [
    { id: 5, user: { login: "a" }, body: "x", path: "a.ts", line: 1, created_at: "2026-12-03T10:00:00Z" },
    { id: 6, user: { login: "b" }, body: "y", path: "b.ts", line: 2, created_at: "2026-12-02T10:00:00Z" },
  ];
  const d = (r: typeof revisoes, c: typeof comentarios): DetalhesDoPr => ({
    pr: falso.pull,
    labels: [],
    arquivos: falso.arquivos,
    revisoes: r,
    comentariosDeRevisao: c,
    conversa: [],
  });
  assert.equal(prEmMarkdown("dono/repo", d(revisoes, comentarios)), prEmMarkdown("dono/repo", d([...revisoes].reverse(), [...comentarios].reverse())));
});

test("markdown: situação do pull request", () => {
  const { falso } = pr(9);
  const situacao = (extra: Partial<typeof falso.pull>) =>
    prEmMarkdown("dono/repo", { pr: { ...falso.pull, ...extra }, labels: [], arquivos: [], revisoes: [], comentariosDeRevisao: [], conversa: [] }).split("\n")[2];
  assert.equal(situacao({}), "- Pull request: dono/repo#9 (mesclado)");
  assert.equal(situacao({ merged_at: null }), "- Pull request: dono/repo#9 (fechado sem mesclar)");
  assert.equal(situacao({ merged_at: null, closed_at: null, state: "open" }), "- Pull request: dono/repo#9 (aberto)");
  assert.equal(situacao({ merged_at: null, closed_at: null, state: "open", draft: true }), "- Pull request: dono/repo#9 (aberto (rascunho))");
  const vazio = prEmMarkdown("dono/repo", { pr: { ...falso.pull, body: null, changed_files: 0 }, labels: [], arquivos: [], revisoes: [], comentariosDeRevisao: [], conversa: [] });
  assert.match(vazio, /_\(sem descrição\)_/);
  assert.match(vazio, /## Arquivos alterados \(0\)\n\n_\(nenhum\)_/);
});

test("arquivos: lista até o teto e diz quantos ficaram de fora", async () => {
  const total = MAX_ARQUIVOS + 7;
  const p = pr(10, { changed_files: total });
  p.falso.arquivos = Array.from({ length: total }, (_, i) => ({ filename: `src/a${i}.ts`, status: "added", additions: 1, deletions: 0 }));
  const gh = githubFalso([p.issue], {}, { 10: p.falso });
  const [item] = (await coletorGithubPrs.listarNovos(config, null, ctx(gh))).itens;
  assert.equal((item.conteudo!.match(/^- added: /gm) ?? []).length, MAX_ARQUIVOS);
  assert.match(item.conteudo!, /- … e mais 7 arquivo\(s\) não listado\(s\)/);
});

test("teto de pull requests: o resto fica para a próxima coleta pelo cursor", async () => {
  const total = MAX_PRS_POR_COLETA + 5;
  const prs = Array.from({ length: total }, (_, i) =>
    pr(i + 1, {}, { updated_at: `2026-12-01T${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}:00Z` }),
  );
  const gh = githubFalso(prs.map((p) => p.issue), {}, Object.fromEntries(prs.map((p) => [p.issue.number, p.falso])));
  const r = await coletorGithubPrs.listarNovos(config, null, ctx(gh));
  assert.equal(r.itens.length, MAX_PRS_POR_COLETA);
  assert.equal(r.cursor, prs[MAX_PRS_POR_COLETA - 1].issue.updated_at);
  assert.equal(r.cursor, r.itens.at(-1)!.atualizado_em);
  // A próxima coleta (since inclusivo) traz o último montado de novo, que a coleta reconhece como igual, e o resto.
  const proxima = await coletorGithubPrs.listarNovos(config, r.cursor, ctx(gh));
  assert.deepEqual(proxima.itens.map((i) => i.id_externo), prs.slice(MAX_PRS_POR_COLETA - 1).map((p) => String(p.issue.number)));
});

test("sem token: falha antes de qualquer chamada", async () => {
  const gh = githubFalso([pr(1).issue]);
  await assert.rejects(coletorGithubPrs.listarNovos(config, null, ctx(gh, {})), new Error(FALTA_TOKEN_PRS));
  await assert.rejects(coletorGithubPrs.listarNovos(config, null, ctx(gh, { GITHUB_TOKEN: "  " })), new Error(FALTA_TOKEN_PRS));
  assert.equal(gh.chamadas.length, 0);
});

test("erro do GitHub vira mensagem clara (pull request sumiu entre a lista e os detalhes)", async () => {
  const gh = githubFalso([pr(4).issue]);
  await assert.rejects(coletorGithubPrs.listarNovos(config, null, ctx(gh)), /GitHub respondeu 404/);
});
