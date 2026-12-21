/** Agenda das fontes conectadas: o worker chama `cicloDaAgenda` a cada poucos segundos. */
import { now } from "../db";
import { coletar, type DepsDaColeta } from "./collect";
import { dueConnections } from "./repo";

/** Intervalo entre voltas da agenda no worker. "Coletar agora" começa em até esse tempo. */
export const CICLO_MS = 5_000;

/**
 * Roda as coletas vencidas, uma fonte por vez. Uma fonte que outro ciclo (ou outro worker) já
 * reservou é pulada; a reserva é atômica no banco (claimConnection).
 */
export async function cicloDaAgenda(deps: DepsDaColeta = {}, at = now()) {
  const feitas: string[] = [];
  for (const c of dueConnections(at)) {
    const r = await coletar(c.id, deps);
    if (r) feitas.push(c.id);
  }
  return feitas;
}
