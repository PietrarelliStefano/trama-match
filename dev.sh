#!/usr/bin/env bash
# Sviluppo: motore con ricarica automatica + interfaccia Vite su http://127.0.0.1:5173
set -euo pipefail
cd "$(dirname "$0")"
TRAMA_MATCH_STATIC_DIR="" engine/.venv/bin/python -m uvicorn trama_match.api.app:create_app --factory \
  --host 127.0.0.1 --port "${TRAMA_MATCH_PORT:-${MATCHMIND_PORT:-8765}}" --reload --app-dir engine &
ENGINE=$!
trap 'kill $ENGINE 2>/dev/null' EXIT
cd app && npm run dev
