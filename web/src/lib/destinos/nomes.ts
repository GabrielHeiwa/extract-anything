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
 * Como compara:
 *  - sem diferenciar maiúsculas, acentos e letras de largura cheia ("Ｆｕｌａｎｏ" = "fulano", normalização NFKC);
 *  - qualquer sequência de espaços, tabulações e quebras de linha (inclusive a do Windows) vale um espaço;
 *  - caracteres invisíveis (espaço de largura zero, hífen invisível e parecidos) são ignorados;
 *  - só palavras inteiras ("Ana" não troca dentro de "Banana").
 *
 * Limites (o filtro só acha o que está na lista; cada variação precisa de uma linha própria):
 *  - só o primeiro nome, apelido, abreviação ("Fulano D.") ou plural;
 *  - nome colado ("FulanoDemo", "AcmeApp") ou com hífen, sublinhado ou ponto ("fulano.demo", "acme-demo"),
 *    como logins, e-mails e endereços;
 *  - letras parecidas de outro alfabeto e números no lugar de letras ("Fulan0");
 *  - vírgula ou barra entre as palavras ("Fulano/Demo"), marcação HTML no meio ("Fulano&nbsp;Demo", "<br>") e
 *    hifenização na quebra de linha.
 * O código não sabe se a lista está completa: uma lista com uma linha qualquer já é aceita. Lista ausente ou
 * vazia bloqueia o envio (sem filtro, nada sai), e um nome com menos de 3 letras é recusado, porque trocaria
 * letras soltas do texto.
 */

export const TROCA_PADRAO = "(nome removido)";
export const MINIMO_DE_LETRAS = 3;

export interface NomeProibido {
  nome: string;
  troca: string;
}

/** Lê o arquivo da lista. Ignora linhas vazias e comentários. Nome curto demais é erro (cita só a linha). */
export function lerListaDeNomes(texto: string): NomeProibido[] {
  const nomes: NomeProibido[] = [];
  texto.split(/\r?\n/).forEach((linha, i) => {
    const limpa = linha.trim();
    if (!limpa || limpa.startsWith("#")) return;
    const [nome, troca] = limpa.split("=>").map((p) => p.trim());
    const letras = base(nome).texto.replace(/[^\p{L}\p{N}]/gu, "").length;
    if (!letras) return;
    if (letras < MINIMO_DE_LETRAS)
      throw new Error(`linha ${i + 1} da lista de nomes tem menos de ${MINIMO_DE_LETRAS} letras`);
    nomes.push({ nome, troca: troca || TROCA_PADRAO });
  });
  // Nome mais longo primeiro: "Ana Souza" troca inteiro antes de "Ana".
  return nomes.sort((a, b) => b.nome.length - a.nome.length);
}

const INVISIVEL = /\p{Default_Ignorable_Code_Point}/u;

/**
 * Texto comparável: sem acento, minúsculo, largura normal, espaços juntados e sem invisíveis. Guarda a posição de
 * cada letra no texto original e onde um invisível separava duas letras (conta como fim de palavra).
 */
function base(texto: string) {
  let out = "";
  const pos: number[] = [];
  const quebra: boolean[] = [];
  let invisivelAntes = false;
  let i = 0;
  for (const ch of texto) {
    if (INVISIVEL.test(ch)) {
      invisivelAntes = true;
      i += ch.length;
      continue;
    }
    const b = ch.normalize("NFKC").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s/g, " ");
    for (const c of b) {
      if (c === " " && out.endsWith(" ")) continue;
      out += c;
      // Uma posição por unidade do texto: emoji e outros caracteres fora do plano básico ocupam 2.
      for (let k = 0; k < c.length; k++) {
        pos.push(i);
        quebra.push(k === 0 && invisivelAntes);
      }
      invisivelAntes = false;
    }
    i += ch.length;
  }
  pos.push(texto.length);
  quebra.push(invisivelAntes);
  return { texto: out, pos, quebra };
}

const LETRA = /[\p{L}\p{N}]/u;

// Texto comparável de cada nome da lista, calculado uma vez: a mesma lista filtra milhares de células.
const ALVOS = new WeakMap<NomeProibido, string>();
function alvoDe(n: NomeProibido) {
  let alvo = ALVOS.get(n);
  if (alvo === undefined) {
    alvo = base(n.nome).texto.trim();
    ALVOS.set(n, alvo);
  }
  return alvo;
}

/** Troca os nomes da lista no texto e conta quantas trocas fez. */
export function filtrarNomes(texto: string, lista: NomeProibido[]): { texto: string; trocas: number } {
  let atual = texto;
  let trocas = 0;
  // O texto comparável só muda quando há troca: calcula uma vez e refaz só depois de trocar.
  let b = base(atual);
  for (const n of lista) {
    const { troca } = n;
    const alvo = alvoDe(n);
    let de = b.texto.indexOf(alvo);
    while (de >= 0) {
      const ate = de + alvo.length;
      // Fim de palavra: o vizinho não é letra, ou um invisível separa (ex.: "por\u200BFulano").
      const inteira = (!LETRA.test(b.texto[de - 1] ?? "") || b.quebra[de]) && (!LETRA.test(b.texto[ate] ?? "") || b.quebra[ate]);
      if (inteira) {
        const fim = b.pos[de] + troca.length;
        atual = atual.slice(0, b.pos[de]) + troca + atual.slice(b.pos[ate]);
        trocas++;
        // A busca segue logo depois da troca, medida no texto original: a troca pode conter o nome, e o tamanho
        // dela no texto comparável muda quando encosta num espaço, num acento solto ou num invisível.
        b = base(atual);
        de = b.texto.indexOf(alvo, b.pos.findIndex((p) => p >= fim));
      } else de = b.texto.indexOf(alvo, de + 1);
    }
  }
  return { texto: atual, trocas };
}
