import { Badge } from "@/components/ui";
import { formatarEscopo, formatarEscopoGravado, type Escopo } from "@/lib/connections/escopo";

/**
 * A linha de escopo embaixo do nome de um conteúdo. Conteúdo enviado à mão não tem escopo
 * e não mostra nada; o que chegou de uma fonte mostra o escopo ou o aviso âmbar.
 */
export function EscopoDoConteudo({
  escopo,
  estado,
  motivo,
}: {
  escopo: string | Escopo | null | undefined;
  estado: string | null | undefined;
  motivo?: string | null;
}) {
  if (estado === "needs_scope") {
    return (
      <div className="mt-0.5">
        <Badge tone="yellow" title={motivo ?? "Fica fora da exportação até alguém decidir o escopo em Fontes conectadas."}>
          precisa de escopo
        </Badge>
      </div>
    );
  }
  const texto = typeof escopo === "string" ? formatarEscopoGravado(escopo) : formatarEscopo(escopo);
  if (!texto) return null;
  return <div className="muted text-xs [overflow-wrap:anywhere]">Escopo: {texto}</div>;
}
