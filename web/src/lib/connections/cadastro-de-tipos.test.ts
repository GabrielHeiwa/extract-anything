import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

// Banco temporário: DATA_DIR precisa existir antes de lib/config ser carregado.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ea-cadastro-"));
const { validarEntrada } = await import("./repo");
const { ConfigInvalida } = await import("./types");

test("cadastro: pasta com config vazia é recusada pela config do próprio coletor", () => {
  assert.throws(
    () => validarEntrada({ tipo: "pasta", nome: "x", config: {} }, false),
    (err: unknown) => err instanceof ConfigInvalida && err.problems.length === 1 && /^config\.caminho: obrigatório/.test(err.problems[0]),
  );
  assert.throws(() => validarEntrada({ tipo: "pasta", nome: "x", config: { caminho: "../fora" } }, false), ConfigInvalida);
  assert.deepEqual(validarEntrada({ tipo: "pasta", nome: "x", config: { caminho: "atas" } }, false).config, { caminho: "atas", subpastas: true });
  assert.deepEqual(validarEntrada({ tipo: "github-prs", nome: "x", config: { repo: "d/r" } }, false).config, { repo: "d/r", labels: [], estado: "all" });
  // Edição: o mesmo tipo pode ir junto; outro tipo, não.
  assert.deepEqual(validarEntrada({ tipo: "pasta", config: { caminho: "." } }, true, "pasta"), {
    tipo: "pasta",
    config: { caminho: ".", subpastas: true },
  });
  assert.throws(() => validarEntrada({ tipo: "github-prs" }, true, "pasta"), /não muda depois de criada/);
});

test("cadastro: tipo da lista sem coletor registrado é recusado, qualquer que seja o tipo", () => {
  for (const tipo of ["github-issues", "github-prs", "pasta"]) {
    assert.throws(
      () => validarEntrada({ tipo, nome: "x", config: {} }, false, undefined, {}),
      (err: unknown) => err instanceof ConfigInvalida && /ainda não tem coletor/.test(err.problems[0]),
      tipo,
    );
  }
});
