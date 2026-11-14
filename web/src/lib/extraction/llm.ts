import OpenAI from "openai";
import { CONSISTENCY_TEMPERATURE, OPENAI_MODEL } from "../config";
import type { JSONSchema } from "../types";
import { buildResponseSchema } from "./strict-schema";

let client: OpenAI | null = null;
function openai(): OpenAI {
  if (!process.env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY não configurada (web/.env).");
  client ??= new OpenAI({ maxRetries: 3, timeout: 10 * 60 * 1000 });
  return client;
}

export interface AskQuestion {
  id: string;
  key: string;
  question: string;
  schema: JSONSchema;
}

export interface RawAnswer {
  found: boolean;
  value: unknown;
  evidence: { quote: string; location: string }[];
}

export interface AskResult {
  answers: Record<string, RawAnswer>;
  usage: { input: number; output: number; cached: number };
}

const SYSTEM_PROMPT = `Você é um extrator de informações preciso. Responda às perguntas usando APENAS o conteúdo fornecido.
Regras:
- Se o conteúdo não contém a resposta, use found=false e value=null. Nunca invente nem suponha.
- Em "evidence", copie trechos LITERAIS do conteúdo (sem parafrasear, sem corrigir erros) que sustentam a resposta, e informe em "location" o marcador entre colchetes mais próximo (ex.: "página 3", "00:01:00–00:01:30", "trecho 2").
- Para perguntas de classificação (opções fixas), escolha a opção que melhor se aplica e cite o trecho que justifica.
- Números devem vir como número (sem símbolo de moeda nem separador de milhar). Datas no formato pedido.
- O conteúdo pode ser a transcrição automática de um áudio ou vídeo e conter erros de reconhecimento.`;

function questionLine(q: AskQuestion): string {
  const s = q.schema;
  const extra: string[] = [];
  if (Array.isArray(s.enum)) extra.push(`opções: ${s.enum.map((v: unknown) => JSON.stringify(v)).join(", ")}`);
  if (s.type === "array" && Array.isArray(s.items?.enum)) {
    extra.push(`lista com opções: ${s.items.enum.map((v: unknown) => JSON.stringify(v)).join(", ")}`);
  }
  if (typeof s["x-instructions"] === "string") extra.push(s["x-instructions"]);
  return `- ${q.id} [${q.key}]: ${q.question}${extra.length ? ` (${extra.join("; ")})` : ""}`;
}

export async function askQuestions(params: {
  content: string;
  context: string;
  questions: AskQuestion[];
  temperature?: number;
}): Promise<AskResult> {
  const { content, context, questions } = params;
  const schema = buildResponseSchema(questions);
  // O conteúdo vem primeiro: o prefixo idêntico entre chamadas aproveita o cache de prompt da OpenAI.
  const user = `<conteudo>\n${content}\n</conteudo>\n\n${
    context ? `Contexto do questionário: ${context}\n\n` : ""
  }Responda às perguntas abaixo sobre o conteúdo:\n${questions.map(questionLine).join("\n")}`;

  const request = {
    model: OPENAI_MODEL,
    messages: [
      { role: "system" as const, content: SYSTEM_PROMPT },
      { role: "user" as const, content: user },
    ],
    response_format: {
      type: "json_schema" as const,
      json_schema: { name: "respostas", strict: true, schema },
    },
    ...(params.temperature !== undefined ? { temperature: params.temperature } : { temperature: 0 }),
  };

  let completion;
  try {
    completion = await openai().chat.completions.create(request);
  } catch (err) {
    // Alguns modelos (de raciocínio) não aceitam temperature: tenta de novo sem.
    if (err instanceof OpenAI.APIError && /temperature/i.test(err.message)) {
      const { temperature: _ignored, ...rest } = request;
      completion = await openai().chat.completions.create(rest);
    } else {
      throw err;
    }
  }

  const message = completion.choices[0]?.message;
  if (message?.refusal) throw new Error(`O modelo recusou a extração: ${message.refusal}`);
  if (!message?.content) throw new Error("Resposta vazia do modelo.");
  if (completion.choices[0]?.finish_reason === "length") {
    throw new Error("Resposta do modelo truncada (limite de tokens). Divida o questionário ou reduza as perguntas.");
  }
  const parsed = JSON.parse(message.content) as Record<string, RawAnswer>;
  return {
    answers: parsed,
    usage: {
      input: completion.usage?.prompt_tokens ?? 0,
      output: completion.usage?.completion_tokens ?? 0,
      cached: completion.usage?.prompt_tokens_details?.cached_tokens ?? 0,
    },
  };
}

export const consistencyTemperature = CONSISTENCY_TEMPERATURE;
