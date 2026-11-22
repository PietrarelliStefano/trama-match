#!/usr/bin/env bash
# Avvia Trama Match: prepara il motore e l'interfaccia (solo la prima volta) e apre il browser.
# Con --prepare prepara soltanto ed esce (lo usa l'app per Mac, Trama Match.app).
set -euo pipefail
cd "$(dirname "$0")"
# I dati stanno in una cartella Dati accanto al programma, se c'è (altrimenti ~/TramaMatch, o ~/MatchMind finché esiste).
# MATCHMIND_* sono i nomi di prima: ancora letti (docs/RINOMINA.md).
[ -n "${MATCHMIND_HOME:-}" ] && export TRAMA_MATCH_HOME="${TRAMA_MATCH_HOME:-$MATCHMIND_HOME}"
[ -d ../Dati ] && export TRAMA_MATCH_HOME="${TRAMA_MATCH_HOME:-$(cd ../Dati && pwd)}"
DEFAULT_HOME="$HOME/TramaMatch"
[ -d "$HOME/MatchMind" ] && [ ! -d "$HOME/TramaMatch" ] && DEFAULT_HOME="$HOME/MatchMind"
PREPARE_ONLY=0
[ "${1:-}" = "--prepare" ] && PREPARE_ONLY=1

command -v ffmpeg >/dev/null || { echo "Serve ffmpeg: installalo con 'brew install ffmpeg'."; exit 1; }
# Il python3 di sistema sul Mac può essere vecchio (3.9): cerca una versione adatta.
PY=""
for candidate in python3.13 python3.12 python3.11 python3; do
  if command -v "$candidate" >/dev/null && "$candidate" -c 'import sys; sys.exit(sys.version_info < (3, 11))'; then
    PY="$candidate"; break
  fi
done
[ -n "$PY" ] || { echo "Serve Python 3.11 o successivo ('brew install python@3.12')."; exit 1; }

if [ ! -x engine/.venv/bin/python ]; then
  echo "Preparo il motore…"
  "$PY" -m venv engine/.venv
fi
if [ ! -f engine/.venv/.installed ] || [ engine/pyproject.toml -nt engine/.venv/.installed ]; then
  echo "Aggiorno le librerie del motore…"
  # Sul Mac anche la finestra nativa dell'app (pywebview).
  EXTRA=""
  [ "$(uname)" = "Darwin" ] && EXTRA="[desktop]"
  # Il motore si chiamava matchmind-engine (docs/RINOMINA.md): via, se c'è ancora, prima di installare quello nuovo.
  # «python -m pip» e non «bin/pip»: dopo lo spostamento della cartella gli script del venv puntano al percorso vecchio.
  engine/.venv/bin/python -m pip uninstall -q -y matchmind-engine >/dev/null 2>&1 || true
  engine/.venv/bin/python -m pip install -q -e "engine${EXTRA}" && touch engine/.venv/.installed
fi
if [ ! -f "${TRAMA_MATCH_HOME:-$DEFAULT_HOME}/models/models.json" ]; then
  echo "Nota: i modelli AI non sono installati. Per la pre-analisi esegui una volta ./scripts/install-ai.sh"
fi

if [ ! -f app/dist/index.html ] || [ -n "$(find app/src app/index.html -newer app/dist/index.html -print -quit)" ]; then
  command -v npm >/dev/null || { echo "Serve Node.js 20 o successivo ('brew install node')."; exit 1; }
  echo "Preparo l'interfaccia…"
  (cd app && npm install --silent && npm run build --silent)
fi

[ "$PREPARE_ONLY" = 1 ] && exit 0

PORT="${TRAMA_MATCH_PORT:-${MATCHMIND_PORT:-8765}}"
URL="http://127.0.0.1:${PORT}"
# Apre il browser solo quando il motore risponde (il primo avvio sul Mac può richiedere qualche secondo).
(
  for _ in $(seq 1 120); do
    if curl -fs "$URL/api/health" >/dev/null 2>&1; then
      command -v open >/dev/null && open "$URL"
      exit 0
    fi
    sleep 0.5
  done
  echo "Trama Match non risponde dopo 60 secondi: controlla i messaggi qui sopra."
) &
echo "Trama Match è su $URL (Ctrl+C per chiudere)"
exec engine/.venv/bin/python -m trama_match.main
