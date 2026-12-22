import { NextResponse } from "next/server";
import { ConfigInvalida } from "./connections/types";
import { DestinoInvalido } from "./destinos/catalogo";
import { QuestionnaireError } from "./questionnaire";

export function ok(data: unknown, init?: ResponseInit) {
  return NextResponse.json(data, init);
}

export function fail(status: number, error: string, problems?: string[]) {
  return NextResponse.json({ error, problems }, { status });
}

type Handler<C> = (req: Request, ctx: C) => Promise<Response> | Response;

/** Captura erros e converte em JSON (questionário inválido → 400 com a lista de problemas). */
export function route<C>(handler: Handler<C>): Handler<C> {
  return async (req, ctx) => {
    try {
      return await handler(req, ctx);
    } catch (err) {
      if (err instanceof QuestionnaireError) return fail(400, "Questionário inválido", err.problems);
      if (err instanceof ConfigInvalida) return fail(400, "Fonte conectada inválida", err.problems);
      if (err instanceof DestinoInvalido) return fail(400, err.titulo, err.problems);
      if (err instanceof SyntaxError) return fail(400, `JSON inválido: ${err.message}`);
      console.error(err);
      return fail(500, (err as Error).message);
    }
  };
}

export type Params<T extends string> = { params: Promise<Record<T, string>> };
