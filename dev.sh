#!/usr/bin/env bash
# Sobe tudo em modo desenvolvimento: serviço de ingestão (Python) + Next.js + worker.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"

(cd "$ROOT/ingest" && uv run uvicorn app.main:app --host 127.0.0.1 --port 8001) &
INGEST_PID=$!
trap 'kill $INGEST_PID 2>/dev/null || true' EXIT

cd "$ROOT/web" && npm run dev
