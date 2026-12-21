/**
 * Escopo de cada item de uma fonte conectada: a quem o conteúdo pertence (ex.: `projeto=demo, cliente=acme`).
 *
 * Quem decide o escopo é o código, com as regras que uma pessoa configurou na fonte, antes de o item chegar
 * ao modelo. O modelo nunca decide nem muda o escopo.
 *
 * - Escopo padrão da fonte: vale para todo item dela.
 * - Regras por label: "se o item trouxer a label X, o escopo é Y". A regra vence o padrão nas chaves que define;
 *   as outras chaves continuam vindo do padrão.
 * - Duas regras que valem para o mesmo item e discordam numa chave: o item fica sem escopo.
 * - Sem regra e sem padrão: o item fica sem escopo.
 * Item sem escopo fica em "precisa de escopo" e não sai em nenhuma exportação até alguém decidir.
 *
 * Módulo puro (sem banco): a API, a coleta e o formulário da tela usam as mesmas regras.
 */

/** Pares chave=valor. */
export type Escopo = Record<string, string>;

export interface RegraDeEscopo {
  /** Label (rótulo) do item na origem. Comparada sem diferenciar maiúsculas. */
  label: string;
  escopo: Escopo;
}

export type ResolucaoDoEscopo =
  | { estado: "resolvido"; escopo: Escopo; origem: string }
  | { estado: "precisa"; motivo: string };

const CHAVE = /^[a-z][a-z0-9_-]{0,39}$/;
const VALOR = /^[\p{L}\p{N}][\p{L}\p{N}._:/-]{0,79}$/u;
export const MAX_PARES = 10;
export const MAX_REGRAS = 50;
const MAX_LABEL = 100;

/** "cliente=acme, projeto=demo": chaves em ordem alfabética, para o mesmo escopo sair sempre igual. */
export function formatarEscopo(escopo: Escopo | null | undefined): string {
  if (!escopo) return "";
  return Object.keys(escopo)
    .sort()
    .map((k) => `${k}=${escopo[k]}`)
    .join(", ");
}

/** O escopo como ele fica gravado no conteúdo (JSON), já no formato da tela. Gravação ilegível = "". */
export function formatarEscopoGravado(json: string | null | undefined): string {
  if (!json) return "";
  try {
    const valor: unknown = JSON.parse(json);
    if (!valor || typeof valor !== "object" || Array.isArray(valor)) return "";
    return formatarEscopo(
      Object.fromEntries(Object.entries(valor).filter((par): par is [string, string] => typeof par[1] === "string")),
    );
  } catch {
    return "";
  }
}

function conferirPar(chave: string, valor: string, campo: string, problemas: string[]) {
  if (!CHAVE.test(chave) || chave === "constructor") {
    problemas.push(`${campo}: a chave "${chave}" deve começar com letra minúscula e ter só letras minúsculas, números, "_" ou "-"`);
  }
  if (!VALOR.test(valor)) {
    problemas.push(`${campo}: o valor de "${chave}" deve ter letras, números, ".", "_", ":", "/" ou "-", sem espaço (até 80)`);
  }
}

/** Lê o texto da tela ("projeto=demo, cliente=acme"). Texto vazio = escopo vazio. */
export function lerEscopo(texto: string, campo = "escopo"): { escopo: Escopo; problemas: string[] } {
  const escopo: Escopo = {};
  const problemas: string[] = [];
  const partes = texto
    .split(/[,;\n]/)
    .map((p) => p.trim())
    .filter(Boolean);
  for (const parte of partes) {
    const i = parte.indexOf("=");
    if (i < 0) {
      problemas.push(`${campo}: "${parte}" precisa estar no formato chave=valor`);
      continue;
    }
    const chave = parte.slice(0, i).trim();
    const valor = parte.slice(i + 1).trim();
    if (Object.hasOwn(escopo, chave)) {
      problemas.push(`${campo}: a chave "${chave}" aparece mais de uma vez`);
      continue;
    }
    conferirPar(chave, valor, campo, problemas);
    escopo[chave] = valor;
  }
  if (Object.keys(escopo).length > MAX_PARES) problemas.push(`${campo}: no máximo ${MAX_PARES} pares chave=valor`);
  return { escopo, problemas };
}

/** Valida o escopo vindo da API (objeto { chave: valor }). */
export function validarEscopo(raw: unknown, campo: string): { escopo: Escopo; problemas: string[] } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { escopo: {}, problemas: [`${campo}: objeto { chave: valor }`] };
  }
  const escopo: Escopo = {};
  const problemas: string[] = [];
  for (const [chave, valor] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof valor !== "string") {
      problemas.push(`${campo}: o valor de "${chave}" deve ser texto`);
      continue;
    }
    conferirPar(chave, valor.trim(), campo, problemas);
    escopo[chave] = valor.trim();
  }
  if (Object.keys(escopo).length > MAX_PARES) problemas.push(`${campo}: no máximo ${MAX_PARES} pares chave=valor`);
  return { escopo, problemas };
}

/** Valida as regras por label vindas da API. */
export function validarRegras(raw: unknown): { regras: RegraDeEscopo[]; problemas: string[] } {
  if (!Array.isArray(raw)) return { regras: [], problemas: ["regras_escopo: lista de { label, escopo }"] };
  const regras: RegraDeEscopo[] = [];
  const problemas: string[] = [];
  if (raw.length > MAX_REGRAS) problemas.push(`regras_escopo: no máximo ${MAX_REGRAS} regras`);
  const vistas = new Set<string>();
  raw.forEach((r, i) => {
    const campo = `regras_escopo[${i + 1}]`;
    const regra = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
    const label = typeof regra.label === "string" ? regra.label.trim() : "";
    if (!label || label.length > MAX_LABEL) {
      problemas.push(`${campo}: rótulo de 1 a ${MAX_LABEL} caracteres`);
      return;
    }
    if (vistas.has(label.toLowerCase())) {
      problemas.push(`${campo}: já existe uma regra para o rótulo "${label}"`);
      return;
    }
    vistas.add(label.toLowerCase());
    const { escopo, problemas: p } = validarEscopo(regra.escopo, `${campo} (${label})`);
    problemas.push(...p);
    if (!p.length && !Object.keys(escopo).length) problemas.push(`${campo} (${label}): a regra precisa de pelo menos um par chave=valor`);
    regras.push({ label, escopo });
  });
  return { regras, problemas };
}

const aspas = (s: string) => `“${s}”`;

/**
 * Decide o escopo de um item pelas labels dele. Ordem: regra de label > padrão da fonte.
 * Função pura e determinística: o mesmo item com as mesmas regras sempre dá o mesmo resultado.
 */
export function resolverEscopo(padrao: Escopo, regras: RegraDeEscopo[], tags: string[]): ResolucaoDoEscopo {
  const doItem = new Set(tags.map((t) => t.trim().toLowerCase()));
  const valem = regras.filter((r) => doItem.has(r.label.trim().toLowerCase()));

  // Junta as regras que valem; duas regras com valores diferentes para a mesma chave = conflito.
  const porRegra: Escopo = {};
  const deQuem: Record<string, string> = {};
  for (const regra of valem) {
    for (const [chave, valor] of Object.entries(regra.escopo)) {
      if (Object.hasOwn(porRegra, chave) && porRegra[chave] !== valor) {
        return {
          estado: "precisa",
          motivo:
            `conflito: o rótulo ${aspas(deQuem[chave])} diz ${chave}=${porRegra[chave]} ` +
            `e o rótulo ${aspas(regra.label)} diz ${chave}=${valor}`,
        };
      }
      porRegra[chave] = valor;
      deQuem[chave] ??= regra.label;
    }
  }

  const escopo: Escopo = { ...padrao, ...porRegra };
  if (!Object.keys(escopo).length) {
    return {
      estado: "precisa",
      motivo: valem.length
        ? "as regras que valem para o item não definem nenhuma chave"
        : "nenhuma regra de rótulo vale para o item e a fonte não tem escopo padrão",
    };
  }

  const usouPadrao = Object.keys(padrao).some((k) => !(k in porRegra));
  const labels = valem.map((r) => aspas(r.label)).join(", ");
  const origem = !valem.length
    ? "escopo padrão da fonte"
    : `${valem.length === 1 ? "regra do rótulo" : "regras dos rótulos"} ${labels}${usouPadrao ? " e escopo padrão da fonte" : ""}`;
  return { estado: "resolvido", escopo, origem };
}
