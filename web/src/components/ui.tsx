"use client";
import type { ReactNode } from "react";

const TONES = {
  gray: "bg-zinc-500/15 text-zinc-600 dark:text-zinc-300",
  green: "bg-emerald-500/15 text-emerald-800 dark:text-emerald-300",
  yellow: "bg-amber-500/15 text-amber-800 dark:text-amber-300",
  red: "bg-red-500/15 text-red-700 dark:text-red-300",
  blue: "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300",
} as const;

export type Tone = keyof typeof TONES;

export function Badge({ tone = "gray", children, title }: { tone?: Tone; children: ReactNode; title?: string }) {
  return (
    <span title={title} className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${TONES[tone]}`}>
      {children}
    </span>
  );
}

const STATUS: Record<string, [Tone, string]> = {
  queued: ["gray", "na fila"],
  normalizing: ["blue", "convertendo"],
  ready: ["green", "pronto"],
  running: ["blue", "extraindo"],
  done: ["green", "concluído"],
  error: ["red", "erro"],
  answered: ["green", "respondida"],
  not_found: ["yellow", "não encontrada"],
  skipped: ["gray", "não se aplica"],
};

/** Rótulo em português de um status interno (ex.: "ready" → "pronto"). */
export function statusLabel(status: string): string {
  return STATUS[status]?.[1] ?? status;
}

export function StatusBadge({ status, title }: { status: string | null | undefined; title?: string }) {
  if (!status) return <span className="muted text-xs">—</span>;
  const [tone, label] = STATUS[status] ?? ["gray", status];
  return (
    <Badge tone={tone} title={title}>
      {label}
    </Badge>
  );
}

const CONF: Record<string, [Tone, string]> = {
  high: ["green", "confiança alta"],
  medium: ["yellow", "confiança média"],
  low: ["red", "confiança baixa"],
};

export function ConfidenceBadge({ confidence, reasons, reviewed }: { confidence: string | null; reasons?: string[]; reviewed?: boolean }) {
  if (reviewed) return <Badge tone="blue">revisada</Badge>;
  if (!confidence) return null;
  const [tone, label] = CONF[confidence] ?? ["gray", confidence];
  return (
    <Badge tone={tone} title={reasons?.join("\n")}>
      {label}
    </Badge>
  );
}

export function Card({ title, actions, children, className = "" }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`panel p-4 ${className}`}>
      {(title || actions) && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          {title && <h2 className="font-semibold">{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export function ErrorBox({ message, problems }: { message: string | null; problems?: string[] }) {
  if (!message) return null;
  return (
    <div role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-700 dark:text-red-300">
      <div className="font-medium">{message}</div>
      {problems?.length ? (
        <ul className="mt-1 list-disc pl-5">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function formatValue(v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (typeof v === "boolean") return v ? "Sim" : "Não";
  if (typeof v === "number") return v.toLocaleString("pt-BR");
  if (Array.isArray(v) && v.every((x) => typeof x !== "object")) return v.join(", ");
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

export function formatDate(iso: string | null | undefined) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
}

export function formatBytes(n: number | null | undefined) {
  if (!n) return "";
  const units = ["B", "KB", "MB", "GB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i ? 1 : 0)} ${units[i]}`;
}
