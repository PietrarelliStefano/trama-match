#!/usr/bin/env bash
# Scarica i modelli AI da Hugging Face e li converte in ONNX (una volta sola).
# Serve PyTorch solo per la conversione: viene installato in un ambiente
# temporaneo e poi rimosso. I modelli finiscono nella cartella dati (Dati accanto al programma, o ~/MatchMind), in models.
set -euo pipefail
cd "$(dirname "$0")/.."

SIBLING="$(cd .. && pwd)/Dati"
[ -d "$SIBLING" ] && MATCHMIND_HOME="${MATCHMIND_HOME:-$SIBLING}"
HOME_DIR="${MATCHMIND_HOME:-$HOME/MatchMind}"
DEST="$HOME_DIR/models"
mkdir -p "$DEST"
PY="$(command -v python3.12 || command -v python3.11 || command -v python3.13 || command -v python3)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

echo "Preparo l'ambiente di conversione (qualche minuto la prima volta)…"
"$PY" -m venv "$TMP/venv"
"$TMP/venv/bin/pip" install -q --upgrade pip
"$TMP/venv/bin/pip" install -q ultralytics onnx onnxslim

download() { curl -fL --retry 3 -o "$2" "https://huggingface.co/$1"; }
echo "Scarico i modelli…"
download "mobadam/football-player-detection/resolve/main/player_detector.pt" "$TMP/detector.pt"
download "Adit-jain/Soccana_Keypoint/resolve/main/Model/weights/best.pt" "$TMP/pitch.pt"

echo "Converto in ONNX…"
"$TMP/venv/bin/python" - "$TMP" "$DEST" <<'PY'
import json, shutil, sys
from pathlib import Path
from ultralytics import YOLO
tmp, dest = Path(sys.argv[1]), Path(sys.argv[2])
info = {}
for name in ("detector", "pitch"):
    model = YOLO(str(tmp / f"{name}.pt"))
    onnx = Path(model.export(format="onnx", imgsz=640, simplify=True, verbose=False))
    shutil.move(str(onnx), dest / f"{name}.onnx")
    info[name] = {"file": f"{name}.onnx", "imgsz": 640, "names": {int(k): v for k, v in model.names.items()}}
info["detector"]["source"] = "huggingface.co/mobadam/football-player-detection (Apache-2.0)"
info["pitch"]["source"] = "huggingface.co/Adit-jain/Soccana_Keypoint"
(dest / "models.json").write_text(json.dumps(info, indent=2))
print("Modelli pronti in", dest)
PY
