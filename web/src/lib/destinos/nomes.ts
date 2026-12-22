/**
 * Filtro de nomes: antes de um registro sair do extract-anything, o código troca nomes de pessoas e de clientes
 * nos campos que qualquer pessoa pode ler (ex.: título e resumo público de um cartão). A instrução no
 * questionário pede isso ao modelo, mas só ela não basta.
 *
 * A lista de nomes nunca fica no código: vem de um arquivo de configuração (fora do repositório), uma linha por
 * nome, com troca opcional:
 *
 *     # comentário
 *     Fulano de Tal
 *     Acme Ltda => o cliente
 *
 * Compara sem diferenciar maiúsculas e acentos, só palavras inteiras ("Ana" não troca dentro de "Banana").
 * Lista ausente ou vazia bloqueia o envio: sem filtro, nada sai.
 */

export const TROCA_PADRAO = "(nome removido)";

export interface NomeProibido {
  nome: string;
  troca: string;
}

/** Lê o arquivo da lista. Ignora linhas vazias e comentários. */
export function lerListaDeNomes(texto: string): NomeProibido[] {
  const nomes: NomeProibido[] = [];
  for (const linha of texto.split(/\r?\n/)) {
    const limpa = linha.trim();
    if (!limpa || limpa.startsWith("#")) continue;
    const [nome, troca] = limpa.split("=>").map((p) => p.trim());
    if (base(nome).texto.trim()) nomes.push({ nome, troca: troca || TROCA_PADRAO });
  }
  // Nome mais longo primeiro: "Ana Souza" troca inteiro antes de "Ana".
  return nomes.sort((a, b) => b.nome.length - a.nome.length);
}

/** Texto sem acento e minúsculo, com a posição de cada letra no texto original. */
function base(texto: string) {
  let out = "";
  const pos: number[] = [];
  let i = 0;
  for (const ch of texto) {
    const b = ch.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s/g, " ");
    for (const c of b) {
      out += c;
      pos.push(i);
    }
    i += ch.length;
  }
  pos.push(texto.length);
  return { texto: out, pos };
}

const LETRA = /[\p{L}\p{N}]/u;

/** Troca os nomes da lista no texto e conta quantas trocas fez. */
export function filtrarNomes(texto: string, lista: NomeProibido[]): { texto: string; trocas: number } {
  let atual = texto;
  let trocas = 0;
  for (const { nome, troca } of lista) {
    const alvo = base(nome).texto.replace(/\s+/g, " ");
    let b = base(atual);
    let de = b.texto.indexOf(alvo);
    while (de >= 0) {
      const ate = de + alvo.length;
      const inteira = !LETRA.test(b.texto[de - 1] ?? "") && !LETRA.test(b.texto[ate] ?? "");
      if (inteira) {
        atual = atual.slice(0, b.pos[de]) + troca + atual.slice(b.pos[ate]);
        trocas++;
        // O texto antes da troca não mudou: a busca segue logo depois dela (a troca pode conter o nome).
        b = base(atual);
        de = b.texto.indexOf(alvo, de + base(troca).texto.length);
      } else de = b.texto.indexOf(alvo, de + 1);
    }
  }
  return { texto: atual, trocas };
}
