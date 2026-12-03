"""Where the measures find their footage. Defaults: Frosinone–Sassuolo in the Trama Match folder; override with
TRAMA_MATCH_HOME, MM_ANALYSIS (the analysis .json.gz) and MM_VIDEO (the video it belongs to)."""

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
HOME = Path(os.environ.get("TRAMA_MATCH_HOME", ROOT / "Dati"))
ANALYSIS = Path(os.environ.get("MM_ANALYSIS", HOME / "progetti/8450a0824977/cache/analysis/639baf6c93b3.json.gz"))
VIDEO = Path(os.environ.get("MM_VIDEO", ROOT / "Video/FROSINONE-SASSUOLO-SA-G07-20261016-TACT.mp4"))
