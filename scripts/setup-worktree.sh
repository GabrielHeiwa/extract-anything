#!/usr/bin/env bash
# Prepara um git worktree do extract-anything para rodar e testar:
#   - copia web/.env do worktree principal (ele não está no git)
#   - instala as dependências do web (npm ci) e do ingest (uv sync, reaproveitando o cache)
#   - ativa o hook pre-push (quality gates)
#   - reserva portas livres para este worktree e grava em .worktree.env (lido pelo dev.sh)
#
# Uso: scripts/setup-worktree.sh [--shared-data] [--skip-install]
#   --shared-data   usa o banco/uploads do worktree principal em vez de um banco separado
#   --skip-install  só copia o .env e reserva portas
#
# Pode ser rodado de novo sem problemas (idempotente).
set -euo pipefail

SHARED_DATA=0
SKIP_INSTALL=0
for arg in "$@"; do
  case "$arg" in
    --shared-data) SHARED_DATA=1 ;;
    --skip-install) SKIP_INSTALL=1 ;;
    -h | --help)
      sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Opção desconhecida: $arg" >&2
      exit 1
      ;;
  esac
done

export PATH="$HOME/.local/bin:$PATH"
ROOT="$(git rev-parse --show-toplevel)"
# O primeiro worktree listado é sempre o principal.
MAIN="$(git worktree list --porcelain | awk '/^worktree /{print substr($0, 10); exit}')"
cd "$ROOT"

say() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!!\033[0m %s\n' "$*"; }

# ---------- 1. web/.env ----------
if [ "$ROOT" = "$MAIN" ]; then
  say "Este é o worktree principal; nada a copiar."
elif [ -f web/.env ]; then
  say "web/.env já existe; mantendo."
elif [ -f "$MAIN/web/.env" ]; then
  cp "$MAIN/web/.env" web/.env
  say "web/.env copiado de $MAIN"
else
  cp web/.env.example web/.env
  warn "O worktree principal não tem web/.env; criei a partir do exemplo. Preencha OPENAI_API_KEY."
fi

# ---------- 2. hooks ----------
# pre-push roda os quality gates (scripts/ci-local.sh). A config vale para todos os worktrees.
git config core.hooksPath .githooks
say "Hooks do git ativados (.githooks/pre-push roda os quality gates)."

# ---------- 3. portas ----------
port_in_use() {
  (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null && return 0 || return 1
}

# Portas já reservadas por outros worktrees (o principal usa 3000/8001 por padrão).
reserved=" 3000 8001 "
while IFS= read -r wt; do
  [ "$wt" = "$ROOT" ] && continue
  if [ -f "$wt/.worktree.env" ]; then
    for key in WEB_PORT INGEST_PORT; do
      p="$(sed -n "s/^$key=//p" "$wt/.worktree.env")"
      [ -n "$p" ] && reserved="$reserved$p "
    done
  fi
done < <(git worktree list --porcelain | awk '/^worktree /{print substr($0, 10)}')

pick_port() { # $1 = porta inicial
  local p="$1"
  while [[ "$reserved" == *" $p "* ]] || port_in_use "$p"; do p=$((p + 1)); done
  reserved="$reserved$p "
  echo "$p"
}

if [ "$ROOT" = "$MAIN" ]; then
  WEB_PORT=3000
  INGEST_PORT=8001
elif [ -f .worktree.env ]; then
  WEB_PORT="$(sed -n 's/^WEB_PORT=//p' .worktree.env)"
  INGEST_PORT="$(sed -n 's/^INGEST_PORT=//p' .worktree.env)"
  say "Portas já reservadas para este worktree."
else
  WEB_PORT="$(pick_port 3001)"
  INGEST_PORT="$(pick_port 8002)"
fi

DATA_LINE="# DATA_DIR=  (padrão: data/ deste worktree, banco separado)"
if [ "$SHARED_DATA" = 1 ] && [ "$ROOT" != "$MAIN" ]; then
  DATA_LINE="DATA_DIR=$MAIN/data"
  warn "Banco compartilhado com o principal: não rode os dois workers ao mesmo tempo (dividiriam a mesma fila)."
fi

cat >.worktree.env <<EOF
# Gerado por scripts/setup-worktree.sh — configuração local deste worktree (fora do git).
WEB_PORT=$WEB_PORT
INGEST_PORT=$INGEST_PORT
$DATA_LINE
EOF
say "Portas: web $WEB_PORT, ingestão $INGEST_PORT (gravadas em .worktree.env)"

# ---------- 4. dependências ----------
if [ "$SKIP_INSTALL" = 0 ]; then
  command -v npm >/dev/null || { echo "npm não encontrado (esperado em ~/.local/bin)" >&2; exit 1; }
  command -v uv >/dev/null || { echo "uv não encontrado (esperado em ~/.local/bin)" >&2; exit 1; }
  say "Instalando dependências do web (npm ci)…"
  (cd web && npm ci --no-audit --no-fund --loglevel=error)
  say "Instalando dependências do ingest (uv sync, usa o cache)…"
  (cd ingest && uv sync --quiet)
  say "Instalando o Chromium do Playwright (teste ponta a ponta)…"
  (cd web && npx playwright install chromium >/dev/null)
fi

say "Pronto. Para subir tudo: ./dev.sh  →  http://localhost:$WEB_PORT"
