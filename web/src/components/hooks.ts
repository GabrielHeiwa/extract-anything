"use client";
import { useCallback, useEffect, useRef, useState } from "react";

/** GET de JSON com polling opcional. */
export function useJson<T>(url: string | null, intervalMs?: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const urlRef = useRef(url);
  urlRef.current = url;

  const reload = useCallback(async () => {
    const current = urlRef.current;
    if (!current) return;
    try {
      const res = await fetch(current, { cache: "no-store" });
      const body = await res.json();
      if (urlRef.current !== current) return;
      if (!res.ok) throw new Error(body.error ?? res.statusText);
      setData(body);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setLoading(true);
    void reload();
    if (!intervalMs) return;
    const t = setInterval(() => void reload(), intervalMs);
    return () => clearInterval(t);
  }, [url, intervalMs, reload]);

  return { data, error, loading, reload, setData };
}

// Respostas da API sem tipo declarado continuam livres, como antes.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function api<T = any>(url: string, method: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body instanceof FormData ? undefined : { "content-type": "application/json" },
    body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error ?? res.statusText) as Error & { problems?: string[] };
    err.problems = data.problems;
    throw err;
  }
  return data as T;
}
