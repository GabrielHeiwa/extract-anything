/**
 * Filtro de segredos no texto de conversas (WhatsApp, canais) antes de gravar o conteúdo: alguém pode colar uma
 * chave numa conversa, e o texto vai para o banco, para a extração e para os destinos.
 *
 * Troca por `[segredo removido]` os formatos conhecidos de chave e token e os valores de credencial do web/.env
 * (variáveis com TOKEN, KEY, SECRET ou PASSWORD no nome, como na mensagem de erro da coleta).
 */
const TROCA = "[segredo removido]";

const FORMATOS: RegExp[] = [
  /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}/g, // OpenAI, Anthropic
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}/g, // GitHub
  /\bgithub_pat_[A-Za-z0-9_]{30,}/g,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/g, // Slack
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS
  /\bAIza[0-9A-Za-z_-]{35}/g, // Google
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];

/**
 * Primeiro os valores inteiros do .env, do mais longo ao mais curto (um valor que contém outro sai inteiro); depois
 * os formatos. Na ordem inversa, um formato trocaria só o começo de uma credencial e deixaria o resto à vista.
 */
export function semSegredosNoTexto(texto: string, env: Record<string, string | undefined> = {}): string {
  const valores = Object.entries(env)
    .filter(([k, v]) => v && v.length >= 8 && /TOKEN|KEY|SECRET|PASSWORD/i.test(k))
    .map(([, v]) => v as string)
    .sort((a, b) => b.length - a.length);
  let out = texto;
  for (const v of valores) out = out.split(v).join(TROCA);
  for (const re of FORMATOS) out = out.replace(re, TROCA);
  return out;
}
