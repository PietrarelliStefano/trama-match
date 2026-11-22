from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest

from trama_match import render
from test_export import SMALL, clip, duration, pixel, source  # noqa: F401


def gradient() -> np.ndarray:
    """Blue grows with x, green with y: a pixel says where it comes from."""
    ys, xs = np.mgrid[0:360, 0:640]
    return np.dstack([(xs * 255 / 639).astype(np.uint8), (ys * 255 / 359).astype(np.uint8), np.zeros((360, 640), np.uint8)])


def test_lens_shows_the_spot_magnified_and_leaves_the_rest():
    frame = gradient()
    before = frame.copy()
    # Spot in the middle of the left half, glass in the right half, radius 80 px, zoom 2.
    render.apply_lens(frame, [0, 0.25, 0.5, 0.75, 0.5, 80 / 640, 2.0], False)
    centre = frame[180, 480].astype(int)
    assert abs(centre[0] - before[180, 160, 0]) <= 2 and abs(centre[1] - before[180, 160, 1]) <= 2
    # 40 px right of the centre of the glass: 20 px right of the spot.
    assert abs(int(frame[180, 520, 0]) - int(before[180, 180, 0])) <= 2
    assert np.array_equal(frame[10, 10], before[10, 10])  # outside it nothing moves
    assert np.array_equal(frame[180, 160], before[180, 160])  # the spot stays there too


def test_round_lens_only_touches_its_circle_while_a_square_one_fills_the_corners():
    corner = (180 - 75, 480 - 75)
    frame = gradient()
    before = frame.copy()
    render.apply_lens(frame, [0, 0.25, 0.5, 0.75, 0.5, 80 / 640, 2.0], False)
    assert np.array_equal(frame[corner], before[corner])
    square = gradient()
    render.apply_lens(square, [0, 0.25, 0.5, 0.75, 0.5, 80 / 640, 2.0], True)
    assert not np.array_equal(square[corner], before[corner])


def test_lens_at_the_edge_of_the_frame_or_from_outside_it():
    frame = gradient()
    render.apply_lens(frame, [0, 0.01, 0.01, 0.98, 0.98, 0.1, 2.0], False)
    assert frame[359, 639].sum() < gradient()[359, 639].sum()  # outside the picture there is black
    render.apply_lens(gradient(), [0, 0.5, 0.5, 2.0, 2.0, 0.1, 2.0], False)  # all off the frame: nothing to do


@pytest.mark.parametrize("kind", ["clip", "freeze"])
def test_export_with_a_lens(tmp_path: Path, source: Path, kind: str):  # noqa: F811
    frames = [[n, 0.25, 0.5, 0.75, 0.5, 0.15, 2.0] for n in range(5, 25)]
    lens = {"square": False, "frames": frames}
    item = clip(source, 0.0, 1.0, lenses=[lens]) if kind == "clip" else render.Item(kind="freeze", source=source, has_audio=True, at=0.5, duration=1.0, lenses=[lens])
    [with_lens] = render.run_export("Lente", "clips", [item], SMALL, tmp_path / "a", tmp_path / "wa")
    plain = clip(source, 0.0, 1.0) if kind == "clip" else render.Item(kind="freeze", source=source, has_audio=True, at=0.5, duration=1.0)
    [without] = render.run_export("Senza", "clips", [plain], SMALL, tmp_path / "b", tmp_path / "wb")
    assert duration(with_lens) == pytest.approx(1.0, abs=0.1)
    # Not yet shown. The tolerance is the encoder's: the item with a lens goes through the intermediate re-encode,
    # the plain one does not, and CI's ffmpeg differs from the local one by ~20 in a channel. A lens shows changes of 100+.
    assert pixel(with_lens, 0.05, 240, 90) == pytest.approx(pixel(without, 0.05, 240, 90), abs=30)
