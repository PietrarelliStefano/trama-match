"""Vision fixes: replay patches, spare-ball stillness, split track ids, keepers per half, calibrator, external orientation."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest

from trama_match.vision import pipeline


def test_replay_patches_do_not_keep_whole_frames_alive():
    from trama_match.vision import overlay

    finder = overlay.ReplayFinder()
    rng = np.random.default_rng(0)
    for _ in range(60):
        frame = rng.integers(0, 255, (180, 320, 3), dtype=np.uint8)
        frame[10:40, 20:120] = 255
        frame[20:30, 30:110] = 0
        finder.update(frame)
    finder._find_graphics()
    assert finder.boxes
    for patches in finder.patches:
        assert all(p.base is None for p in patches)          # copies, not views on the learning stack
    finder.update(rng.integers(0, 255, (180, 320, 3), dtype=np.uint8))
    assert all(patches[-1].base is None for patches in finder.patches)


def test_ball_in_play_passing_the_same_spot_again_is_not_a_spare_ball():
    from trama_match.vision.ball import BallPicker

    picker = BallPicker()
    spot = np.array([[30.0, 1.0]])   # near the touchline
    chosen = []
    # The ball in play passes by the same spot once a second (seen in one sample each time).
    for k in range(6):
        chosen.append(picker.pick(k * 1.0, np.array([0.7]), spot))
    assert chosen == [0] * 6 and picker.rejected == 0
    # A ball that really lies there, seen continuously, is still told apart.
    for i in range(12):
        last = picker.pick(10.0 + i * 0.2, np.array([0.7]), spot)
    assert last is None and picker.rejected > 0


def test_split_track_ids_never_collide_with_real_tracks():
    P, R = pipeline.KINDS.index("player"), pipeline.REFEREE
    real = 3 + pipeline.SPLIT_OFFSET          # a real track with the id the split would take
    rows = [(3, R, 9) for _ in range(20)] + [(3, P, 1) for _ in range(20)] + [(real, P, 0) for _ in range(20)]
    samples = [{"objs": [[tid, kind, -2, 0, 0, 0, 0, None]]} for tid, kind, _ in rows]

    class Shirts:
        def assign(self, colors):
            return np.array([int(c[0]) if c[0] < 2 else -1 for c in colors]), None   # shade 9 = neither team

    colors = [np.array([c, 0, 0], float) for _, _, c in rows]
    pipeline._assign_teams(samples, Shirts(), colors, [(i, 0) for i in range(len(rows))])
    by_track: dict[int, set[int]] = {}
    for s in samples:
        by_track.setdefault(s["objs"][0][0], set()).add(s["objs"][0][2])
    assert by_track[3] == {-3} and by_track[real] == {0}
    new = set(by_track) - {3, real}
    assert len(new) == 1 and by_track[new.pop()] == {1}


def test_goalkeeper_team_follows_the_change_of_ends():
    P = pipeline.KINDS.index("player")
    samples = []
    # 1st half (0-2700 s): team 0 on the left; 2nd half: team 0 on the right.
    for i in range(120):
        t = i * 45.0
        second = t >= 2700
        x0, x1 = (70.0, 30.0) if second else (30.0, 70.0)
        objs = [[1, P, 0, 0, 0, 0, 0, [x0, 30.0]], [2, P, 1, 0, 0, 0, 0, [x1, 30.0]]]
        if 3000 <= t < 3400:
            objs.append([7, P, -1, 0, 0, 0, 0, [101.0, 34.0]])   # odd shirt in the right box, 2nd half
        if 300 <= t < 700:
            objs.append([8, P, -1, 0, 0, 0, 0, [101.0, 34.0]])   # odd shirt in the right box, 1st half
        samples.append({"t": t, "objs": objs})
    label = {1: 0, 2: 1, 7: -1, 8: -1}
    keepers = pipeline._keepers_and_assistants(samples, label)
    assert keepers == {7, 8}
    assert label[8] == 1      # 1st half: team 1 defends the right goal
    assert label[7] == 0      # 2nd half: team 0 does (the whole-video mean would say 1 for both)


def test_calibrator_drops_the_old_calibration_after_a_step_without_one(monkeypatch):
    from trama_match.vision import lines
    from trama_match.vision.pitch import Calibration

    good = Calibration(H=np.eye(3), inliers=10, error_m=0.0, align=None)
    sane = {"ok": True}
    monkeypatch.setattr(lines, "pitch_region", lambda frame: None)
    monkeypatch.setattr(lines, "line_mask", lambda frame, region: None)
    monkeypatch.setattr(lines, "sane", lambda H, region: sane["ok"])
    monkeypatch.setattr(lines, "refine", lambda *a, **k: None)
    monkeypatch.setattr(pipeline, "calibrate", lambda kp: good)

    class Pitch:
        found = True

        def keypoints(self, frame):
            from types import SimpleNamespace

            return SimpleNamespace(conf=np.zeros(29), xy=np.zeros((29, 2))) if Pitch.found else None

    cal = pipeline.Calibrator(Pitch())
    frame = np.zeros((4, 4, 3), np.uint8)
    pan = np.array([[1.0, 0, 5.0], [0, 1.0, 0]])
    assert cal(0.0, frame, pan) is good
    Pitch.found = False
    moved = cal(0.2, frame, pan)                      # carried by the camera motion
    assert moved is not None and moved.H[0, 2] == pytest.approx(-5.0)
    moved = cal(0.4, frame, pan)                      # accumulated
    assert moved.H[0, 2] == pytest.approx(-10.0)
    sane["ok"] = False
    assert cal(0.6, frame, pan) is None               # this step's motion is lost...
    sane["ok"] = True
    assert cal(0.8, frame, pan) is None               # ...so the old calibration is not carried on wrongly
    assert cal.last is None


def test_external_orientation_failure_is_an_external_error(tmp_path: Path, monkeypatch):
    import kloppy.statsbomb

    from trama_match.external import load

    for name in ("events.json", "lineup.json"):
        (tmp_path / name).write_text("{}")
    monkeypatch.setattr(kloppy.statsbomb, "load", lambda **k: object())   # a dataset that cannot be turned
    with pytest.raises(load.ExternalError, match="orientare"):
        load._read("statsbomb", {"events": tmp_path / "events.json", "lineup": tmp_path / "lineup.json"})
