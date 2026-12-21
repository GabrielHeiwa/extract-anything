import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizarRepo, repoGithubValido } from "./github-repo";

test("repoGithubValido: aceita dono/nome como o GitHub permite", () => {
  for (const repo of ["dono/repo", "a/b", "Dono-1/repo.js", "dono/.github", "dono/meu_repo-2", `d/${"n".repeat(100)}`, `${"d".repeat(39)}/n`]) {
    assert.equal(repoGithubValido(repo), true, repo);
  }
});

test("repoGithubValido: recusa '..', '.' e tudo fora de dono/nome", () => {
  for (const repo of [
    "../..",
    "..",
    "dono/..",
    "dono/.",
    "../repo",
    "./repo",
    "dono.x/repo",
    "-dono/repo",
    "dono/repo/issues",
    "dono//repo",
    "dono/",
    "/repo",
    "sem-barra",
    "",
    "dono/re po",
    "dono/repo?x=1",
    "dono/repo#1",
    "dono/%2e%2e",
    "dono\\repo",
    `${"d".repeat(40)}/n`,
    `d/${"n".repeat(101)}`,
  ]) {
    assert.equal(repoGithubValido(repo), false, repo);
  }
});

test("normalizarRepo: tira espaços, o endereço do GitHub e barras no fim, sem consertar o formato", () => {
  assert.equal(normalizarRepo("  dono/repo  "), "dono/repo");
  assert.equal(normalizarRepo("https://github.com/dono/repo/"), "dono/repo");
  assert.equal(normalizarRepo("HTTPS://www.GitHub.com/dono/repo"), "dono/repo");
  assert.equal(normalizarRepo("https://github.com/../.."), "../..");
  assert.equal(repoGithubValido(normalizarRepo("https://github.com/../..")), false);
});
