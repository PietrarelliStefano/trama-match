"""Settings of the pre-analysis that can be changed without touching the code.

Two places, the second wins:
- `"options": {...}` in `$TRAMA_MATCH_HOME/models/models.json` (beside the models they belong to);
- `$TRAMA_MATCH_HOME/visione.json` (on the Mac: `Dati/visione.json`), a plain JSON object.

Only the names below are read; a wrong name or value is ignored and reported in
`unknown` (the analysis never fails for a typo). What was different from the
defaults is saved in the analysis document (`options`), so a file tells how it was made.

Everything marked «da provare sul video» is OFF by default: it changes what the
pre-analysis sees and has only been tried on simulated data. Compare before and
after on a 10-minute clip with `scripts/eval/compare_options.py`.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

DEFAULTS: dict[str, Any] = {
    # --- validated on simulated data, ON ---
    # Players' positions smoothed along each track (smooth.py); the raw one is kept in the object.
    "smooth_positions": True,
    # Ball position estimated in the short gaps where it is not seen (`ball_est`, never mixed with the seen one).
    "ball_estimate": True,
    "ball_estimate_max_gap_s": 1.0,
    # Shirt colour in the tracker's association cost (track.Tracker team_weight; 0 = off).
    "track_team_weight": 0.4,
    # A track is split where its shirt colour changes for good (pipeline._assign_teams).
    "team_split_on_color": True,
    # --- validated on the video, ON ---
    # Look at the two tiles also when every ball of the full frame was discarded (a spare ball off the pitch).
    # Frosinone–Sassuolo, 10 minutes (3/12/2026, compare_options.py): ball seen 78.7% → 79.8%, time ×1.01, nothing
    # else changed; the other ball options were worse or slower (docs/STATO.md).
    "ball_tiles_after_reject": True,
    # Grass recognised also in deep shadows and lit yellow by a low sun (shots.grass_mask), only to tell a shot of the
    # pitch from «altro»; the calibration keeps the strict grass (with it too, calibrated samples halved in good light).
    # Correggese–Oltrepò (Veo, 7/12/2026, compare_options.py, 5 minutes each): at sunset analysable samples 202 → 1500,
    # with the ball seen ~103 → ~1040 and calibrated ~90 → ~420; in good light and on Frosinone–Sassuolo nothing changed.
    "grass_low_sun": True,
    # --- da provare sul video, OFF ---
    # Calibrations from the keypoints alone that disagree with their neighbours are replaced (calibtime.py).
    # On the synthetic sequence: frames over 3 m from 6.7 / 3.0 / 10.0% to 4.3 / 2.0 / 9.0% when the keypoints
    # are often wrong, nothing to gain (one frame in 300 made worse) when they are good: not clear enough to be on.
    "calib_check_neighbours": False,
    "calib_smooth": False,            # homographies averaged over ±2 samples inside a shot, following the camera
    "track_kalman": False,            # Kalman filter for the boxes instead of the running mean
    "detect_low_conf": None,          # e.g. 0.1: weak boxes (0.1-0.3) kept only to continue a track
    "team_l_weight": 1.0,             # e.g. 0.5: lightness counts half in the shirt colours
    "team_window_s": 0.0,             # e.g. 900: team colours followed every 15 minutes (light changing)
    # Tried on Frosinone–Sassuolo (3/12/2026), stay off: ball_fps=10 ball 78.7% → 79.6% for ×1.32 the time;
    # detect_tiles ball → 74.9% (1080p: 73.8%), with 1.3–1.6 more people a sample, likely not real players.
    "ball_fps": 0.0,                  # e.g. 10: the ball is also looked for between two samples, when fast or lost
    "detect_tiles": False,            # players and ball from two tiles of the frame (twice the detail, twice the time)
    "detect_height": 720,             # 1080: the tiles are cut from the 1080p picture (with detect_tiles)
    # Which detector: "yolo" (scripts/install-ai.sh) or "rfdetr" (trained with Roboflow / rfdetr, installed with
    # scripts/roboflow/install_model.py as `detector_rfdetr` in models.json; docs/ROBOFLOW.md). Compare first with
    # scripts/eval/compare_detectors.py.
    "detector": "yolo",
}

DETECTORS = ("yolo", "rfdetr")


def _valid(name: str, value: Any) -> bool:
    default = DEFAULTS[name]
    if isinstance(default, bool):
        return isinstance(value, bool)
    if name == "detect_low_conf":
        return value is None or (isinstance(value, (int, float)) and not isinstance(value, bool) and 0.01 <= value <= 0.3)
    if name == "detect_height":
        return value in (720, 1080)
    if name == "detector":
        return value in DETECTORS
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    return value >= 0


def resolve(*layers: dict[str, Any] | None) -> tuple[dict[str, Any], list[str]]:
    """Defaults overlaid by each layer in turn; the names or values not understood."""
    out = dict(DEFAULTS)
    unknown: list[str] = []
    for layer in layers:
        if not isinstance(layer, dict):
            continue
        for name, value in layer.items():
            if name in DEFAULTS and _valid(name, value):
                out[name] = value
            elif name not in unknown:
                unknown.append(str(name))
    return out, unknown


def _read(path: Path) -> dict[str, Any] | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def load(home: Path | None) -> dict[str, Any]:
    """The options for this installation (defaults when there is no file)."""
    if home is None:
        return dict(DEFAULTS)
    models = _read(home / "models" / "models.json") or {}
    out, _ = resolve(models.get("options"), _read(home / "visione.json"))
    return out


def changed(options: dict[str, Any]) -> dict[str, Any]:
    """Only what differs from the defaults, for the analysis document."""
    return {k: v for k, v in options.items() if k in DEFAULTS and DEFAULTS[k] != v}
