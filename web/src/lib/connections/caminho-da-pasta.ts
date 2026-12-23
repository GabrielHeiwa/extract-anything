/**
 * Regra do caminho de uma fonte `pasta`, sem nada do disco: a mesma conferência roda na tela (formulário) e no
 * servidor (validarConfigPasta). A raiz liberada e os links só o servidor confere.
 */

/** Segmento proibido: oculto (começa com ".", o que inclui "." e "..") ou com caractere inválido (":" de C:, "\"). */
const SEGMENTO_RUIM = /^\.|[\0\\:*?"<>|]/;
const MAX_CAMINHO = 300;

/** As pastas do caminho, sem barras repetidas; "." (a raiz inteira) vira lista vazia. */
export function partesDoCaminho(bruto: string): string[] {
  const limpo = bruto.trim();
  return limpo === "." ? [] : limpo.split("/").filter(Boolean);
}

/** true se o caminho (já sem espaços nas pontas) pode ser usado como pasta dentro da raiz liberada. */
export function caminhoDaPastaValido(bruto: string): boolean {
  const limpo = bruto.trim();
  if (!limpo || limpo.startsWith("/") || limpo.length > MAX_CAMINHO) return false;
  return !partesDoCaminho(limpo).some((p) => SEGMENTO_RUIM.test(p));
}
