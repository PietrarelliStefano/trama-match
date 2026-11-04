from __future__ import annotations

import gzip
import json
from pathlib import Path

import numpy as np

from matchmind.vision import playermask, pointtrack


def box(track, x, y, team=0):
    return [track, 0, team, x - 0.01, y - 0.06, x + 0.01, y, None]


def write(path: Path, samples: list[dict]) -> Path:
    with gzip.open(path, "wt", encoding="utf-8") as f:
        json.dump({"samples": samples}, f)
    return path


def test_follows_the_player_at_the_point_across_a_track_change(tmp_path: Path):
    samples = [{"t": 10 + i * 0.2, "objs": [box(7 if i < 5 else 9, 0.3 + i * 0.01, 0.5), box(8, 0.8, 0.5)]} for i in range(11)]
    analysis = write(tmp_path / "a.json.gz", samples)
    out = pointtrack.track_points(tmp_path / "nothing.mp4", [{"idx": 3, "x": 0.302, "y": 0.51}], 10, 12, 1920, 1080, analysis)
    assert out["source"] == "ai" and out["lost"] == []
    track = out["tracks"]["3"]
    assert track[0]["x"] > 0.3 and track[0]["y"] > 0.5  # keeps the offset from the feet
    assert abs(track[-1]["x"] - 0.402) < 0.01


def test_stops_at_a_change_of_shot_and_reports_a_lost_player(tmp_path: Path):
    samples = [{"t": 10 + i * 0.2, "objs": [box(7, 0.3, 0.5)]} for i in range(4)]
    samples += [{"t": 10.8 + i * 0.2, "objs": [box(8, 0.9, 0.2)]} for i in range(10)]
    analysis = write(tmp_path / "a.json.gz", samples)
    out = pointtrack.track_points(tmp_path / "nothing.mp4", [{"idx": 0, "x": 0.3, "y": 0.5}], 10, 12.5, 1920, 1080, analysis)
    assert out["lost"] == [0]
    assert out["tracks"]["0"][-1]["t"] < 10.8
    samples = [{"t": 10 + i * 0.2, "objs": [box(7, 0.3 + i * 0.01, 0.5)], "cut": i == 5} for i in range(11)]
    stretch = pointtrack._analysis_stretch(write(tmp_path / "b.json.gz", samples), 10, 12)
    assert len(stretch) == 5


def test_player_mask_follows_the_local_pitch_colour():
    frame = np.full((100, 200, 3), (50, 120, 70), np.uint8)
    frame[:, 100:] = (40, 95, 55)  # a darker mown stripe
    frame[40:60, 45:55] = (120, 240, 230)  # yellow shirt, greener than red
    frame[40:60, 145:155] = (30, 60, 25)  # dark green shirt on the darker stripe
    boxes = [[0.2, 0.3, 0.3, 0.7], [0.7, 0.3, 0.8, 0.7]]
    mask = playermask.player_mask(frame, boxes, (0, 0, 200, 100))
    assert mask[50, 50] > 0.9 and mask[50, 150] > 0.5
    assert mask[32, 42] < 0.1  # pitch inside a box
    assert mask[50, 100] < 0.1  # no box here


def test_boxes_are_moved_between_samples():
    samples = [{"t": 1.0, "objs": [[1, 0, 0, 0.0, 0.0, 0.1, 0.1, None]]}, {"t": 2.0, "objs": [[1, 0, 0, 0.2, 0.0, 0.3, 0.1, None], [2, 0, 0, 0, 0, 0, 0, None]]}]
    times = [1.0, 2.0]
    at = playermask.boxes_at(samples, times, 1.5)
    assert len(at) == 1 and abs(at[0][0] - 0.1) < 1e-6  # the empty box of external data is ignored
