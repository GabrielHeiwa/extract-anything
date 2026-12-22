import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { coletorPasta, FALTA_RAIZ, validarConfigPasta } from "./pasta";
import { ConfigInvalida } from "./types";

// Pastas e arquivos fictícios, criados numa pasta temporária.
function raizFalsa(arquivos: Record<string, string>) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "ea-pasta-"));
  const raiz = path.join(base, "liberada");
  for (const [rel, texto] of Object.entries(arquivos)) {
    fs.mkdirSync(path.dirname(path.join(raiz, rel)), { recursive: true });
    fs.writeFileSync(path.join(raiz, rel), texto);
  }
  fs.mkdirSync(raiz, { recursive: true });
  return { base, raiz, env: { COLETOR_PASTA_RAIZ: raiz } };
}
const listar = (caminho: string, env: Record<string, string | undefined>, subpastas = true) =>
  coletorPasta.listarNovos(validarConfigPasta({ caminho, subpastas }), null, { fetch, env });

test("validarConfig: caminho relativo, obrigatório, com a raiz pedida por '.'", () => {
  assert.deepEqual(validarConfigPasta({ caminho: " atas/2026 " }), { caminho: "atas/2026", subpastas: true });
  assert.deepEqual(validarConfigPasta({ caminho: "atas//2026/", subpastas: false }), { caminho: "atas/2026", subpastas: false });
  assert.deepEqual(validarConfigPasta({ caminho: "." }), { caminho: ".", subpastas: true });
  // A saída volta a passar pela validação a cada coleta.
  assert.deepEqual(validarConfigPasta(validarConfigPasta({ caminho: "." })), { caminho: ".", subpastas: true });
  for (const config of [{}, { caminho: "" }, { caminho: "  " }, { caminho: 3 }, null]) {
    assert.throws(() => validarConfigPasta(config), (err: unknown) => err instanceof ConfigInvalida && /obrigatório/.test(err.problems[0]), JSON.stringify(config));
  }
});

test("validarConfig: recusa o que sai da raiz liberada", () => {
  const ruins = ["..", "../fora", "atas/../../fora", "atas/.", "./atas", "/etc", "//etc", "atas\\..\\fora", "C:/fora", "c:", "a/b\0", "a*", "x".repeat(301)];
  for (const caminho of ruins) {
    assert.throws(() => validarConfigPasta({ caminho }), ConfigInvalida, caminho);
  }
  assert.throws(() => validarConfigPasta({ caminho: "atas", subpastas: "sim" }), ConfigInvalida);
});

test("coleta: lê só os formatos da ingestão, sem ocultos, em ordem, com subpastas em tags", async () => {
  const { raiz, env } = raizFalsa({
    "b.md": "# b",
    "a.txt": "a",
    "contratos/2026/c.pdf": "%PDF-falso",
    "contratos/d.docx": "docx-falso",
    "programa.exe": "binário",
    "sem-extensao": "x",
    md: "nome igual a uma extensão, sem extensão",
    ".oculto.md": "não",
    ".git/config.md": "não",
  });
  const r = await listar(".", env);
  assert.equal(r.cursor, null);
  assert.deepEqual(r.itens.map((i) => i.id_externo), ["a.txt", "b.md", "contratos/2026/c.pdf", "contratos/d.docx"]);
  const c = r.itens[2];
  assert.equal(c.titulo, "contratos/2026/c.pdf");
  assert.deepEqual(c.tags, ["contratos", "2026"]);
  assert.equal(c.arquivo, path.join(fs.realpathSync(raiz), "contratos", "2026", "c.pdf"));
  assert.equal(c.conteudo, undefined);
  assert.match(c.atualizado_em, /^\d{4}-\d{2}-\d{2}T/);
  // O endereço da fonte não mostra o caminho do disco, só o caminho dentro da raiz.
  for (const i of r.itens) {
    assert.ok(i.url.startsWith("pasta:"), i.url);
    assert.ok(!i.url.includes(raiz) && !i.titulo.includes(raiz));
  }
  assert.equal(r.itens[0].url, "pasta:a.txt");
});

test("coleta: subpasta da fonte e leitura sem subpastas", async () => {
  const { env } = raizFalsa({ "atas/x.md": "x", "atas/antigas/y.md": "y", "outra/z.md": "z" });
  const r = await listar("atas", env);
  assert.deepEqual(r.itens.map((i) => [i.id_externo, i.url, i.tags]), [
    ["antigas/y.md", "pasta:atas/antigas/y.md", ["antigas"]],
    ["x.md", "pasta:atas/x.md", []],
  ]);
  assert.deepEqual((await listar("atas", env, false)).itens.map((i) => i.id_externo), ["x.md"]);
});

test("segurança: link simbólico não é seguido, nem para arquivo nem para pasta", async () => {
  const { base, raiz, env } = raizFalsa({ "dentro.md": "ok" });
  fs.mkdirSync(path.join(base, "fora"));
  fs.writeFileSync(path.join(base, "fora", "segredo.md"), "fora da raiz");
  fs.symlinkSync(path.join(base, "fora"), path.join(raiz, "atalho"));
  fs.symlinkSync(path.join(base, "fora", "segredo.md"), path.join(raiz, "segredo.md"));
  assert.deepEqual((await listar(".", env)).itens.map((i) => i.id_externo), ["dentro.md"]);
  // Pedir a pasta-atalho direto também não sai da raiz.
  await assert.rejects(listar("atalho", env), /sai da raiz liberada/);
});

test("segurança: a raiz precisa estar no ambiente e existir; a pasta precisa existir e ser pasta", async () => {
  const { raiz, env } = raizFalsa({ "a.md": "a" });
  await assert.rejects(listar(".", {}), new Error(FALTA_RAIZ));
  await assert.rejects(listar(".", { COLETOR_PASTA_RAIZ: " " }), new Error(FALTA_RAIZ));
  await assert.rejects(listar(".", { COLETOR_PASTA_RAIZ: path.join(raiz, "nao-existe") }), /não existe ou não pode ser lida/);
  await assert.rejects(listar("nao-existe", env), /não existe dentro da raiz liberada/);
  await assert.rejects(listar("a.md", env), /não é uma pasta/);
  // A mensagem de erro não mostra o caminho do disco.
  try {
    await listar("nao-existe", env);
  } catch (err) {
    assert.ok(!(err as Error).message.includes(raiz));
  }
});
