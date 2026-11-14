/**
 * Servidor HTTP que imita a API de Chat Completions da OpenAI, com respostas determinísticas.
 *
 * A extração usa Structured Outputs: o pedido traz o JSON Schema da resposta (q1, q2, ...) e
 * a lista de perguntas no formato "- q1 [chave]: pergunta". As respostas vêm de um roteiro
 * por chave de pergunta, escolhido pelo conteúdo enviado, e são conferidas contra o schema
 * pedido. Assim o teste exercita o motor inteiro (camadas, condições, confiança, reaproveitamento)
 * sem rede, sem custo e sempre com o mesmo resultado.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";

export interface ScriptedAnswer {
  value: unknown;
  /** Trecho literal do conteúdo usado como evidência. */
  quote?: string;
}

/** Roteiro: se o conteúdo contém `when`, responde com `answers` (perguntas fora dele: não encontrado). */
export interface Script {
  when: string;
  answers: Record<string, ScriptedAnswer>;
}

export interface FakeOpenAI {
  url: string;
  /** Chamadas recebidas: chaves perguntadas em cada uma e a temperatura usada. */
  calls: { keys: string[]; temperature: number | undefined }[];
  close: () => Promise<void>;
}

type Json = Record<string, unknown>;

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

/** Confere (de forma simplificada) se o valor respeita o schema strict pedido pela aplicação. */
function conforms(schema: Json, value: unknown, path: string): void {
  if (Array.isArray(schema.anyOf)) {
    const errors: string[] = [];
    for (const s of schema.anyOf as Json[]) {
      try {
        conforms(s, value, path);
        return;
      } catch (err) {
        errors.push((err as Error).message);
      }
    }
    throw new Error(`${path}: nenhuma alternativa do anyOf aceita ${JSON.stringify(value)} (${errors.join("; ")})`);
  }
  const types = Array.isArray(schema.type) ? (schema.type as string[]) : [schema.type as string];
  const actual =
    value === null ? "null" : Array.isArray(value) ? "array" : Number.isInteger(value) ? "integer" : typeof value;
  const ok = types.some((t) => t === actual || (t === "number" && actual === "integer"));
  if (!ok) throw new Error(`${path}: esperado ${types.join("|")}, veio ${actual}`);
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    throw new Error(`${path}: ${JSON.stringify(value)} fora do enum ${JSON.stringify(schema.enum)}`);
  }
  if (actual === "object") {
    const props = (schema.properties ?? {}) as Record<string, Json>;
    const obj = value as Json;
    for (const k of (schema.required ?? []) as string[]) {
      if (!(k in obj)) throw new Error(`${path}.${k}: obrigatório no modo strict`);
    }
    for (const [k, v] of Object.entries(obj)) {
      if (!props[k]) throw new Error(`${path}.${k}: propriedade não declarada`);
      conforms(props[k], v, `${path}.${k}`);
    }
  }
  if (actual === "array") (value as unknown[]).forEach((v, i) => conforms(schema.items as Json, v, `${path}[${i}]`));
}

/** Completa objetos com null nos campos opcionais (o modo strict exige todas as chaves). */
function fillNulls(schema: Json, value: unknown): unknown {
  const variant = Array.isArray(schema.anyOf) ? (schema.anyOf as Json[]).find((s) => s.type === "object") : schema;
  if (!variant || value === null || typeof value !== "object" || Array.isArray(value)) return value;
  const props = (variant.properties ?? {}) as Record<string, Json>;
  const out: Json = {};
  for (const k of Object.keys(props)) out[k] = k in (value as Json) ? fillNulls(props[k], (value as Json)[k]) : null;
  return out;
}

export async function startFakeOpenAI(scripts: Script[]): Promise<FakeOpenAI> {
  const calls: FakeOpenAI["calls"] = [];

  async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    try {
      if (req.method !== "POST" || !req.url?.endsWith("/chat/completions")) {
        return send(404, { error: { message: `rota não simulada: ${req.method} ${req.url}` } });
      }
      const body = JSON.parse(await readBody(req)) as Json;
      const messages = body.messages as { role: string; content: string }[];
      const user = messages.find((m) => m.role === "user")?.content ?? "";
      const content = /<conteudo>\n([\s\S]*?)\n<\/conteudo>/.exec(user)?.[1] ?? "";
      const location = /^\[([^\]]+)\]/m.exec(content)?.[1] ?? "documento";
      const questions = [...user.matchAll(/^- (q\d+) \[([^\]]+)\]:/gm)].map((m) => ({ id: m[1], key: m[2] }));
      const schema = (body.response_format as Json).json_schema as Json;
      const responseSchema = schema.schema as Json;
      if (schema.strict !== true) throw new Error("a aplicação deveria pedir strict: true");

      const script = scripts.find((s) => content.includes(s.when));
      const answers: Json = {};
      for (const { id, key } of questions) {
        const scripted = script?.answers[key];
        const valueSchema = ((responseSchema.properties as Record<string, Json>)[id].properties as Record<string, Json>).value;
        answers[id] = scripted
          ? {
              found: true,
              value: fillNulls(valueSchema, scripted.value),
              evidence: scripted.quote ? [{ quote: scripted.quote, location }] : [],
            }
          : { found: false, value: null, evidence: [] };
      }
      conforms(responseSchema, answers, "resposta");
      calls.push({ keys: questions.map((q) => q.key), temperature: body.temperature as number | undefined });

      return send(200, {
        id: `chatcmpl-fake-${calls.length}`,
        object: "chat.completion",
        created: 0,
        model: body.model,
        choices: [
          { index: 0, finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(answers), refusal: null } },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, prompt_tokens_details: { cached_tokens: 0 } },
      });
    } catch (err) {
      // 400 não é repetido pelo SDK: o erro aparece direto na execução e o teste falha.
      return send(400, { error: { message: `fake-openai: ${(err as Error).message}`, type: "invalid_request_error" } });
    }
  }

  const server = http.createServer((req, res) => void handle(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    calls,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
