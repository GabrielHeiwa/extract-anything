/**
 * Envio automático das respostas aos destinos.
 *
 * Quando uma execução termina (ou a revisão acaba, o escopo é decidido, o mapa é conferido), `avaliar*` decide,
 * para cada destino do projeto, se a resposta pode sair:
 *  - conteúdo sem escopo decidido → `sem_escopo` (nunca sai sem escopo);
 *  - conteúdo de pull request ou de conversa (WhatsApp, canal) com sigilo=publico → `bloqueado` (nunca sai como
 *    público);
 *  - versão do questionário sem mapa conferido → `aguardando_mapa`;
 *  - destino "depois da revisão" com resposta esperando revisão → `aguardando_revisao`;
 *  - senão → `na_fila`, e o worker envia (job `send`).
 * Cada decisão fica registrada em destination_sends, uma linha por execução e destino.
 * Só a execução mais recente de cada conteúdo e versão conta; versão antiga de item substituído não sai.
 */
import { db, newId, now, parseJson } from "../db";
import { enqueue } from "../queue";
import { answersForRun, getRun, getSource, getVersion, loadQuestionnaire, scopeOf } from "../repo";
import { needsReview } from "../review";
import type { Run, Source } from "../types";
import { enviarAoBooster } from "./booster";
import { TIPOS, type TipoDeDestino } from "./catalogo";
import { EnvioBloqueado, enviarAoGalileu, type PedidoGalileu, type ResultadoGalileu } from "./galileu";
import { aplicarMapa, camposDaResposta, validarMapa } from "./mapa";
import { getDestinationRow, getMapaSalvo, listDestinationRows, type DestinationRow, type EstadoDoEnvio, type SendRow } from "./repo";

/** Estados que um novo fato (revisão, escopo, mapa, retomar) pode mudar. */
const REAVALIA: EstadoDoEnvio[] = ["sem_escopo", "aguardando_mapa", "aguardando_revisao", "bloqueado"];

/** Tipo da fonte no destino: de onde o registro veio. */
export const ORIGEM = "extract-anything";

export const SEM_PUBLICO_EM_PR =
  "conteúdo de pull request não sai com sigilo=publico: decida um sigilo interno (dominio, privado ou secreto, por exemplo)";

export const SEM_PUBLICO_EM_CONVERSA =
  "conversa de WhatsApp ou de canal não sai com sigilo=publico: decida um sigilo interno (dominio, privado ou secreto, por exemplo)";

const sigiloPublico = (escopo: Record<string, string>) => escopo.sigilo?.trim().toLowerCase() === "publico";

/** Conteúdo de conversa (WhatsApp ou canal): pela fonte conectada ou, se ela foi apagada, pelo endereço do item. */
function vemDeConversa(source: Source) {
  if (source.origin && /^(?:whatsapp|canal-openbot):/i.test(source.origin)) return true;
  return !!db()
    .prepare(
      `SELECT 1 FROM connection_items ci JOIN connections c ON c.id = ci.connection_id
       WHERE ci.source_id = ? AND c.type IN ('whatsapp', 'canal-openbot') LIMIT 1`,
    )
    .get(source.id);
}

/**
 * Decisão manual de escopo (tela ou API): o motivo fixo para recusar sigilo=publico em pull request ou conversa, ou
 * null. Sem isso o CSV do projeto marcaria o item como público; o envio confere de novo de qualquer jeito.
 */
export function recusaDeSigiloPublico(source: Source, escopo: Record<string, string>): string | null {
  if (!sigiloPublico(escopo)) return null;
  if (vemDePullRequest(source)) return SEM_PUBLICO_EM_PR;
  return vemDeConversa(source) ? SEM_PUBLICO_EM_CONVERSA : null;
}

/** Endereço de pull request (github.com ou GitHub próprio da empresa): dono/repo/pull/N. */
const ENDERECO_DE_PR = /^https?:\/\/[^/?#]+\/[^/?#]+\/[^/?#]+\/pull\/\d+(?:[/?#]|$)/i;

/**
 * O conteúdo veio de um pull request? Pela fonte conectada do tipo github-prs ou, se a fonte foi apagada (o vínculo
 * some, o conteúdo fica), pelo endereço. Pull request traz código, revisões e conversa: nunca sai como público.
 */
function vemDePullRequest(source: Source) {
  if (source.origin && ENDERECO_DE_PR.test(source.origin)) return true;
  return !!db()
    .prepare(
      `SELECT 1 FROM connection_items ci JOIN connections c ON c.id = ci.connection_id
       WHERE ci.source_id = ? AND c.type = 'github-prs' LIMIT 1`,
    )
    .get(source.id);
}

function situacao(d: DestinationRow, run: Run, source: Source): { estado: EstadoDoEnvio; nota: string | null } {
  const escopo = scopeOf(source);
  if (source.scope_status !== "resolved" || !escopo || !Object.keys(escopo).length)
    // A nota do escopo da fonte fala do CSV; aqui o que importa é o que destrava o envio.
    return { estado: "sem_escopo", nota: "decida o escopo do conteúdo para ele ser enviado" };
  if (sigiloPublico(escopo) && vemDePullRequest(source))
    return { estado: "bloqueado", nota: SEM_PUBLICO_EM_PR };
  if (sigiloPublico(escopo) && vemDeConversa(source))
    return { estado: "bloqueado", nota: SEM_PUBLICO_EM_CONVERSA };
  if (!getMapaSalvo(d.id, run.version_id)) {
    const v = getVersion(run.version_id);
    return { estado: "aguardando_mapa", nota: `confira o mapa de/para da versão ${v?.version ?? "?"}` };
  }
  if (d.send_when === "revisado") {
    const n = answersForRun(run.id).filter(needsReview).length;
    if (n) return { estado: "aguardando_revisao", nota: `${n} resposta(s) esperando revisão` };
  }
  return { estado: "na_fila", nota: null };
}

const linha = (destinationId: string, runId: string) =>
  db().prepare("SELECT * FROM destination_sends WHERE destination_id = ? AND run_id = ?").get(destinationId, runId) as SendRow | undefined;

function marcar(id: string, estado: EstadoDoEnvio, extra: { nota?: string | null; registros?: number; ids?: string[]; enviado?: boolean } = {}) {
  db()
    .prepare(
      `UPDATE destination_sends SET status = ?, note = ?, records = COALESCE(?, records), result = COALESCE(?, result),
         sent_at = CASE WHEN ? THEN ? ELSE sent_at END, updated_at = ? WHERE id = ?`,
    )
    .run(estado, extra.nota ?? null, extra.registros ?? null, extra.ids ? JSON.stringify(extra.ids) : null, extra.enviado ? 1 : 0, now(), now(), id);
}

/** É a execução concluída mais recente deste conteúdo nesta versão, e o conteúdo não foi substituído? */
export function vale(run: Run) {
  const r = db()
    .prepare(
      `SELECT id FROM runs WHERE source_id = ? AND version_id = ? AND status = 'done'
         AND NOT EXISTS (SELECT 1 FROM superseded_sources ss WHERE ss.source_id = runs.source_id)
       ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    )
    .get(run.source_id, run.version_id) as { id: string } | undefined;
  return r?.id === run.id;
}

/** Decide o envio de uma execução para um destino e registra. Devolve o estado, ou null se não se aplica. */
export function avaliarEnvio(d: DestinationRow, runId: string): EstadoDoEnvio | null {
  const run = getRun(runId);
  const source = run && getSource(run.source_id);
  if (d.paused || !run || !source || run.status !== "done" || run.project_id !== d.project_id || !vale(run)) return null;
  const atual = linha(d.id, run.id);
  if (atual && !REAVALIA.includes(atual.status)) return atual.status;
  const { estado, nota } = situacao(d, run, source);
  const at = now();
  const id = atual?.id ?? newId();
  db()
    .prepare(
      `INSERT INTO destination_sends (id, destination_id, run_id, source_id, status, note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (destination_id, run_id) DO UPDATE SET status = excluded.status, note = excluded.note, updated_at = excluded.updated_at`,
    )
    .run(id, d.id, run.id, run.source_id, estado, nota, at, at);
  if (estado === "na_fila") enqueue("send", { sendId: id });
  return estado;
}

/** Execução concluída ou revisada: avalia em todos os destinos do projeto. */
export function avaliarEnviosDaExecucao(runId: string) {
  const run = getRun(runId);
  if (!run) return;
  for (const d of listDestinationRows(run.project_id)) avaliarEnvio(d, run.id);
}

/** Escopo decidido: avalia a última execução do conteúdo em cada versão. */
export function avaliarEnviosDoConteudo(sourceId: string) {
  const runs = db()
    .prepare("SELECT DISTINCT version_id FROM runs WHERE source_id = ? AND status = 'done'")
    .all(sourceId) as { version_id: string }[];
  for (const { version_id } of runs) {
    const r = db()
      .prepare("SELECT id FROM runs WHERE source_id = ? AND version_id = ? AND status = 'done' ORDER BY created_at DESC, rowid DESC LIMIT 1")
      .get(sourceId, version_id) as { id: string };
    avaliarEnviosDaExecucao(r.id);
  }
}

/**
 * Mapa conferido, destino retomado ou mudança de "quando enviar": avalia as respostas prontas de toda versão com
 * mapa conferido. Ao conferir o mapa de uma versão, as respostas que já existiam nela também entram na fila.
 */
export function avaliarEnviosDoDestino(destinationId: string) {
  const d = getDestinationRow(destinationId);
  if (!d) return;
  const runs = db()
    .prepare(
      `SELECT r.id FROM runs r JOIN destination_maps m ON m.version_id = r.version_id AND m.destination_id = ?
       WHERE r.project_id = ? AND r.status = 'done'`,
    )
    .all(d.id, d.project_id) as { id: string }[];
  for (const r of runs) avaliarEnvio(d, r.id);
}

/** Envio com erro: volta para a fila. */
export function tentarDeNovo(destinationId: string, sendId: string): boolean {
  const s = db().prepare("SELECT * FROM destination_sends WHERE id = ? AND destination_id = ?").get(sendId, destinationId) as SendRow | undefined;
  if (!s || s.status !== "erro") return false;
  marcar(s.id, "na_fila");
  enqueue("send", { sendId: s.id });
  return true;
}

/** O que o enviador devolve. `nota` troca o texto padrão ("N registro(s) gravado(s)"). */
export type ResultadoDoEnvio = Pick<ResultadoGalileu, "ids" | "trocas"> & { nota?: string };
export type Enviadores = Record<TipoDeDestino, (p: PedidoGalileu) => Promise<ResultadoDoEnvio>>;

const paraOBooster = (tipo: TipoDeDestino) => (p: PedidoGalileu) => enviarAoBooster(p, TIPOS[tipo].campos);

const ENVIADORES: Enviadores = {
  galileu: (p) => enviarAoGalileu(p),
  "booster-romaneio": paraOBooster("booster-romaneio"),
  "booster-contracheque": paraOBooster("booster-contracheque"),
  "booster-vendas": paraOBooster("booster-vendas"),
  "booster-resumo": paraOBooster("booster-resumo"),
};

/** As respostas de uma execução, por pergunta (só as respondidas), como o mapa lê. */
export function respostaDaExecucao(runId: string): Record<string, unknown> {
  return Object.fromEntries(
    answersForRun(runId)
      .filter((a) => a.status === "answered")
      .map((a) => [a.question_key, parseJson<unknown>(a.value, null)]),
  );
}

/**
 * Job `send`: confere de novo, monta os registros pelo mapa e grava no destino. Os testes trocam só os
 * enviadores que usam; os outros tipos seguem com o de verdade.
 */
export async function executarEnvio(sendId: string, trocados: Partial<Enviadores> = {}) {
  const enviadores: Enviadores = { ...ENVIADORES, ...trocados };
  const s = db().prepare("SELECT * FROM destination_sends WHERE id = ?").get(sendId) as SendRow | undefined;
  if (!s || (s.status !== "na_fila" && s.status !== "erro")) return;
  const d = getDestinationRow(s.destination_id);
  const run = getRun(s.run_id);
  const source = getSource(s.source_id);
  if (!d || !run || !source) return;
  if (d.paused) return marcar(s.id, "bloqueado", { nota: "destino pausado: retome para enviar" });
  const { estado, nota } = situacao(d, run, source);
  if (estado !== "na_fila") return marcar(s.id, estado, { nota });

  const campos = camposDaResposta(loadQuestionnaire(getVersion(run.version_id)!));
  const mapa = getMapaSalvo(d.id, run.version_id)!.mapa;
  // A API só salva mapa válido; confere de novo porque o banco local pode ter sido mexido por fora.
  const resposta = respostaDaExecucao(run.id);
  let registros: ReturnType<typeof aplicarMapa>;
  try {
    const problemas = validarMapa(TIPOS[d.type].campos, campos, mapa);
    if (problemas.length) return marcar(s.id, "bloqueado", { nota: `mapa salvo inválido, confira e salve de novo: ${problemas[0]}` });
    registros = aplicarMapa(TIPOS[d.type].campos, campos, mapa, resposta);
  } catch {
    // Formato quebrado ({}, itens nulos, item sem origens): a conferência nem consegue ler o mapa.
    return marcar(s.id, "bloqueado", { nota: "mapa salvo inválido, confira e salve de novo: formato do mapa quebrado" });
  }
  try {
    const r = await enviadores[d.type]({
      registros,
      escopo: scopeOf(source)!,
      fonte: { id: source.id, nome: source.name, origem: source.origin, tipo: ORIGEM },
    });
    const partes = [!registros.length ? "nenhum registro na resposta" : (r.nota ?? `${r.ids.length} registro(s) gravado(s)`)];
    if (r.trocas) partes.push(`${r.trocas} nome(s) trocado(s)`);
    marcar(s.id, "enviado", { nota: partes.join("; "), registros: registros.length, ids: r.ids, enviado: true });
  } catch (err) {
    if (err instanceof EnvioBloqueado) return marcar(s.id, "bloqueado", { nota: err.message, registros: registros.length });
    marcar(s.id, "erro", { nota: (err as Error).message, registros: registros.length });
    throw err;
  }
}
