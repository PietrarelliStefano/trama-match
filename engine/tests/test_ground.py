from __future__ import annotations

import numpy as np

from trama_match.vision import ground


def test_frame_mapping_centres_a_video_that_is_not_wide():
    wide = ground._to_frame(1920, 1080)
    assert np.allclose(wide @ [1280, 720, 1], [1, 1, 1])
    square = ground._to_frame(1080, 1080)  # 1:1 inside 16:9: bars left and right
    x0 = (square @ [0, 0, 1])[0]
    x1 = (square @ [1280, 0, 1])[0]
    assert abs(x0 - (1 - 9 / 16) / 2) < 1e-6 and abs(x1 - (1 + 9 / 16) / 2) < 1e-6


def test_smoothing_keeps_dropped_samples_out_and_stops_at_cuts():
    a, b = np.eye(3), np.eye(3) * 3
    out = ground._smooth([a, a, None, b, b], [False] * 5)
    assert out[2] is None
    assert np.allclose(out[0], a) and np.allclose(out[4], b)
    out = ground._smooth([a, a, b, b], [False, False, True, False])
    assert np.allclose(out[1], a) and np.allclose(out[2], b)


def test_holes_are_bridged_inside_a_shot_but_never_across_a_cut():
    a, b = np.eye(3), np.eye(3) * 3
    out = ground._fill([a, None, b, None], [False] * 4)
    assert np.allclose(out[1], np.eye(3) * 2) and np.allclose(out[3], b)
    out = ground._fill([a, None, None, b], [False, False, True, False])
    assert np.allclose(out[1], a) and np.allclose(out[2], b)
    assert ground._fill([None, None], [False, False]) == [None, None]


def test_matrix_between_samples_and_where_there_is_none():
    a, b = np.eye(3).ravel().tolist(), (np.eye(3) * 3).ravel().tolist()
    samples = [{"t": 0.0, "G": a}, {"t": 1.0, "G": b}, {"t": 2.0, "G": None}, {"t": 9.0, "G": a}]
    assert np.allclose(ground.matrix_at(samples, 0.5), np.eye(3) * 2)
    assert ground.matrix_at(samples, 5.0) is None
    assert ground.matrix_at(samples, 1.9) is None
    assert ground.matrix_at([], 1.0) is None
