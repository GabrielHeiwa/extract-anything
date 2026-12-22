/** Limites dos coletores que quem administra o servidor pode trocar no web/.env (vazio = o padrão do código). */
export function inteiroDoAmbiente(
  env: Record<string, string | undefined>,
  nome: string,
  padrao: number,
  min: number,
  max: number,
): number {
  const bruto = env[nome]?.trim();
  if (!bruto) return padrao;
  const n = Number(bruto);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`${nome} inválido no web/.env: use um número inteiro de ${min} a ${max}.`);
  }
  return n;
}
