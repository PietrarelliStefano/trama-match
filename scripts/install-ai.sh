#!/usr/bin/env bash
# Scarica i modelli AI da Hugging Face e li converte in ONNX (una volta sola).
# Serve PyTorch solo per la conversione: viene installato in un ambiente
# temporaneo e poi rimosso. I modelli finiscono nella cartella dati (Dati accanto al programma, o ~/TramaMatch), in models.
set -euo pipefail
cd "$(dirname "$0")/.."

SIBLING="$(cd .. && pwd)/Dati"
DEFAULT_HOME="$HOME/TramaMatch"
[ -d "$HOME/MatchMind" ] && [ ! -d "$HOME/TramaMatch" ] && DEFAULT_HOME="$HOME/MatchMind"
HOME_DIR="${TRAMA_MATCH_HOME:-${MATCHMIND_HOME:-}}"
[ -z "$HOME_DIR" ] && [ -d "$SIBLING" ] && HOME_DIR="$SIBLING"
HOME_DIR="${HOME_DIR:-$DEFAULT_HOME}"
DEST="$HOME_DIR/models"
mkdir -p "$DEST"
PY="$(command -v python3.12 || command -v python3.11 || command -v python3.13 || command -v python3)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "Preparo l'ambiente di conversione (qualche minuto la prima volta)…"
"$PY" -m venv "$TMP/venv"
"$TMP/venv/bin/pip" install -q --upgrade pip
"$TMP/venv/bin/pip" install -q ultralytics onnx onnxslim

download() { curl -fL --retry 3 -o "$2" "$1"; }
# Solo quelli che mancano: chi ha già i modelli scarica soltanto i nuovi.
echo "Scarico i modelli…"
[ -f "$DEST/detector.onnx" ] || download "https://huggingface.co/mobadam/football-player-detection/resolve/main/player_detector.pt" "$TMP/detector.pt"
[ -f "$DEST/pitch.onnx" ] || download "https://huggingface.co/Adit-jain/Soccana_Keypoint/resolve/main/Model/weights/best.pt" "$TMP/pitch.pt"
[ -f "$DEST/segment.onnx" ] || download "https://github.com/ultralytics/assets/releases/download/v8.3.0/yolo11s-seg.pt" "$TMP/segment.pt"

echo "Converto in ONNX…"
"$TMP/venv/bin/python" - "$TMP" "$DEST" <<'PY'
import json, shutil, sys
from pathlib import Path
from ultralytics import YOLO
tmp, dest = Path(sys.argv[1]), Path(sys.argv[2])
index = dest / "models.json"
info = json.loads(index.read_text()) if index.is_file() else {}
sources = {
    "detector": ("huggingface.co/mobadam/football-player-detection (Apache-2.0)", 640),
    "pitch": ("huggingface.co/Adit-jain/Soccana_Keypoint", 640),
    # Run on crops around each person: a small input is enough.
    "segment": ("github.com/ultralytics/assets yolo11s-seg (AGPL-3.0)", 320),
}
for name, (source, size) in sources.items():
    weights = tmp / f"{name}.pt"
    if not weights.is_file():
        continue
    model = YOLO(str(weights))
    onnx = Path(model.export(format="onnx", imgsz=size, simplify=True, verbose=False))
    shutil.move(str(onnx), dest / f"{name}.onnx")
    info[name] = {"file": f"{name}.onnx", "imgsz": size, "names": {int(k): v for k, v in model.names.items()}, "source": source}
index.write_text(json.dumps(info, indent=2))
print("Modelli pronti in", dest)
PY
