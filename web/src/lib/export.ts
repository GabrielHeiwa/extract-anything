/**
 * Exportação CSV do projeto (separador ";" para abrir direto no Excel em pt-BR).
 *
 * O escopo vai em toda linha, numa coluna obrigatória logo depois do tipo. Ele vem do conteúdo (gravado por
 * código na coleta, antes do modelo), nunca das respostas. Item sem escopo resolvido não sai, venha de fonte
 * conectada, upload manual ou site: fica na tela "Precisam de escopo" até alguém decidir.
 */
import { formatarEscopo } from "./connections/escopo";
import { tableData } from "./dashboard";
import { neutralizarFormula } from "./formula";

const cell = (v: unknown) => {
  // Fórmula ("=", "+", "-", "@", tab ou CR no começo) sai neutralizada: o CSV é aberto direto no Excel.
  const s = neutralizarFormula(v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Pergunta com chave "escopo" não pode tomar o lugar da coluna do escopo do conteúdo. */
const colunaDaPergunta = (key: string) => (key === "escopo" ? "escopo__pergunta" : key);

export function csvDoProjeto(projectId: string, versionId: string) {
  const { columns, rows } = tableData(projectId, versionId);
  const exportaveis = rows.filter((r) => r.escopoEstado === "resolved" && !!formatarEscopo(r.escopo));
  const header = [
    "conteudo",
    "tipo",
    "escopo",
    ...columns.flatMap((c) => [colunaDaPergunta(c.key), `${colunaDaPergunta(c.key)}__confianca`]),
  ];
  const lines = exportaveis.map((r) =>
    [
      r.name,
      r.kind,
      formatarEscopo(r.escopo),
      ...columns.flatMap((c) => {
        const a = r.values[c.key];
        if (!a) return ["", ""];
        const value = a.status === "answered" ? a.value : a.status === "skipped" ? "(não se aplica)" : "(não encontrado)";
        return [value, a.reviewed ? "revisado" : (a.confidence ?? "")];
      }),
    ]
      .map(cell)
      .join(";"),
  );
  return {
    csv: "\uFEFF" + [header.map(cell).join(";"), ...lines].join("\r\n"),
    exportados: exportaveis.length,
    foraSemEscopo: rows.length - exportaveis.length,
  };
}
