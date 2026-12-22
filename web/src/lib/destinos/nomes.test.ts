import assert from "node:assert/strict";
import { test } from "node:test";
import { TROCA_PADRAO, filtrarNomes, lerListaDeNomes } from "./nomes";

const NOMES = /fulano|demo/i;

test("filtro: depois de uma troca, a busca continua logo depois dela, qualquer que seja o texto de troca", () => {
  // Troca com invisível, acento solto ou emoji muda de tamanho no texto comparável: nenhum nome pode ficar para trás.
  const casos: [string, string, number][] = [
    ["Fulano Demo => \u200b", "Fulano Demo Fulano Demo Fulano Demo", 3],
    ["Fulano Demo => \u200b", "Fulano Demo\u200bFulano Demo", 2],
    ["Fulano Demo => \u0301", "Fulano Demo\u200bFulano Demo\u200bFulano Demo", 3],
    ["Fulano Demo => \u00b4x\u00b4", "Fulano Demo Fulano Demo Fulano Demo", 3],
    ["Fulano Demo => \u200b ", "Fulano Demo\u200bFulano Demo\u200bFulano Demo", 3],
    ["Fulano Demo => 🙂", "🚀 Fulano Demo 🚀 Fulano Demo", 2],
    ["Fulano Demo => X", "Fulano Demo, Fulano Demo; Fulano Demo.", 3],
    ["Fulano Demo", "Fulano Demo\u200bFulano Demo\u200bFulano Demo", 3],
  ];
  for (const [lista, texto, n] of casos) {
    const r = filtrarNomes(texto, lerListaDeNomes(lista));
    assert.equal(r.trocas, n, JSON.stringify([lista, texto]));
    assert.doesNotMatch(r.texto, NOMES, JSON.stringify([lista, texto]));
  }
  // Troca que contém o próprio nome: troca cada um uma vez e não entra em laço.
  const r = filtrarNomes("Falei com Fulano Demo e com Fulano Demo.", lerListaDeNomes("Fulano Demo => (Fulano Demo removido)"));
  assert.deepEqual(r, { texto: "Falei com (Fulano Demo removido) e com (Fulano Demo removido).", trocas: 2 });
});

test("lista de nomes: \"Nome =>\" sem texto de troca usa a troca padrão", () => {
  assert.deepEqual(lerListaDeNomes("Fulano Demo =>"), [{ nome: "Fulano Demo", troca: TROCA_PADRAO }]);
  assert.equal(filtrarNomes("Visto por Fulano Demo", lerListaDeNomes("Fulano Demo =>  ")).texto, `Visto por ${TROCA_PADRAO}`);
});

test("filtro: muitos espaços antes do nome e troca que contém o nome: troca cada um uma vez", () => {
  const r = filtrarNomes(`a${" ".repeat(40)}Fulano Demo e Fulano Demo.`, lerListaDeNomes("Fulano Demo => (Fulano Demo removido)"));
  assert.deepEqual(r, { texto: `a${" ".repeat(40)}(Fulano Demo removido) e (Fulano Demo removido).`, trocas: 2 });
});
