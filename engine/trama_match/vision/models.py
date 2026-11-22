"""AI models installed in $TRAMA_MATCH_HOME/models by scripts/install-ai.sh (and scripts/roboflow/install_model.py)."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from .detect import Detector, RfDetrDetector
from .pipeline import Models
from .pitch import PitchModel

RFDETR_KEY = "detector_rfdetr"   # entry of models.json written by scripts/roboflow/install_model.py


def models_dir(home: Path) -> Path:
    return home / "models"


def _info(home: Path) -> dict[str, Any]:
    return json.loads((models_dir(home) / "models.json").read_text(encoding="utf-8"))


def describe(home: Path) -> dict[str, Any]:
    """What is installed, for the interface."""
    folder = models_dir(home)
    try:
        info = _info(home)
    except (OSError, json.JSONDecodeError):
        return {"installed": False, "folder": str(folder)}
    ok = all((folder / info[k]["file"]).is_file() for k in ("detector", "pitch") if k in info)
    out = {"installed": ok and "detector" in info and "pitch" in info, "folder": str(folder),
           "sources": {k: v.get("source", "") for k, v in info.items() if isinstance(v, dict) and "file" in v}}
    if isinstance(info.get(RFDETR_KEY), dict):
        out["rfdetr"] = (folder / info[RFDETR_KEY]["file"]).is_file()
    return out


def detector_from(folder: Path, entry: dict[str, Any]):
    """The detector described by one entry of models.json (`backend`: "yolo", the default, or "rfdetr")."""
    names = {int(k): v for k, v in entry["names"].items()}
    if entry.get("backend") == "rfdetr":
        return RfDetrDetector(folder / entry["file"], names, int(entry.get("imgsz", 560)),
                              conf=float(entry.get("conf", 0.3)), ball_conf=float(entry.get("ball_conf", 0.15)),
                              resize=entry.get("resize", "stretch"))
    return Detector(folder / entry["file"], names, entry.get("imgsz", 640))


def load(home: Path, detector: str = "yolo") -> Models:
    """`detector`: the option of the same name (vision/options.py). RF-DETR asked for but not installed is an error,
    never a silent fallback: the analysis would say it used a model it did not use."""
    folder = models_dir(home)
    info = _info(home)
    pitch = info["pitch"]
    if detector == "rfdetr":
        entry = info.get(RFDETR_KEY)
        if not isinstance(entry, dict) or not (folder / entry.get("file", "")).is_file():
            raise FileNotFoundError("Rilevatore RF-DETR non installato: usa scripts/roboflow/install_model.py "
                                    "oppure togli \"detector\": \"rfdetr\" da visione.json")
    else:
        entry = info["detector"]
    return Models(
        detector=detector_from(folder, entry),
        pitch=PitchModel(folder / pitch["file"], pitch.get("imgsz", 640)),
    )
