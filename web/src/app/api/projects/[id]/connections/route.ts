import { createConnection, listConnectionRows, toConexao, validarEntrada } from "@/lib/connections/repo";
import { fail, ok, route, type Params } from "@/lib/http";
import { getProject } from "@/lib/repo";

export const dynamic = "force-dynamic";

/** Fontes conectadas do projeto, com estado, próxima e última coleta. */
export const GET = route(async (_req, { params }: Params<"id">) => {
  const { id } = await params;
  if (!getProject(id)) return fail(404, "Projeto não encontrado");
  return ok(listConnectionRows(id).map((c) => toConexao(c)));
});

/**
 * Cria uma fonte conectada: { tipo, nome, config, agenda_min?, pausada?, escopo_padrao?, regras_escopo? }.
 * A primeira coleta sai na próxima volta da agenda.
 */
export const POST = route(async (req, { params }: Params<"id">) => {
  const { id } = await params;
  if (!getProject(id)) return fail(404, "Projeto não encontrado");
  const e = validarEntrada(await req.json(), false);
  const c = createConnection(id, {
    tipo: e.tipo!,
    nome: e.nome!,
    config: e.config,
    agenda_min: e.agenda_min!,
    pausada: e.pausada,
    escopo_padrao: e.escopo_padrao,
    regras_escopo: e.regras_escopo,
  });
  return ok(toConexao(c), { status: 201 });
});
