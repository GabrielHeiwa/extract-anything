/** Dia e hora no fuso escolhido no web/.env, para os coletores de conversa (WhatsApp, canais). */
export const FUSO_PADRAO = "America/Sao_Paulo";

export function relogioDoFuso(env: Record<string, string | undefined>, nome: string) {
  const fuso = env[nome]?.trim() || FUSO_PADRAO;
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone: fuso, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    });
  } catch {
    throw new Error(`${nome} inválido no web/.env: use um fuso como ${FUSO_PADRAO}.`);
  }
  /** "AAAA-MM-DD" e "HH:MM" de um instante (ms). */
  const quando = (ms: number) => {
    const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    return { dia: `${p.year}-${p.month}-${p.day}`, hora: `${p.hour}:${p.minute}` };
  };
  return { fuso, quando };
}

/** "AAAA-MM-DD" → "DD/MM/AAAA". */
export const dataBR = (dia: string) => dia.split("-").reverse().join("/");
