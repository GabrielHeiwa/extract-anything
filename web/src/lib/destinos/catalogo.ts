/**
 * Os tipos de destino e os campos que cada um recebe.
 *
 * Galileu: banco de cartões de conhecimento (Postgres). Cada registro vira um cartão. O sigilo (`escopo`) e o
 * cliente nunca vêm do mapa: saem do escopo do conteúdo, decidido em código antes da extração.
 */
import type { CampoDoDestino } from "./mapa";

export type TipoDeDestino = "galileu";

export const TIPOS_DE_CARTAO = ["erro", "decisao", "regra-de-negocio", "aprendizado", "padrao"];

export const CAMPOS_GALILEU: CampoDoDestino[] = [
  { nome: "tipo", titulo: "Tipo do cartão", tipo: "texto", obrigatorio: true, valores: TIPOS_DE_CARTAO },
  { nome: "titulo", titulo: "Título", tipo: "texto", obrigatorio: true },
  { nome: "conteudo", titulo: "Conteúdo", tipo: "texto", obrigatorio: true, juntaVarios: true },
  { nome: "resumo_publico", titulo: "Resumo público", tipo: "texto", obrigatorio: true },
  { nome: "tecnologias", titulo: "Tecnologias", tipo: "lista", obrigatorio: false },
  { nome: "valido_ate", titulo: "Válido até", tipo: "data", obrigatorio: false },
  { nome: "dominio", titulo: "Domínio", tipo: "texto", obrigatorio: true, protegido: true },
];

export const TIPOS: Record<TipoDeDestino, { titulo: string; campos: CampoDoDestino[] }> = {
  galileu: { titulo: "Galileu (banco de cartões)", campos: CAMPOS_GALILEU },
};

export const TIPOS_DE_DESTINO = Object.keys(TIPOS) as TipoDeDestino[];

/** Quando enviar: ao terminar a extração ou só depois que nada mais precisa de revisão. */
export const ENVIAR_QUANDO = ["concluido", "revisado"] as const;
export type EnviarQuando = (typeof ENVIAR_QUANDO)[number];

/** Entrada inválida na API de destinos; vira 400 com a lista de problemas. */
export class DestinoInvalido extends Error {
  constructor(
    public problems: string[],
    public titulo = "Destino inválido",
  ) {
    super(`${titulo}: ${problems.join("; ")}`);
  }
}
