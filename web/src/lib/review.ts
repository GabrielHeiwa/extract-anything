/** Regras de "o que precisa de revisão" — puro, usado no servidor (totais) e no cliente (filtros, ordenação). */

export interface ReviewableAnswer {
  status: string;
  confidence: string | null;
  reviewed: boolean | number;
}

/** Resposta que pede revisão humana: respondida, com confiança média ou baixa, e ainda não revisada. */
export function needsReview(a: ReviewableAnswer | null | undefined): boolean {
  return Boolean(a && a.status === "answered" && !a.reviewed && (a.confidence === "low" || a.confidence === "medium"));
}

export function countReview(answers: ReviewableAnswer[]) {
  let low = 0;
  let medium = 0;
  for (const a of answers) {
    if (!needsReview(a)) continue;
    if (a.confidence === "low") low++;
    else medium++;
  }
  return { low, medium, total: low + medium };
}

export type RowFilter = "all" | "review" | "reviewed";

/** Filtra linhas (um conteúdo por linha) pelo estado de revisão das suas respostas. */
export function filterRows<R extends { values: Record<string, ReviewableAnswer | null | undefined> }>(rows: R[], filter: RowFilter): R[] {
  if (filter === "all") return rows;
  return rows.filter((r) => {
    const values = Object.values(r.values);
    return filter === "review" ? values.some(needsReview) : values.some((a) => Boolean(a?.reviewed));
  });
}

/** Ordena perguntas pela atenção que pedem: mais respostas de confiança baixa, depois média; empate mantém a ordem do questionário. */
export function byAttention<Q extends { confidence: { low: number; medium: number } }>(questions: Q[]): Q[] {
  return questions
    .map((q, i) => ({ q, i }))
    .sort((a, b) => b.q.confidence.low - a.q.confidence.low || b.q.confidence.medium - a.q.confidence.medium || a.i - b.i)
    .map(({ q }) => q);
}
