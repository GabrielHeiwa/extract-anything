#!/usr/bin/env bash
# Sobe tudo em modo desenvolvimento: serviço de ingestão (Python) + Next.js + worker.
# Em um worktree, as portas e o DATA_DIR vêm de .worktree.env (criado por scripts/setup-worktree.sh).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
export PATH="$HOME/.local/bin:$PATH"

if [ -f "$ROOT/.worktree.env" ]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT/.worktree.env"
  set +a
fi
WEB_PORT="${WEB_PORT:-3000}"
INGEST_PORT="${INGEST_PORT:-8001}"
# Variáveis do ambiente têm prioridade sobre o web/.env (Next.js e worker).
export PORT="$WEB_PORT"
export INGEST_URL="http://127.0.0.1:$INGEST_PORT"

if [ ! -d "$ROOT/web/node_modules" ] || [ ! -d "$ROOT/ingest/.venv" ]; then
  echo "Dependências não instaladas. Rode antes: scripts/setup-worktree.sh" >&2
  exit 1
fi

(cd "$ROOT/ingest" && exec uv run uvicorn app.main:app --host 127.0.0.1 --port "$INGEST_PORT") &
INGEST_PID=$!
trap 'kill $INGEST_PID 2>/dev/null || true' EXIT

echo "web: http://localhost:$WEB_PORT · ingestão: $INGEST_URL"
cd "$ROOT/web" && npm run dev
