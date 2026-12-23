import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { neutralizarFormula } from "./formula";

// Exportação CSV do projeto: a mesma neutralização de fórmulas do Booster. Dados fictícios.
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "ea-formula-"));
const repo = await import("./repo");
const { csvDoProjeto } = await import("./export");

test("fórmula: = + - @ tab e CR no começo ganham apóstrofo; número e texto comum saem como estão", () => {
  for (const v of ["=1+1", "+55 11 0000", "-1+1", "@SUM(A1)", "\t=1", "\r=1", "-", "+"]) assert.equal(neutralizarFormula(v), `'${v}`, JSON.stringify(v));
  for (const v of ["-12,5", "-3", "+3", "-0.5", "42", "", "texto", "a=1", "e-mail", "'=1"]) assert.equal(neutralizarFormula(v), v, JSON.stringify(v));
});

test("exportação do projeto: resposta com fórmula sai neutralizada, número negativo não", () => {
  const p = repo.createProject(`Fórmulas ${Math.random()}`, "", {
    type: "object",
    properties: { nota: { type: "string", title: "Nota" }, saldo: { type: "number", title: "Saldo" } },
  });
  const versao = repo.getVersion(repo.getProject(p.id)!.active_version_id!)!;
  const fonte = repo.insertSource({
    projectId: p.id,
    kind: "document",
    name: "=nome-perigoso.txt",
    origin: "x.txt",
    scope: { status: "resolved", escopo: { cliente: "acme" }, note: "escopo padrão da fonte" },
  });
  const run = repo.createRun(fonte.id, versao.id, "full");
  const qn = repo.loadQuestionnaire(versao);
  for (const [chave, valor] of [
    ["nota", '=HYPERLINK("http://exemplo.invalid";"clique")'],
    ["saldo", -12.5],
  ] as const) {
    repo.insertAnswer({
      run_id: run.id,
      source_id: fonte.id,
      version_id: versao.id,
      question_key: chave,
      definition_hash: qn.byKey.get(chave)!.definitionHash,
      status: "answered",
      value: JSON.stringify(valor),
      original_value: null,
      evidence: "[]",
      confidence: "high",
      confidence_reasons: "[]",
      reused_from: null,
      reviewed: 0,
    });
  }
  repo.updateRun(run.id, { status: "done", finished_at: new Date().toISOString() });
  const linhas = csvDoProjeto(p.id, versao.id).csv.replace(/^\uFEFF/, "").split("\r\n");
  assert.equal(linhas[1], `'=nome-perigoso.txt;document;cliente=acme;"'=HYPERLINK(""http://exemplo.invalid"";""clique"")";high;-12.5;high`);
});
