#!/usr/bin/env bash
# Roda localmente os mesmos gates do CI (.github/workflows/ci.yml), na mesma ordem.
# Uso: scripts/ci-local.sh [--skip-e2e]
set -euo pipefail
export PATH="$HOME/.local/bin:$PATH"
ROOT="$(git rev-parse --show-toplevel)"
SKIP_E2E=0
[ "${1:-}" = "--skip-e2e" ] && SKIP_E2E=1

export WHISPER_MODEL=tiny WHISPER_DEVICE=cpu WHISPER_COMPUTE=int8
step() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }

cd "$ROOT/web"
step "web: lint";      npm run lint
step "web: tipos";     npm run typecheck
step "web: testes";    npm test
step "web: build";     npm run build

cd "$ROOT/ingest"
step "ingest: ruff";   uv run ruff check . && uv run ruff format --check .
step "ingest: tipos";  uv run pyright
step "ingest: testes"; uv run pytest -q

if [ "$SKIP_E2E" = 0 ]; then
  cd "$ROOT/web"
  step "e2e (precisa do Chromium: npx playwright install --with-deps chromium)"
  npm run test:e2e
fi
printf '\n\033[1;32mTodos os gates passaram.\033[0m\n'
