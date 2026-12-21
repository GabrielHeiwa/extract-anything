import type { Metadata } from "next";
import Link from "next/link";
import { HealthIndicator } from "@/components/health";
import "./globals.css";

export const metadata: Metadata = {
  title: "extract-anything",
  description: "Extração de dados de qualquer conteúdo guiada por questionários",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR">
      <body className="min-h-screen">
        <header className="border-b" style={{ borderColor: "var(--border)", background: "var(--panel)" }}>
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 py-3">
            <Link href="/" className="text-lg font-bold tracking-tight">
              extract<span style={{ color: "var(--accent)" }}>·</span>anything
            </Link>
            <HealthIndicator />
          </div>
        </header>
        <main className="mx-auto max-w-7xl px-4 py-6">{children}</main>
      </body>
    </html>
  );
}
