"use client";
import Link from "next/link";
import { useParams, usePathname, useRouter } from "next/navigation";
import { api, useJson } from "@/components/hooks";

interface Project {
  id: string;
  name: string;
  description: string;
  active_version: number | null;
}

export default function ProjectLayout({ children }: { children: React.ReactNode }) {
  const { id } = useParams<{ id: string }>();
  const pathname = usePathname();
  const router = useRouter();
  const { data: project, error } = useJson<Project>(`/api/projects/${id}`, 10000);

  const tabs = [
    { href: `/projects/${id}`, label: "Conteúdos" },
    { href: `/projects/${id}/questionnaire`, label: "Questionário" },
    { href: `/projects/${id}/dashboard`, label: "Dashboard" },
    { href: `/projects/${id}/connections`, label: "Fontes conectadas" },
    { href: `/projects/${id}/destinations`, label: "Destinos" },
  ];
  const isActive = (href: string) =>
    href === `/projects/${id}` ? pathname === href || pathname.startsWith(`${href}/sources`) : pathname.startsWith(href);

  async function remove() {
    if (!confirm(`Excluir o projeto "${project?.name}" com todos os conteúdos e respostas? Isso não pode ser desfeito.`)) return;
    await api(`/api/projects/${id}`, "DELETE");
    router.push("/");
  }

  if (error) return <p className="text-fault">{error}</p>;

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href="/" className="muted text-xs">
            ← Projetos
          </Link>
          <h1 className="text-2xl font-bold">{project?.name ?? "…"}</h1>
          {project?.description && <p className="muted text-sm">{project.description}</p>}
        </div>
        <div className="flex items-center gap-3">
          <span className="muted text-sm">Questionário ativo: {project?.active_version ? `v${project.active_version}` : "—"}</span>
          <button className="btn btn-danger" onClick={remove}>
            Excluir projeto
          </button>
        </div>
      </div>
      {/* No celular as abas rolam dentro da faixa, sem alargar a página. */}
      <div className="mb-5 border-b" style={{ borderColor: "var(--border)" }}>
        <nav className="-mb-px flex gap-1 overflow-x-auto" aria-label="Seções do projeto">
          {tabs.map((t) => (
            <Link
              key={t.href}
              href={t.href}
              aria-current={isActive(t.href) ? "page" : undefined}
              ref={(el) => {
                // Só a faixa de abas deve rolar. O conteúdo pode estar numa pendência abaixo.
                const nav = el?.parentElement;
                if (!el || !nav || !isActive(t.href)) return;
                const aba = el.getBoundingClientRect();
                const faixa = nav.getBoundingClientRect();
                if (aba.left < faixa.left) nav.scrollLeft += aba.left - faixa.left;
                else if (aba.right > faixa.right) nav.scrollLeft += aba.right - faixa.right;
              }}
              className={`shrink-0 whitespace-nowrap border-b-2 px-4 py-2 text-sm focus-visible:[outline-offset:-2px] ${
                isActive(t.href) ? "border-[var(--accent)] font-semibold" : "muted border-transparent"
              }`}
            >
              {t.label}
            </Link>
          ))}
        </nav>
      </div>
      {children}
    </div>
  );
}
