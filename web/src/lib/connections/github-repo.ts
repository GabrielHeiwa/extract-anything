/**
 * Repositório do GitHub no formato "dono/nome". Regra única, usada pela API (validarConfig) e pelo formulário da tela.
 *
 * - dono: letras, números e hífen, até 39 caracteres, sem hífen no começo (regra de contas do GitHub). Sem ponto,
 *   então "..", "." e qualquer outro segmento de caminho ficam de fora.
 * - nome: letras, números, ".", "_" e "-", até 100 caracteres; "." e ".." não são nomes (viram caminho na URL da API).
 */
const DONO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const NOME = /^[A-Za-z0-9._-]{1,100}$/;

export function repoGithubValido(repo: string): boolean {
  const partes = repo.split("/");
  if (partes.length !== 2) return false;
  const [dono, nome] = partes;
  return DONO.test(dono) && NOME.test(nome) && nome !== "." && nome !== "..";
}

/** Limpa o que a pessoa cola no campo: espaços, o endereço "https://github.com/" e barras no fim. Não corrige o formato. */
export function normalizarRepo(texto: string): string {
  return texto
    .trim()
    .replace(/^https?:\/\/(www\.)?github\.com\//i, "")
    .replace(/\/+$/, "");
}
