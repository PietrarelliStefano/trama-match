"""Common golden test of the masks (CM4): the export gives exactly the masks stored in tests/golden-masks/.

The preview checks the same files in app/src/editor/goldenMasks.test.ts: together they fail when preview and export
drift apart. After a deliberate change to the algorithm, change both versions and rewrite the files with
`scripts/eval/golden_masks.py scrivi`.
"""

from __future__ import annotations

import gzip
import json
import subprocess
import sys
from pathlib import Path

import cv2
import numpy as np
import pytest

from trama_match.vision import pitchkey, playermask

ROOT = Path(__file__).resolve().parents[2]
FOLDER = ROOT / "tests" / "golden-masks"
CASES = json.loads((FOLDER / "casi.json").read_text(encoding="utf-8"))["cases"]


def _bits(name: str, w: int, h: int) -> np.ndarray:
    return np.frombuffer(gzip.decompress((FOLDER / name).read_bytes()), np.uint8).reshape(h, w).astype(bool)


def _frame(case: dict) -> np.ndarray:
    rgb = np.frombuffer(gzip.decompress((FOLDER / case["frame"]).read_bytes()), np.uint8).reshape(case["h"], case["w"], 3)
    return cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)


def _where(diff: np.ndarray) -> str:
    ys, xs = np.nonzero(diff)
    return f"{len(xs)} pixel diversi, il primo in ({xs[0]}, {ys[0]})" if len(xs) else ""


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_export_gives_the_golden_masks(case):
    w, h = case["w"], case["h"]
    frame = _frame(case)
    pitch = np.array(case["pitch"]) if case["pitch"] is not None else None
    expected = case["expected"]
    if case["kind"] == "players":
        previous = _bits(case["previous"], w, h).astype(np.float32) if case["previous"] else None
        mask = playermask.player_pixels(frame, case["boxes"], (0, 0, w, h), pitch=pitch, previous=previous) > 0
        assert not _where(mask != _bits(expected["mask"], w, h))
        if case["lines"]:
            # The pitch lines handed to the preview are the export's own, projected the same way.
            lines = json.loads(gzip.decompress((FOLDER / case["lines"]).read_bytes()))
            v = (pitch @ np.c_[playermask.PITCH_LINES, np.ones(len(playermask.PITCH_LINES))].T).T
            # Same projection; the file holds it rounded to 1e-6 px, as numpy/OpenCV versions differ in the last bits.
            assert np.allclose(np.array(lines), v[:, :2] / v[:, 2:] * [w, h], rtol=0, atol=1e-5)
    else:
        found = pitchkey.key(frame, pitch)
        if expected.get("none"):
            assert found is None
            return
        field, foreground = found
        assert not _where(field != _bits(expected["field"], w, h))
        assert not _where(foreground != _bits(expected["foreground"], w, h))


def test_golden_files_are_up_to_date():
    """The generator would write the same files: a fixture edited by hand, or a generator changed without rewriting, fails."""
    run = subprocess.run([sys.executable, str(ROOT / "scripts" / "eval" / "golden_masks.py")], capture_output=True, text=True)
    assert run.returncode == 0, run.stdout + run.stderr
