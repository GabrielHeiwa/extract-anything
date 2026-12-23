/** Registro dos coletores por tipo. Um coletor novo entra aqui e passa a valer na API e na agenda. */
import { coletorCanalOpenbot } from "./canal-openbot";
import { coletorGithubIssues } from "./github-issues";
import { coletorGithubPrs } from "./github-prs";
import { coletorPasta } from "./pasta";
import { coletorWhatsapp } from "./whatsapp";
import { ConfigInvalida, type Coletor, type TipoDeConexao } from "./types";

export type Coletores = Partial<Record<TipoDeConexao, Coletor<unknown>>>;

export const COLETORES: Coletores = {
  "github-issues": coletorGithubIssues as Coletor<unknown>,
  "github-prs": coletorGithubPrs as Coletor<unknown>,
  pasta: coletorPasta as Coletor<unknown>,
  whatsapp: coletorWhatsapp as Coletor<unknown>,
  "canal-openbot": coletorCanalOpenbot as Coletor<unknown>,
};

export function coletorDe(tipo: string, coletores: Coletores = COLETORES): Coletor<unknown> {
  const c = coletores[tipo as TipoDeConexao];
  if (!c) throw new ConfigInvalida([`tipo: "${tipo}" ainda não tem coletor (disponíveis: ${Object.keys(coletores).join(", ")})`]);
  return c;
}
