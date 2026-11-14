#!/usr/bin/env bash
# Roda todos os quality gates do projeto. É exatamente o que o CI executa (.github/workflows/ci.yml)
# e o que o hook pre-push executa antes de cada push.
#
# Uso: scripts/ci-local.sh [--install] [--skip-e2e]
#   --install   instala as dependências antes (npm ci + uv sync --locked); usado no checkout limpo do CI
#   --skip-e2e  pula o teste ponta a ponta
set -euo pipefail
export PATH="$HOME/.local/bin:$PATH"
ROOT="$(git rev-parse --show-toplevel)"
INSTALL=0
SKIP_E2E=0
for arg in "$@"; do
  case "$arg" in
    --install) INSTALL=1 ;;
    --skip-e2e) SKIP_E2E=1 ;;
    *) echo "Opção desconhecida: $arg" >&2; exit 2 ;;
  esac
done

# Ingestão em CPU com o menor modelo do Whisper: mesmo resultado com ou sem GPU.
export WHISPER_MODEL=tiny WHISPER_DEVICE=cpu WHISPER_COMPUTE=int8
step() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
fail() { printf '\n\033[1;31m!! %s\033[0m\n' "$*" >&2; exit 1; }
started=$SECONDS

expected_node="$(cat "$ROOT/web/.node-version")"
actual_node="$(node -p 'process.versions.node.split(".")[0]')"
[ "$actual_node" = "$expected_node" ] || fail "Node $actual_node encontrado; o projeto usa Node $expected_node (web/.node-version)."

if [ "$INSTALL" = 1 ]; then
  step "dependências"
  (cd "$ROOT/web" && npm ci --no-audit --no-fund --loglevel=error)
  (cd "$ROOT/ingest" && uv sync --locked --quiet)
fi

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
  step "e2e (Next.js + worker + ingestão + Chromium)"
  npx playwright install chromium >/dev/null
  npm run test:e2e
fi
printf '\n\033[1;32mTodos os gates passaram em %ss.\033[0m\n' "$((SECONDS - started))"
