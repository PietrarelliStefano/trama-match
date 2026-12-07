"""The pre-analysis improvements that need no new model (November 2026): equivalence of what got faster,
the fields added to the document, and the changes validated on simulated data.

Everything here runs on synthetic pictures (vision/synthetic.py) with stand-ins for the two networks.
"""

from __future__ import annotations

import copy
import json
import shutil
import subprocess
import sys
from pathlib import Path

import cv2
import numpy as np
import pytest

from trama_match.vision import calibtime, lines, pipeline, shots, smooth, teams, track
from trama_match.vision import options as vision_options
from trama_match.vision import synthetic as sy
from trama_match.vision.detect import KINDS, Detections, detect_tiles
from trama_match.vision.pitch import VERTICES, PitchKeypoints, calibrate

EVAL = Path(__file__).resolve().parents[2] / "scripts" / "eval"
P = KINDS.index("player")


def scene_frame(seed: int = 0, pan: float = 8.0, zoom: float = 1.2):
    r = np.random.default_rng(seed)
    G = sy.camera_G(pan, zoom, 17)
    img = sy.render(G, np.c_[r.uniform(5, 100, 22), r.uniform(3, 65, 22)], seed)
    return G, img


def on_pitch(H: np.ndarray, G: np.ndarray) -> np.ndarray:
    """Where H puts the pitch points in view of G (they should come back to themselves)."""
    grid = np.array([[x, y] for x in range(2, 104, 6) for y in range(2, 67, 6)], float)
    im = sy.project(G, grid)
    v = (im[:, 0] > 0) & (im[:, 0] < sy.W) & (im[:, 1] > 0) & (im[:, 1] < sy.H)
    p = np.c_[im[v], np.ones(v.sum())] @ H.T
    return p[:, :2] / p[:, 2:] - grid[v]


# ---------------------------------------------------------------- (E) same result, faster

def test_exact_sampling_matches_remap_and_its_slope_is_the_true_one():
    r = np.random.default_rng(0)
    img = cv2.GaussianBlur(r.uniform(0, 25, (60, 80)).astype(np.float32), (5, 5), 0)
    pts = np.c_[r.uniform(-3, 83, 400), r.uniform(-3, 63, 400)]
    value, dx, dy = lines._sample(lines._padded(img, 25.0), pts, 25.0)
    assert np.allclose(value, lines._bilinear(img, pts, 25.0), atol=0.15)   # remap rounds positions to 1/32 px
    eps = 1e-6
    for axis, slope in ((0, dx), (1, dy)):
        step = np.zeros(2)
        step[axis] = eps
        up = lines._sample(lines._padded(img, 25.0), pts + step, 25.0)[0]
        down = lines._sample(lines._padded(img, 25.0), pts - step, 25.0)[0]
        numeric = (up - down) / (2 * eps)
        smooth_here = np.abs(pts[:, axis] - np.round(pts[:, axis])) > 1e-3   # not on a pixel border, where the slope breaks
        assert np.allclose(slope[smooth_here], numeric[smooth_here], atol=1e-4)


@pytest.mark.parametrize("seed", range(6))
def test_analytic_fit_from_the_previous_sample_matches_the_numeric_one(seed):
    """The fit of every sample (one pass, a few px off): same alignment, same place within centimetres."""
    r = np.random.default_rng(seed)
    G, img = scene_frame(seed, pan=float(r.uniform(-25, 25)), zoom=float(r.uniform(0.95, 2.0)))
    region = lines.pitch_region(img)
    mask = lines.line_mask(img, region)
    shift = np.array([[1, 0.002, r.normal(0, 4)], [0, 1, r.normal(0, 4)], [0, 0, 1.0]])
    start = np.linalg.inv(shift @ G)
    start /= start[2, 2]
    numeric = lines.refine(start, img, None, mask, passes=1, region=region, analytic=False)
    exact = lines.refine(start, img, None, mask, passes=1, region=region)
    assert numeric is not None and exact is not None
    assert abs(numeric[1] - exact[1]) <= 0.03
    a, b = on_pitch(numeric[0], G), on_pitch(exact[0], G)
    assert np.median(np.linalg.norm(a - b, axis=1)) < 0.25
    assert np.median(np.linalg.norm(b, axis=1)) < np.median(np.linalg.norm(a, axis=1)) + 0.15   # as good against the truth


@pytest.mark.parametrize("seed", range(4))
def test_analytic_fit_from_the_keypoints_matches_the_numeric_one(seed):
    r = np.random.default_rng(100 + seed)
    found = None
    while found is None:   # a view with enough landmarks for a first guess
        G, img = scene_frame(seed, pan=float(r.uniform(-20, 20)), zoom=float(r.uniform(0.95, 1.4)))
        xy = sy.project(G, VERTICES.astype(float))
        vis = (xy[:, 0] > 5) & (xy[:, 0] < sy.W - 5) & (xy[:, 1] > 5) & (xy[:, 1] < sy.H - 5)
        kp = PitchKeypoints(xy=(xy + r.normal(0, 3, xy.shape)).astype(np.float32), conf=np.where(vis, 0.9, 0.05).astype(np.float32), score=0.9)
        found = calibrate(kp)
    region = lines.pitch_region(img)
    mask = lines.line_mask(img, region)
    anchors = (VERTICES[vis], kp.xy[vis])
    numeric = lines.refine(found.H, img, anchors, mask, region=region, analytic=False)
    exact = lines.refine(found.H, img, anchors, mask, region=region)
    assert numeric is not None and exact is not None
    assert abs(numeric[1] - exact[1]) <= 0.05
    assert np.median(np.linalg.norm(on_pitch(exact[0], G), axis=1)) < np.median(np.linalg.norm(on_pitch(numeric[0], G), axis=1)) + 0.2


def test_rough_start_without_anchors_keeps_the_numeric_fit(monkeypatch):
    """ground.py's refit (two passes, no keypoints): there the two fits were not equivalent, so nothing changes."""
    seen = {}
    real = lines.least_squares

    def spy(fun, x0, **kw):
        seen["analytic"] = callable(kw.get("jac"))
        return real(fun, x0, **kw)

    monkeypatch.setattr(lines, "least_squares", spy)
    G, img = scene_frame(1)
    start = sy.to_pitch(np.array([[1, 0, 9.0], [0, 1, -6.0], [0, 0, 1]]) @ G)
    lines.refine(start, img, None, passes=2)
    assert seen["analytic"] is False
    lines.refine(start, img, None, passes=1)
    assert seen["analytic"] is True


def test_the_frame_is_converted_to_hsv_once_with_the_same_results():
    _, img = scene_frame(2)
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    region = lines.pitch_region(img)
    assert np.array_equal(region, lines.pitch_region(img, hsv))
    assert np.array_equal(lines.line_mask(img, region), lines.line_mask(img, region, hsv))
    assert shots.grass_ratio(img) == shots.grass_ratio(img, hsv)
    mask = lines.line_mask(img, region)
    H = sy.to_pitch(sy.camera_G(8.5, 1.2, 17))
    a = lines.refine(H, img, None, mask, passes=1, region=region)
    b = lines.refine(H, img, None, mask, passes=1, region=region, distance=lines.distance_map(mask))
    assert np.array_equal(a[0], b[0]) and a[1] == b[1]


def analysed(monkeypatch, seconds: float = 8.0, options: dict | None = None, scene: sy.Scene | None = None,
             detector: sy.FakeDetector | None = None, pitch: sy.FakePitch | None = None) -> dict:
    scene = scene or sy.Scene()
    detector = detector or sy.FakeDetector(miss=0.05, ball_seen=0.6)
    pitch = pitch or sy.FakePitch(sigma=3.0)
    monkeypatch.setattr(pipeline, "read_frames", sy.reader(scene, detector, pitch, seconds))
    return pipeline.analyze(Path("sintetico"), pipeline.Models(detector, pitch), fps=5.0, duration=seconds, options=options)


OLD_WAY = {"smooth_positions": False, "ball_estimate": False, "track_team_weight": 0.0, "team_split_on_color": False}


def test_the_pipeline_gives_the_same_document_with_the_numeric_fit(monkeypatch):
    """HSV shared, distance map shared, the loop rearranged: with the old fit, not one number of the old fields changes."""
    exact = analysed(monkeypatch, 6.0, OLD_WAY)
    real = lines.refine
    monkeypatch.setattr(lines, "refine", lambda *a, **k: real(*a, **{**k, "analytic": False, "distance": None}))
    numeric = analysed(monkeypatch, 6.0, OLD_WAY)
    old_refs = []
    for a, b in zip(exact["samples"], numeric["samples"]):
        assert (a["shot"], a["cut"], len(a["objs"]), a["ball"] is None) == (b["shot"], b["cut"], len(b["objs"]), b["ball"] is None)
        for oa, ob in zip(a["objs"], b["objs"]):
            assert oa[:7] == ob[:7]                       # tracks, kinds, teams and boxes: identical
            if oa[7] and ob[7]:
                old_refs.append(np.hypot(oa[7][0] - ob[7][0], oa[7][1] - ob[7][1]))
    assert np.median(old_refs) < 0.15                     # positions: the same within the fit's tolerance


# ---------------------------------------------------------------- (A) more in the document

def test_the_document_tells_where_each_calibration_comes_from_and_how_sure_each_box_is(monkeypatch):
    doc = analysed(monkeypatch, 8.0)
    samples = doc["samples"]
    assert all(s["cs"] in ("l", "k", "p", "b", "r") for s in samples if "H" in s)
    assert any(s.get("cs") == "l" and 0 < s["al"] <= 1 for s in samples)
    objs = [o for s in samples for o in s["objs"]]
    assert objs and all(len(o) >= 9 and 0 < o[8] <= 1 for o in objs)
    assert "calibration" not in pipeline.summary(doc)          # the short form is as it was
    stats = pipeline.summary(doc, diagnose=True)
    assert stats["calibration"]["lines"] > 0 and 0 <= stats["keypoints_only_share"] <= 1
    assert stats["cuts"] == 0 and stats["cuts_per_min"] == 0
    assert stats["persons_per_sample"]["median"] > 0
    assert set(stats["ball_gaps"]) == {"<=0.4s", "<=1s", "<=2s", "<=5s", ">5s", "lost"}
    assert stats["confidence"]["median"] > 0.5 and stats["track_median_s"] > 0
    assert doc["relinked"]["tracks_before"] >= stats["tracks"] and doc["relinked"]["median_before_s"] > 0
    json.dumps(doc)   # still plain JSON


def test_summary_reads_the_analyses_made_before():
    old = {"version": 1, "fps": 5.0, "pitch": [105, 68], "teams": {"colors_bgr": None}, "elapsed": 1.0, "samples": [
        {"t": 0.0, "shot": "campo_largo", "cut": True, "q": 0.8, "H": [1, 0, 0, 0, 1, 0, 0, 0, 1], "objs": [[1, 0, 0, .1, .1, .2, .3, [10.0, 10.0]]], "ball": [.5, .5, .6, [50.0, 30.0]]},
        {"t": 0.2, "shot": "campo_largo", "cut": False, "q": 0.8, "objs": [[1, 0, 0, .1, .1, .2, .3, None]], "ball": None},
        {"t": 0.4, "shot": "campo_largo", "cut": False, "q": 0.8, "objs": [], "ball": [.5, .5, .6, [51.0, 30.0]]},
        {"t": 0.6, "shot": "primo_piano", "cut": True, "q": 0, "objs": [], "ball": None}]}
    stats = pipeline.summary(old, diagnose=True)
    assert stats["analysable"] == 3 and stats["cuts"] == 1
    assert stats["ball_gaps"]["<=0.4s"] == 1 and stats["ball_gaps"]["lost"] == 0
    old["samples"].insert(3, {"t": 0.5, "shot": "campo_largo", "cut": False, "q": 0.8, "objs": [], "ball": None})
    assert pipeline.summary(old, diagnose=True)["ball_gaps"]["lost"] == 1
    assert "calibration" not in stats and "confidence" not in stats


def test_file_size_grows_little(monkeypatch, tmp_path):
    doc = analysed(monkeypatch, 10.0)
    old = copy.deepcopy(doc)
    for s in old["samples"]:
        for key in ("cs", "al", "ball_est", "ball_mid"):
            s.pop(key, None)
        s["objs"] = [[*o[:7], smooth.raw_position(o)] for o in s["objs"]]
    pipeline.save(doc, tmp_path / "new.json.gz")
    pipeline.save(old, tmp_path / "old.json.gz")
    growth = (tmp_path / "new.json.gz").stat().st_size / (tmp_path / "old.json.gz").stat().st_size
    assert growth < 1.6, growth


# ---------------------------------------------------------------- options

def test_options_come_from_two_files_and_a_typo_never_stops_the_analysis(tmp_path):
    assert vision_options.load(None) == vision_options.DEFAULTS
    (tmp_path / "models").mkdir()
    (tmp_path / "models" / "models.json").write_text(json.dumps({"detector": {}, "options": {"detect_tiles": True, "ball_fps": 10}}))
    (tmp_path / "visione.json").write_text(json.dumps({"ball_fps": 0, "smooth_positions": False, "detect_hight": 1080, "detect_low_conf": 0.9}))
    opts = vision_options.load(tmp_path)
    assert opts["detect_tiles"] is True and opts["ball_fps"] == 0 and opts["smooth_positions"] is False
    assert opts["detect_height"] == 720 and opts["detect_low_conf"] is None
    assert vision_options.resolve({"detect_hight": 1080, "track_kalman": "yes"})[1] == ["detect_hight", "track_kalman"]
    assert vision_options.changed(opts) == {"detect_tiles": True, "smooth_positions": False}
    (tmp_path / "visione.json").write_text("{ not json")
    assert vision_options.load(tmp_path)["ball_fps"] == 10


def test_the_job_runner_hands_the_installation_options_to_the_analysis():
    import inspect

    from trama_match import jobs

    source = inspect.getsource(jobs.JobRunner._run_analysis)
    assert "vision_options.load(self.home)" in source and "diagnose=True" in source


# ---------------------------------------------------------------- (V) positions

def test_smoothing_brings_noisy_positions_closer_to_the_truth():
    r = np.random.default_rng(0)
    ts = np.arange(0, 20, 0.2)
    truth = np.c_[20 + 4 * ts + 3 * np.sin(ts / 2), 30 + 2 * np.cos(ts / 3)]
    noisy = truth + r.uniform(-1, 1, truth.shape)
    pos, vel = smooth.rts(ts, noisy)
    rmse = lambda a: float(np.sqrt(np.mean(np.sum((a - truth) ** 2, axis=1))))  # noqa: E731
    assert rmse(pos) < 0.6 * rmse(noisy)
    true_speed = np.linalg.norm(np.gradient(truth, ts, axis=0), axis=1)
    assert np.sqrt(np.mean((np.linalg.norm(vel, axis=1) - true_speed)[5:-5] ** 2)) < 0.6
    covered = lambda a: float(np.linalg.norm(np.diff(a, axis=0), axis=1).sum())  # noqa: E731
    assert covered(noisy) > 1.5 * covered(truth)
    assert abs(covered(pos) / covered(truth) - 1) < 0.1


def test_smoothing_keeps_the_raw_position_and_can_be_undone():
    r = np.random.default_rng(1)
    samples = []
    for k in range(40):
        t = k * 0.2
        objs = [[7, P, 0, .1, .1, .2, .3, [round(10 + 3 * t + r.uniform(-1, 1), 2), round(20 + r.uniform(-1, 1), 2)], 0.8],
                [0, P, 0, .5, .1, .6, .3, [60.0, 30.0], 0.4],          # not tracked: untouched
                [9, P, 1, .7, .1, .8, .3, None, 0.7]]                  # no position: untouched
        samples.append({"t": t, "shot": "campo_largo", "cut": k == 0, "q": 1, "objs": objs, "ball": None})
    before = copy.deepcopy(samples)
    stats = smooth.apply(samples)
    assert stats["positions"] == 40 and stats["tracks"] == 1
    for a, b in zip(before, samples):
        assert b["objs"][0][9] == a["objs"][0][7] and b["objs"][0][8] == 0.8
        assert b["objs"][1] == a["objs"][1] and b["objs"][2] == a["objs"][2]
    xs = np.array([s["objs"][0][7][1] for s in samples])
    assert np.std(xs) < np.std([s["objs"][0][7][1] for s in before])
    again = copy.deepcopy(samples)
    smooth.apply(again)
    assert again == samples                      # twice = once: it starts again from the raw positions
    assert smooth.restore(samples) == 40
    assert [o[7] for s in samples for o in s["objs"]] == [o[7] for s in before for o in s["objs"]]


def test_a_long_gap_starts_the_filter_again():
    obj = lambda x: [3, P, 0, .1, .1, .2, .3, [x, 30.0]]  # noqa: E731
    samples = [{"t": k * 0.2, "shot": "campo_largo", "cut": False, "q": 1, "objs": [obj(10.0 + k)], "ball": None} for k in range(6)]
    samples += [{"t": 30 + k * 0.2, "shot": "campo_largo", "cut": False, "q": 1, "objs": [obj(90.0 - k)], "ball": None} for k in range(6)]
    smooth.apply(samples)
    assert abs(samples[5]["objs"][0][7][0] - 15.0) < 1.0     # not dragged towards the other end of the pitch
    assert abs(samples[6]["objs"][0][7][0] - 90.0) < 1.0


def test_pipeline_smooths_by_default_and_not_when_asked(monkeypatch):
    doc = analysed(monkeypatch, 6.0)
    assert doc["smoothed"]["positions"] > 0
    assert any(len(o) > 9 and o[9] and o[9] != o[7] for s in doc["samples"] for o in s["objs"])
    plain = analysed(monkeypatch, 6.0, {"smooth_positions": False})
    assert "smoothed" not in plain and all(len(o) == 9 for s in plain["samples"] for o in s["objs"])
    assert plain["options"] == {"smooth_positions": False}


# ---------------------------------------------------------------- (V) tracker and teams

RED, WHITE = np.array([110.0, 150, 140], np.float32), np.array([200.0, 128, 128], np.float32)


def crossing(tracker: track.Tracker, colours: bool) -> tuple[int, int]:
    """Two opponents run into each other and bounce back: by the boxes alone it looks as if they ran through."""
    first = None
    for k in range(40):
        t = k * 0.2
        gap = abs(20 - k) * 6.0 + 2            # they meet at k = 20 and go back where they came from
        left = np.array([300 - gap / 2 - 14, 300, 300 - gap / 2 + 14, 380], np.float32)
        right = np.array([300 + gap / 2 - 14, 300, 300 + gap / 2 + 14, 380], np.float32)
        ids = tracker.update(t, np.stack([left, right]), np.array([0.9, 0.9], np.float32), None, [RED, WHITE] if colours else None)
        first = first or (int(ids[0]), int(ids[1]))
    return first, (int(ids[0]), int(ids[1]))


def test_shirt_colour_keeps_two_opponents_apart_where_the_boxes_alone_swap_them():
    start, end = crossing(track.Tracker(), colours=False)
    assert end == start[::-1]                                  # as before: the ids go straight on
    start, end = crossing(track.Tracker(team_weight=0.4), colours=True)
    assert end == start


def test_one_odd_colour_does_not_end_a_track():
    tracker = track.Tracker(team_weight=1.5)
    ids = []
    for k in range(12):
        box = np.array([[100 + 4 * k, 200, 128 + 4 * k, 280]], np.float32)
        ids.append(int(tracker.update(k * 0.2, box, np.array([0.9], np.float32), None, [WHITE if k == 8 else RED])[0]))
    assert len(set(ids)) == 1


def test_kalman_tracker_follows_a_runner_through_missed_samples():
    tracker = track.Tracker(kalman=True)
    ids = []
    for k in range(30):
        if k in (10, 11, 12, 20):
            tracker.update(k * 0.2, np.zeros((0, 4), np.float32), np.zeros(0, np.float32))
            continue
        box = np.array([[100 + 9 * k, 200, 128 + 9 * k, 280]], np.float32)
        ids.append(int(tracker.update(k * 0.2, box, np.array([0.9], np.float32))[0]))
    assert len(set(ids)) == 1


def test_weak_boxes_only_continue_a_track(monkeypatch):
    weak = sy.FakeDetector(miss=0.0, weak=0.4, ball_seen=1.0)
    off = analysed(monkeypatch, 6.0, detector=weak)
    weak = sy.FakeDetector(miss=0.0, weak=0.4, ball_seen=1.0)
    on = analysed(monkeypatch, 6.0, {"detect_low_conf": 0.1}, detector=weak)
    count = lambda d: sum(len(s["objs"]) for s in d["samples"])  # noqa: E731
    assert count(on) > count(off) * 1.2
    kept = [o for s in on["samples"] for o in s["objs"] if o[8] < 0.3]
    assert kept and all(o[0] for o in kept)                    # never a weak box without a track
    assert weak.low_conf == 0.1
    analysed(monkeypatch, 2.0, detector=weak)
    assert weak.low_conf is None                               # the shared detector is set back


def test_a_stable_change_of_shirt_is_found_and_a_passing_one_is_not():
    assert pipeline._color_changes([0] * 30 + [1] * 30) == [30]
    assert pipeline._color_changes([0] * 30 + [1] * 5 + [0] * 30) == []           # a second behind an opponent
    assert pipeline._color_changes([0, -1, 0, 0, 1, 0, 0, -1] * 6) == []          # noise
    noisy = [0] * 20 + [1] + [0] * 5 + [1] * 12 + [0] + [1] * 14
    assert pipeline._color_changes(noisy) == [26]
    assert pipeline._color_changes([0] * 20 + [1] * 20 + [0] * 20) == [20, 40]


def test_a_track_that_jumps_to_an_opponent_is_split_and_each_part_gets_its_team():
    class Shirts:
        def assign(self, colors):
            return np.array([int(c[0]) for c in colors]), np.ones(len(colors))

    def build():
        samples, colors, refs = [], [], []
        for k in range(60):
            team = 0 if k < 35 else 1
            samples.append({"t": k * 0.2, "shot": "campo_largo", "cut": k == 0, "q": 1, "ball": None,
                            "objs": [[5, P, -2, .1, .1, .2, .3, [20.0 + k * 0.3, 30.0]]]})
            colors.append(np.array([team, 0, 0], float))
            refs.append((k, 0))
        return samples, colors, refs

    samples, colors, refs = build()
    pipeline._assign_teams(samples, Shirts(), colors, refs)
    assert {o[2] for s in samples for o in s["objs"]} == {0}                 # as before: one vote for the whole track
    samples, colors, refs = build()
    pipeline._assign_teams(samples, Shirts(), colors, refs, split_on_color=True)
    assert [s["objs"][0][2] for s in samples] == [0] * 35 + [1] * 25
    assert len({s["objs"][0][0] for s in samples}) == 2


def wrong_teams(model, colours, team, times=None) -> float:
    labels, _ = model.assign(colours, times)
    return float(min(np.mean(labels != team), np.mean(labels != 1 - team)))


def test_team_colours_can_follow_the_light_through_the_match():
    r = np.random.default_rng(3)
    n = 4000
    times = np.sort(r.uniform(0, 5400, n))
    team = r.integers(0, 2, n)
    # Two kits 40 apart in lightness only; by the end of the match the light has dropped by 45:
    # the light kit at dusk looks like the dark one in the afternoon.
    base = np.where(team[:, None] == 0, [150.0, 128, 128], [190.0, 128, 128])
    colours = (base - np.c_[45 * times / 5400, np.zeros(n), np.zeros(n)] + r.normal(0, 5, (n, 3))).astype(np.float32)
    fixed = teams.fit(colours)
    assert wrong_teams(fixed, colours, team, times) > 0.06            # one pair of colours for the whole match
    moving = teams.fit(colours, times=times, window_s=600)
    assert moving.windows and wrong_teams(moving, colours, team, times) < 0.02
    plain, _ = fixed.assign(colours)
    assert np.array_equal(plain, fixed.assign(colours, times)[0])     # without windows the times change nothing


def test_lightness_can_weigh_less_in_the_team_colours():
    r = np.random.default_rng(4)
    n = 3000
    team = r.integers(0, 2, n)
    # Two kits that differ in colour, not in lightness; half of the pitch is in the shade (lightness -50).
    base = np.where(team[:, None] == 0, [150.0, 150, 128], [150.0, 112, 128])
    shade = np.where(r.random(n) < 0.5, 50.0, 0.0)
    colours = (base - np.c_[shade, np.zeros(n), np.zeros(n)] + r.normal(0, 6, (n, 3))).astype(np.float32)
    as_measured = teams.fit(colours)
    assert wrong_teams(as_measured, colours, team) > 0.3              # it splits sun from shade, not the two teams
    less = teams.fit(colours, l_weight=0.3)
    assert less.l_weight == 0.3 and wrong_teams(less, colours, team) < 0.03
    assert np.allclose(sorted(less.centers[:, 1]), [112, 150], atol=4)  # centres still in true Lab units


# ---------------------------------------------------------------- (V) calibration in time

def test_a_calibration_is_carried_to_a_neighbour_and_back():
    H = sy.to_pitch(sy.camera_G(5, 1.2, 17))
    cameras = [np.array([[1, 0, 0], [0, 1, 0]], np.float32)] + [np.array([[1.01, 0, 6.0 + k], [0, 1.01, -2.0]], np.float32) for k in range(4)]
    there = calibtime.transport(H, cameras, 0, 4)
    back = calibtime.transport(there, cameras, 4, 0)
    assert np.allclose(back, H / H[2, 2], atol=1e-9)
    assert calibtime.deviation(H, H, (sy.W, sy.H)) == pytest.approx(0)
    assert calibtime.deviation(there, H, (sy.W, sy.H)) > 0.3


def calibrated_shot(bad: int | None = 5, n: int = 10) -> tuple[list[dict], list[np.ndarray]]:
    """A still camera, every sample fitted on the lines except `bad`, which is keypoints-only and some metres off."""
    G = sy.camera_G(5, 1.2, 17)
    H = sy.to_pitch(G)
    still = np.array([[1, 0, 0], [0, 1, 0]], np.float32)
    foot = sy.project(G, np.array([[50.0, 30.0]]))[0]
    ball = sy.project(G, np.array([[55.0, 34.0]]))[0]
    samples = []
    for k in range(n):
        s = {"t": k * 0.2, "shot": "campo_largo", "cut": k == 0, "q": 0.9, "H": [float(v) for v in H.ravel()], "cs": "l", "al": 0.5,
             "objs": [[1, P, 0, (foot[0] - 10) / sy.W, (foot[1] - 60) / sy.H, (foot[0] + 10) / sy.W, foot[1] / sy.H, [50.0, 30.0], 0.9]],
             "ball": [ball[0] / sy.W, ball[1] / sy.H, 0.6, [55.0, 34.0]]}
        if k == bad:
            wrong = sy.to_pitch(np.array([[1, 0, 45.0], [0, 1, 20.0], [0, 0, 1]]) @ G)
            s.update(H=[float(v) for v in wrong.ravel()], cs="k")
            s.pop("al")
            calibtime.reposition(s, wrong, (sy.W, sy.H))
        samples.append(s)
    return samples, [still] * n


def test_a_keypoints_only_calibration_that_disagrees_with_its_neighbours_is_replaced():
    samples, cameras = calibrated_shot()
    assert np.hypot(samples[5]["objs"][0][7][0] - 50, samples[5]["objs"][0][7][1] - 30) > 2
    out = calibtime.check_neighbours(samples, cameras, (sy.W, sy.H))
    assert out == {"judged": 1, "replaced": 1}
    assert samples[5]["cs"] == "r" and "al" not in samples[5] and samples[5]["q"] < 0.9
    assert samples[5]["objs"][0][7] == pytest.approx([50.0, 30.0], abs=0.05)
    assert samples[5]["ball"][3] == pytest.approx([55.0, 34.0], abs=0.05)
    assert samples[5]["objs"][0][8] == 0.9                       # the rest of the object is untouched


def test_a_keypoints_only_calibration_that_agrees_or_cannot_be_judged_stays():
    samples, cameras = calibrated_shot(bad=None)
    samples[5]["cs"] = "k"
    assert calibtime.check_neighbours(samples, cameras, (sy.W, sy.H)) == {"judged": 1, "replaced": 0}
    samples, cameras = calibrated_shot()
    for s in samples:
        if s["cs"] == "l":
            s["cs"] = "p"                                        # nothing fitted on the lines around it
    before = list(samples[5]["H"])
    assert calibtime.check_neighbours(samples, cameras, (sy.W, sy.H)) == {"judged": 0, "replaced": 0}
    assert samples[5]["H"] == before
    samples, cameras = calibrated_shot()
    samples[5]["cut"] = samples[6]["cut"] = True                 # alone in its own shot
    assert calibtime.check_neighbours(samples, cameras, (sy.W, sy.H))["replaced"] == 0


def test_smoothing_calibrations_takes_out_the_shake_without_moving_them():
    samples, cameras = calibrated_shot(bad=None, n=12)
    r = np.random.default_rng(0)
    G = sy.camera_G(5, 1.2, 17)
    for s in samples:
        shaken = sy.to_pitch(np.array([[1, 0, r.normal(0, 3)], [0, 1, r.normal(0, 3)], [0, 0, 1]]) @ G)
        calibtime.reposition(s, shaken, (sy.W, sy.H))
    before = np.array([s["objs"][0][7] for s in samples])
    assert calibtime.smooth(samples, cameras, (sy.W, sy.H)) == 12
    after = np.array([s["objs"][0][7] for s in samples])
    truth = np.array([50.0, 30.0])
    assert np.linalg.norm(after - truth, axis=1).mean() < 0.75 * np.linalg.norm(before - truth, axis=1).mean()


def test_pipeline_checks_the_calibrations_where_the_lines_cannot_be_seen(monkeypatch):
    scene = sy.Scene(no_lines=((3.0, 5.0),))
    doc = analysed(monkeypatch, 8.0, {"calib_check_neighbours": True, "calib_smooth": True}, scene=scene, pitch=sy.FakePitch(sigma=3.0))
    sources = {s.get("cs") for s in doc["samples"]}
    assert "l" in sources and sources & {"k", "p", "r"}          # without lines: keypoints only, or carried
    assert doc["calibration_checked"]["judged"] >= 0
    assert "calibration_checked" not in analysed(monkeypatch, 4.0, scene=scene)   # off unless asked


# ---------------------------------------------------------------- ball

def test_estimated_ball_fills_short_gaps_only_and_never_passes_for_seen():
    def s(t, ball, cut=False, shot="campo_largo"):
        return {"t": t, "shot": shot, "cut": cut, "q": 1, "objs": [], "ball": [.5, .5, .6, ball] if ball else None}

    samples = [s(0.0, [10.0, 30.0], cut=True), s(0.2, None), s(0.4, None), s(0.6, [16.0, 33.0]),      # 0.6 s: filled
               s(0.8, None), s(1.0, None), s(1.2, None), s(1.4, None), s(1.6, None), s(1.8, None), s(2.0, [30.0, 30.0]),   # 1.4 s: too long
               s(2.2, None), s(2.4, [40.0, 30.0], cut=True),                                           # a cut in between
               s(2.6, None, shot="primo_piano"), s(2.8, [50.0, 30.0])]                                 # a close-up in between
    assert pipeline._estimate_ball(samples, 1.0) == 2
    assert samples[1]["ball_est"] == [12.0, 31.0] and samples[2]["ball_est"] == [14.0, 32.0]
    assert all(x["ball"] is None for x in samples if "ball_est" in x)
    assert not any("ball_est" in x for x in samples[4:])
    assert pipeline._estimate_ball(samples, 1.0) == 2            # running it again does not add up


class BallDetector:
    """Full frame: `full` candidates; tiles (narrower pictures): `tiles`. Positions in 1280×720 px."""

    conf, iou = 0.3, 0.5
    low_conf = None

    def __init__(self, full, tiles):
        self.full, self.tiles, self.calls = full, tiles, []

    def __call__(self, frame):
        tile = frame.shape[1] < 1000
        self.calls.append("tile" if tile else "full")
        x0 = 0 if not tile or self.calls.count("tile") % 2 == 1 else sy.W - frame.shape[1]
        pts = [(x - x0, y) for x, y in (self.tiles if tile else self.full) if 0 <= x - x0 < frame.shape[1]]
        if not pts:
            return Detections(np.zeros((0, 4), np.float32), np.zeros(0, np.float32), np.zeros(0, int))
        boxes = np.array([[x - 4, y - 4, x + 4, y + 4] for x, y in pts], np.float32)
        return Detections(boxes, np.full(len(pts), 0.6, np.float32), np.full(len(pts), KINDS.index("ball")))


def ball_run(monkeypatch, options):
    """A ball lying well outside the pitch is all the full frame shows; the tiles also show the one in play."""
    G = sy.camera_G(0, 1.0, 18)
    spare = tuple(sy.project(G, np.array([[52.5, 76.0]]))[0])      # 8 m beyond the near touchline
    play = tuple(sy.project(G, np.array([[45.0, 30.0]]))[0])
    detector = BallDetector(full=[spare], tiles=[spare, play])
    pitch = sy.FakePitch(sigma=0.5)
    scene = sy.Scene(pan=0.0, zoom=1.0, zoom_swing=0.0, tilt=18.0, players=0)
    monkeypatch.setattr(pipeline, "read_frames", sy.reader(scene, None, pitch, 2.0))
    doc = pipeline.analyze(Path("x"), pipeline.Models(detector, pitch), fps=5.0, duration=2.0, options=options)
    return doc, detector


def test_tiles_are_looked_at_also_when_every_ball_of_the_full_frame_was_discarded(monkeypatch):
    doc, detector = ball_run(monkeypatch, {"ball_tiles_after_reject": False})
    assert "tile" not in detector.calls                              # as before: one candidate, discarded, no second look
    assert all(s["ball"] is None for s in doc["samples"]) and doc["spare_balls"] == len(doc["samples"])
    doc, detector = ball_run(monkeypatch, None)                      # on by default since 3/12/2026
    assert detector.calls.count("tile") == 2 * len(doc["samples"])
    seen = [s["ball"][3] for s in doc["samples"] if s["ball"]]
    assert len(seen) == len(doc["samples"])
    assert np.allclose(seen, [45.0, 30.0], atol=1.0)
    assert doc["spare_balls"] == len(doc["samples"])                 # the spare ball is counted once per sample, not twice


def test_the_ball_is_also_looked_for_between_two_samples_when_it_is_lost(monkeypatch):
    seen_full = sy.FakeDetector(ball_seen=0.0, ball_seen_tile=1.0, miss=0.0)

    class OnlyBetween(sy.FakeDetector):
        """The ball shows only on the pictures between two samples (t = 0.1, 0.3, …)."""

        def __call__(self, frame):
            between = round(self.truth.t * 10) % 2 == 1
            self.ball_seen = self.ball_seen_tile = 1.0 if between else 0.0
            return super().__call__(frame)

    detector = OnlyBetween(miss=0.0)
    doc = analysed(monkeypatch, 4.0, {"ball_fps": 10}, detector=detector)
    assert len(doc["samples"]) == 20 and doc["fps"] == 5.0           # the samples are the same five a second
    assert all(s["ball"] is None for s in doc["samples"])
    mids = [(s["t"], b) for s in doc["samples"] for b in s.get("ball_mid", [])]
    assert len(mids) >= 15 and all(b[0] == pytest.approx(0.1) for _, b in mids)
    scene = list(sy.Scene(fps=10.0).frames(40, images=False))
    for t, b in mids:
        truth = scene[round((t + b[0]) * 10)].ball
        assert b[4] is not None and np.hypot(b[4][0] - truth[0], b[4][1] - truth[1]) < 2.5
    assert pipeline.summary(doc, diagnose=True)["ball_between_samples"] == len(mids)
    assert not any("ball_mid" in s for s in analysed(monkeypatch, 2.0, detector=seen_full)["samples"])


# ---------------------------------------------------------------- detection from tiles

def test_tiles_find_the_same_players_as_the_whole_frame_and_scale_the_boxes():
    f = next(iter(sy.Scene(zoom=1.0, zoom_swing=0.0).frames(1)))
    detector = sy.FakeDetector(jitter=0.0)
    detector.look_at(f)
    whole = detector(f.image)
    big = cv2.resize(f.image, (1920, 1080))
    detector.look_at(f)
    tiles = detect_tiles(detector, big, (sy.W, sy.H))
    people = lambda d: d.boxes[d.kinds == P]  # noqa: E731
    inside = people(whole)[(people(whole)[:, 0] > 2) & (people(whole)[:, 2] < sy.W - 2)]
    assert len(inside) >= 4
    for box in inside:
        assert np.abs(people(tiles) - box).sum(1).min() < 1.0        # found once, at the same place (in 1280×720 px)
    assert len(people(tiles)) <= len(people(whole))                  # nobody twice where the tiles overlap
    assert len(tiles.of("ball")) == len(whole.of("ball")) == 1


def test_pipeline_can_detect_from_tiles_of_the_full_picture(monkeypatch):
    detector = sy.FakeDetector(miss=0.0)
    doc = analysed(monkeypatch, 3.0, {"detect_tiles": True, "detect_height": 1080}, detector=detector)
    assert detector.calls == 2 * len(doc["samples"])                 # two tiles per sample, never the whole frame
    plain = analysed(monkeypatch, 3.0, detector=sy.FakeDetector(miss=0.0))
    a = np.mean([len(s["objs"]) for s in doc["samples"]])
    b = np.mean([len(s["objs"]) for s in plain["samples"]])
    assert abs(a - b) <= 1.0
    assert doc["options"] == {"detect_tiles": True, "detect_height": 1080}


# ---------------------------------------------------------------- scripts for the Mac

needs_ffmpeg = pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg")


def run_script(name: str, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run([sys.executable, str(EVAL / name), *args], capture_output=True, text=True, timeout=300)


def test_bench_models_says_so_when_there_are_no_models(tmp_path):
    out = run_script("bench_models.py", str(tmp_path / "models"), "giri=1")
    assert out.returncode == 0, out.stderr
    assert "Modelli non trovati" in out.stdout and "Modi disponibili" in out.stdout


def test_compare_options_runs_on_the_synthetic_scene():
    out = run_script("compare_options.py", "sintetico=1", "durata=3", "prova=ball_tiles_after_reject;detect_low_conf=0.1")
    assert out.returncode == 0, out.stderr
    assert out.stdout.count("palla vista") >= 3 and "In breve" in out.stdout
    assert run_script("compare_options.py", "sintetico=1", "prova=detect_tils").returncode == 1


@needs_ffmpeg
def test_golden_set_is_extracted_and_scored_on_a_synthetic_clip(tmp_path, monkeypatch):
    sys.path.insert(0, str(EVAL))
    try:
        import golden_frames
        import golden_score
    finally:
        sys.path.remove(str(EVAL))

    from trama_match import db

    seconds = 12.0
    scene = sy.Scene()
    video = tmp_path / "clip.mp4"
    truth = sy.write_clip(video, scene, seconds, size=(1280, 720))
    doc = analysed(monkeypatch, seconds, scene=scene, detector=sy.FakeDetector(miss=0.1, ball_seen=0.7))
    monkeypatch.undo()                                             # the extractor reads the real clip with read_frames
    project = tmp_path / "Dati" / "progetti" / "abc123"
    pipeline.save(doc, project / "cache" / "analysis" / "v1.json.gz")
    with db.opened(project / "project.db") as conn:
        conn.execute("INSERT INTO video (id, path, part, duration, created_at) VALUES ('v1', ?, '1T', ?, '2026-11-16')", (str(video), seconds))
        conn.commit()
    out = tmp_path / "oro"
    done = run_script("golden_frames.py", str(project), "n=10", f"uscita={out}")
    assert done.returncode == 0, done.stdout + done.stderr
    assert "gara non collegata a ESPN" in done.stdout
    golden = json.loads((out / "set_oro.json").read_text())
    frames = golden["frames"]
    assert len(frames) == 10 and all((out / f["file"]).is_file() for f in frames)
    times = [f["t"] for f in frames]
    assert all(b - a >= 1.0 for a, b in zip(times, times[1:]))
    assert {f["why"] for f in frames} <= {name for name, _ in golden_frames.MIX}
    # The picture written is the one the pre-analysis saw: the model's boxes sit on the players drawn in it.
    f = frames[0]
    image = cv2.imread(str(out / f["file"]))
    assert image.shape == (720, 1280, 3)
    box = next(o["box"] for o in f["objs"] if o["box"][3] - o["box"][1] > 30 and o["box"][0] > 5 and o["box"][2] < 1275)
    shorts = image[int(box[1] + 0.7 * (box[3] - box[1])), int((box[0] + box[2]) / 2)]
    assert shorts.max() < 90                                         # the dark shorts of the drawn player, not grass
    coco = json.loads((out / "coco_riquadri.json").read_text())
    assert len(coco["images"]) == 10 and {c["name"] for c in coco["categories"]} == set(golden_frames.CATEGORIES)
    pitch = json.loads((out / "coco_campo.json").read_text())
    assert pitch["categories"][0]["keypoints"][:2] == ["p00", "p01"] and pitch["annotations"]

    # Scored against itself (the files it wrote): everything found, everything right, calibration error zero.
    same = golden_score.score(golden, golden_score.from_coco(coco, pitch))
    assert same["fotogrammi"] == {"riquadri": 10, "campo": len(pitch["annotations"])}
    assert same["classi"]["persone"]["richiamo"] == 1 and same["classi"]["persone"]["precisione"] == 1
    assert same["squadra"]["giusta"] == 1
    assert same["calibrazione"]["punti"]["mediana_m"] < 0.1

    # Scored against the truth of the scene: players missed by the model, the true ball, the true landmarks.
    by_time = {round(fr.t, 1): fr for fr in truth}
    corrected = {"frames": []}
    for f in frames:
        fr = by_time[round(f["t"], 1)]
        boxes, seen = sy.boxes_of(fr.G, fr.pos)
        objs = [{"box": [float(v) for v in b], "category": f"giocatore_{int(t)}"} for b, t, ok in zip(boxes, fr.teams, seen)
                if ok and b[0] > 0 and b[2] < sy.W and b[3] < sy.H]
        ball = sy.project(fr.G, fr.ball[None])[0]
        pts = sy.project(fr.G, VERTICES.astype(float))
        corrected["frames"].append({"file": f["file"], "objs": objs,
                                    "ball": [float(ball[0]), float(ball[1])] if 0 <= ball[0] < sy.W and 0 <= ball[1] < sy.H else None,
                                    "pitch_points": [[k, float(x), float(y)] for k, (x, y) in enumerate(pts) if 0 <= x < sy.W and 0 <= y < sy.H]})
    (out / "corretto.json").write_text(json.dumps(corrected))
    scored = run_script("golden_score.py", str(out / "set_oro.json"), f"corretto={out / 'corretto.json'}")
    assert scored.returncode == 0, scored.stdout + scored.stderr
    result = json.loads((out / "set_oro.misure.json").read_text())
    people = result["classi"]["persone"]
    assert 0.7 <= people["richiamo"] < 1 and people["precisione"] > 0.9      # the fake detector misses one in ten
    assert result["squadra"]["giusta"] > 0.9
    assert result["classi"]["pallone"]["veri"] >= result["classi"]["pallone"]["del_modello"] > 0
    assert result["calibrazione"]["fotogrammi"]["mediana_m"] < 1.0 and result["calibrazione"]["punti"]["oltre_3_m"] < 0.2
    assert "calibrazione, per fotogramma" in scored.stdout


# ---------------------------------------------------------------- grass with a low sun (option grass_low_sun)

def _hsv_frame(*patches: tuple[int, int, int]) -> np.ndarray:
    """A 720p frame made of horizontal bands of the given HSV colours (the lower two thirds are what grass_ratio reads)."""
    frame = np.zeros((720, 1280, 3), np.uint8)
    rows = np.array_split(np.arange(720), len(patches))
    for band, (h, s, v) in zip(rows, patches):
        frame[band] = (h, s, v)
    return cv2.cvtColor(frame, cv2.COLOR_HSV2BGR)


def test_low_sun_grass_counts_deep_shadows_and_yellow_lit_grass_but_not_bright_yellow_boards():
    # Colours measured on a Veo match at sunset: grass in the shadow (33, 180, 41), grass in the sun (25, 228, 70).
    sunset = _hsv_frame((100, 20, 200), (33, 180, 25), (25, 228, 70))
    assert shots.grass_ratio(sunset) < 0.15                    # thrown away as «altro» before
    assert shots.grass_ratio(sunset, low_sun=True) > 0.9
    # A bright yellow ad board stays out; normal green grass is grass either way.
    boards = _hsv_frame((25, 228, 230))
    assert shots.grass_ratio(boards, low_sun=True) == 0
    normal = _hsv_frame((45, 150, 120))
    assert shots.grass_ratio(normal) == shots.grass_ratio(normal, low_sun=True) == 1


def test_grass_low_sun_is_on_after_the_trial_on_the_video_and_can_be_switched_off():
    assert vision_options.DEFAULTS["grass_low_sun"] is True
    assert vision_options.resolve({"grass_low_sun": False})[0]["grass_low_sun"] is False
    assert vision_options.resolve({"grass_low_sun": "sì"})[1] == ["grass_low_sun"]
