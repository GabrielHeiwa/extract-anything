# extract-anything

Extração de dados de PDF/Office/imagens, áudio, vídeo e sites guiada por questionários em JSON Schema
(perguntas condicionais via `if/then/else`), com versionamento, reprocessamento incremental, evidência +
confiança por resposta, revisão humana e dashboard. Visão geral e decisões de produto: `README.md`.

## Primeiro passo em qualquer sessão nova (worktree)

Worktrees não trazem o que está fora do git (`web/.env`, `node_modules`, `.venv`). Antes de rodar ou testar:

```bash
scripts/setup-worktree.sh
```

Ele copia o `web/.env` do worktree principal, instala as dependências (npm ci + uv sync com cache) e reserva
portas livres em `.worktree.env` (o principal usa 3000/8001). Cada worktree tem banco próprio em `data/`;
use `--shared-data` só se precisar dos dados do principal (e nunca rode dois workers na mesma base).

## Comandos

- Subir tudo: `./dev.sh` (ingestão + Next.js + worker, nas portas do `.worktree.env`)
- Testes: `cd web && npm test` · Typecheck: `cd web && npm run typecheck` · Build: `cd web && npm run build`
- Lint: `cd web && npm run lint` · Ingest: `cd ingest && uv run ruff check . && uv run pyright && uv run pytest`
- Ponta a ponta (após o build; sobe ingest + Next + worker com LLM simulado): `cd web && npm run test:e2e`
- Todos os gates de uma vez: `scripts/ci-local.sh`. O hook `pre-push` (ativado pelo setup-worktree) roda
  esse script antes de cada push e exige árvore limpa. O CI (`.github/workflows/ci.yml`, check "CI ok")
  roda o mesmo script num runner self-hosted nesta máquina (`scripts/setup-runner.sh`), sem custo.
- Ferramentas ficam em `~/.local/bin` (node, npm, uv, gh); exporte `PATH="$HOME/.local/bin:$PATH"` se faltar.

## Estrutura

- `ingest/` — FastAPI (Python 3.12, uv). Converte tudo em `{kind, segments: [{loc, text}], meta}`.
  Docling (documentos), faster-whisper large-v3-turbo em GPU (áudio/vídeo), trafilatura (sites).
- `web/src/lib/questionnaire.ts` — leitura do JSON Schema: perguntas, condições, dependências, hashes.
- `web/src/lib/extraction/` — motor (camadas, reaproveitamento), schema strict da OpenAI, confiança.
- `web/src/lib/repo.ts` / `db.ts` — SQLite (better-sqlite3); schema criado em `db.ts`.
- `web/src/lib/queue.ts` + `web/src/worker/` — fila de jobs no SQLite (normalize, extract).
- `web/src/app/api/` — BFF; `web/src/app/projects/` — UI.

## Regras importantes

- Versões do questionário são imutáveis. O reaproveitamento usa `definitionHash` (sem título nem condição);
  se mudar o que entra no hash, todos os conteúdos serão perguntados de novo.
- Interface e mensagens em português (pt-BR).
- Next.js 16: leia `web/AGENTS.md` antes de mexer em APIs do Next.
- npm bloqueia scripts de instalação: pacotes nativos novos precisam de `npm install-scripts approve <pkg>`
  (fica em `allowScripts` no `package.json`).
- PyAV fixado em `<14` (faster-whisper 1.2 usa `metadata_errors`, removido nas versões novas).
- Ao matar processos com `pkill -f`, use um padrão como `"[n]ext dev"` para não casar com o próprio shell.
- Trabalhe em branch e abra PR com `gh`; não faça commit direto na `main`.
