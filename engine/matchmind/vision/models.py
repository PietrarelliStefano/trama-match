"""AI models installed in $MATCHMIND_HOME/models by scripts/install-ai.sh."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from .detect import Detector
from .pipeline import Models
from .pitch import PitchModel


def models_dir(home: Path) -> Path:
    return home / "models"


def describe(home: Path) -> dict[str, Any]:
    """What is installed, for the interface."""
    folder = models_dir(home)
    try:
        info = json.loads((folder / "models.json").read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {"installed": False, "folder": str(folder)}
    ok = all((folder / info[k]["file"]).is_file() for k in ("detector", "pitch") if k in info)
    return {"installed": ok and "detector" in info and "pitch" in info, "folder": str(folder),
            "sources": {k: v.get("source", "") for k, v in info.items()}}


def load(home: Path) -> Models:
    folder = models_dir(home)
    info = json.loads((folder / "models.json").read_text(encoding="utf-8"))
    det, pitch = info["detector"], info["pitch"]
    names = {int(k): v for k, v in det["names"].items()}
    return Models(
        detector=Detector(folder / det["file"], names, det.get("imgsz", 640)),
        pitch=PitchModel(folder / pitch["file"], pitch.get("imgsz", 640)),
    )
