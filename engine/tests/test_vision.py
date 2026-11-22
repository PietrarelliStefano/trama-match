from __future__ import annotations

import numpy as np
import pytest

from trama_match.jobs import guess_team_map
from trama_match.vision import pipeline, teams
from trama_match.vision.pitch import LENGTH, VERTICES, WIDTH, Calibration, PitchKeypoints, calibrate
from trama_match.vision.track import CameraMotion, Tracker, warp_boxes

# A plausible broadcast view: pitch metres → image pixels.
CAMERA = np.array([[14.0, -4.0, 120.0], [0.5, 7.5, 160.0], [0.0004, -0.002, 1.0]])


def image_of(points: np.ndarray, H: np.ndarray = CAMERA) -> np.ndarray:
    p = np.c_[points, np.ones(len(points))] @ H.T
    return p[:, :2] / p[:, 2:]


def keypoints(visible: list[int], noise: float = 0.0) -> PitchKeypoints:
    xy = image_of(VERTICES)
    xy = xy + np.random.default_rng(0).normal(0, noise, xy.shape)
    conf = np.zeros(len(VERTICES), np.float32)
    conf[visible] = 0.9
    return PitchKeypoints(xy=xy.astype(np.float32), conf=conf, score=0.9)


def test_pitch_landmarks_are_symmetric():
    assert VERTICES.shape == (29, 2)
    left, right = VERTICES[[1, 2, 6, 10]], VERTICES[[17, 18, 22, 26]]
    assert np.allclose(left[:, 0] + right[:, 0], LENGTH)
    assert np.allclose(left[:, 1], right[:, 1])
    assert VERTICES[15].tolist() == [LENGTH / 2, WIDTH / 2]


def test_calibration_recovers_pitch_positions():
    cal = calibrate(keypoints([0, 1, 2, 3, 4, 5, 6, 7, 8, 10], noise=0.5))
    assert cal is not None and cal.inliers >= 8 and cal.error_m < 0.3
    spot = image_of(np.array([[11.0, 34.0]]))
    assert np.allclose(cal.to_pitch(spot), [[11.0, 34.0]], atol=0.3)
    assert cal.quality > 0.7


def test_degenerate_landmarks_are_rejected():
    # Only the halfway line and the field centre: all collinear.
    assert calibrate(keypoints([11, 12, 13, 14, 15])) is None
    # Too few points.
    assert calibrate(keypoints([0, 1, 2])) is None


def test_calibration_propagates_with_camera_motion():
    cal = Calibration(H=np.linalg.inv(CAMERA), inliers=10, error_m=0.1)
    pan = np.array([[1, 0, -40], [0, 1, 5]], np.float32)  # image moved 40 px left
    moved = pipeline.propagate(cal, pan, age=1.0)
    point = image_of(np.array([[30.0, 20.0]]))
    assert np.allclose(moved.to_pitch(point + [-40, 5]), [[30.0, 20.0]], atol=0.05)
    assert moved.quality < cal.quality


def test_tracker_keeps_ids_through_a_pan():
    tracker = Tracker()
    boxes = np.array([[100, 300, 130, 380], [400, 320, 430, 400], [700, 310, 730, 390]], np.float32)
    scores = np.array([0.9, 0.9, 0.9])
    first = tracker.update(0.0, boxes, scores)
    pan = np.array([[1, 0, -60], [0, 1, 0]], np.float32)
    # Camera pans 60 px and players run ~25 px: still the same people.
    moved = warp_boxes(boxes, pan) + np.array([25, 0, 25, 0], np.float32)
    second = tracker.update(0.2, moved[::-1].copy(), scores, pan)
    assert list(second) == list(first[::-1])
    assert len(set(first)) == 3


def test_tracker_resets_on_cut_and_creates_new_tracks():
    tracker = Tracker()
    box = np.array([[100, 300, 130, 380]], np.float32)
    a = tracker.update(0.0, box, np.array([0.9]))
    tracker.reset()
    b = tracker.update(0.2, box, np.array([0.9]))
    assert a[0] != b[0]
    weak = tracker.update(0.4, box + 2, np.array([0.3]))  # weak detection keeps the track
    assert weak[0] == b[0]


def test_camera_motion_identity_without_texture():
    motion = CameraMotion()
    flat = np.full((120, 200, 3), 90, np.uint8)
    motion.update(flat, np.zeros((0, 4)))
    assert np.allclose(motion.update(flat, np.zeros((0, 4))), [[1, 0, 0], [0, 1, 0]])


def test_team_colours_split_two_kits_and_flag_outliers():
    rng = np.random.default_rng(1)
    blue = rng.normal([150, 120, 90], 4, (60, 3))
    dark = rng.normal([40, 128, 128], 4, (60, 3))
    model = teams.fit(np.vstack([blue, dark]))
    assert model is not None
    labels, conf = model.assign(np.array([[150, 120, 90], [40, 128, 128], [200, 40, 210]], np.float32))
    assert labels[0] != labels[1] and labels[2] == -1
    assert conf[0] > 0.5


def test_guess_team_map_follows_match_colours():
    sky_blue, black = [230, 170, 90], [30, 30, 30]  # BGR
    assert guess_team_map([sky_blue, black], "#5aa9e6", "#111111") == {"0": "home", "1": "away"}
    assert guess_team_map([black, sky_blue], "#5aa9e6", "#111111") == {"0": "away", "1": "home"}
    assert guess_team_map(None, "#000000", "#ffffff") == {"0": "home", "1": "away"}


def test_backfill_and_summary():
    H = np.linalg.inv(CAMERA)
    feet = image_of(np.array([[20.0, 30.0]]))[0] / [pipeline.WORK_W, pipeline.WORK_H]
    def sample(t, with_h):
        s = {"t": t, "shot": "campo_largo", "cut": t == 0, "q": 0.8 if with_h else 0, "ball": None,
             "objs": [[1, 0, 0, feet[0] - 0.01, feet[1] - 0.05, feet[0] + 0.01, feet[1], None]]}
        if with_h:
            s["H"] = list((H / H[2, 2]).ravel())
            s["objs"][0][7] = [20.0, 30.0]
        return s
    samples = [sample(0.0, False), sample(0.2, False), sample(0.4, True)]
    still = np.array([[1, 0, 0], [0, 1, 0]], np.float32)
    pipeline._backfill_calibration(samples, [still] * 3, fps=5)
    assert all("H" in s for s in samples)
    assert samples[0]["objs"][0][7] == pytest.approx([20.0, 30.0], abs=0.05)
    stats = pipeline.summary({"samples": samples, "fps": 5, "elapsed": 1.0})
    assert stats["calibrated"] == 3 and stats["positions"] == 3 and stats["tracks"] == 1
    grid = pipeline.heatmap(samples, team=0)
    assert grid.sum() == 3 and grid[29:31, 19:21].sum() == 3  # rounding may land in a neighbouring cell


def test_analysis_api_without_models(client, media_dir):
    project = client.post("/api/projects", json={"home_name": "A", "away_name": "B"}).json()
    video = client.post(f"/api/projects/{project['id']}/videos", json={"path": str(media_dir / "partita.mp4")}).json()
    assert client.get("/api/ai/status").json()["installed"] is False
    base = f"/api/projects/{project['id']}/videos/{video['id']}/analysis"
    assert client.post(base).status_code == 409
    assert client.get(base).json() is None
    assert client.get(base + "/data").status_code == 404


def test_team_map_and_attack_direction(client, media_dir, tmp_path):
    from trama_match.store import ProjectStore

    project = client.post("/api/projects", json={"home_name": "A", "away_name": "B"}).json()
    video = client.post(f"/api/projects/{project['id']}/videos", json={"path": str(media_dir / "partita.mp4")}).json()
    store = ProjectStore(tmp_path / "home" / "progetti")
    store.start_analysis(project["id"], video["id"])
    store.set_analysis_state(project["id"], video["id"], status="done", progress=1.0)
    base = f"/api/projects/{project['id']}/videos/{video['id']}/analysis"
    out = client.patch(base, json={"team_map": {"0": "away", "1": "home"}, "home_attacks": "left"}).json()
    assert out["team_map"] == {"0": "away", "1": "home", "home_attacks": "left"}
    out = client.patch(base, json={"team_map": {"0": "home", "1": "away"}}).json()
    assert out["team_map"] == {"0": "home", "1": "away"}
    assert client.patch(base, json={"team_map": {"0": "home"}, "home_attacks": "up"}).status_code == 422


def test_spare_balls_by_the_touchline_are_ignored():
    from trama_match.vision.ball import BallPicker

    picker = BallPicker()
    spare = [60.0, 69.5]          # beyond the touchline
    on_line = [30.0, 0.4]         # lying on the line, waiting for a throw-in
    chosen = []
    for i in range(15):
        t = i * 0.2
        in_play = [40.0 + 2 * i, 30.0]  # moving ball
        # The spare balls are detected with more confidence than the ball in play.
        k = picker.pick(t, np.array([0.9, 0.8, 0.5]), np.array([spare, on_line, in_play]))
        chosen.append(k)
    assert chosen[0] == 1 or chosen[0] == 2   # at first the ball on the line cannot be told apart
    assert all(k == 2 for k in chosen[10:])
    assert picker.rejected > 0


def test_still_ball_at_a_corner_or_free_kick_is_kept():
    from trama_match.vision.ball import BallPicker

    picker = BallPicker()
    for i in range(15):
        assert picker.pick(i * 0.2, np.array([0.6]), np.array([[104.5, 0.5]])) == 0   # corner kick
    picker = BallPicker()
    for i in range(15):
        assert picker.pick(i * 0.2, np.array([0.6]), np.array([[80.0, 30.0]])) == 0   # free kick


def test_backfill_drops_balls_off_the_pitch():
    H = np.linalg.inv(CAMERA)
    off = image_of(np.array([[50.0, 75.0]]))[0] / [pipeline.WORK_W, pipeline.WORK_H]
    on = image_of(np.array([[50.0, 30.0]]))[0] / [pipeline.WORK_W, pipeline.WORK_H]
    samples = [
        {"t": 0.0, "shot": "campo_largo", "cut": True, "q": 0, "objs": [],
         "ball": [off[0], off[1], 0.9, None], "_balls": [[off[0], off[1], 0.9], [on[0], on[1], 0.4]]},
        {"t": 0.2, "shot": "campo_largo", "cut": False, "q": 0.8, "objs": [], "ball": None, "H": list((H / H[2, 2]).ravel())},
    ]
    still = np.array([[1, 0, 0], [0, 1, 0]], np.float32)
    pipeline._backfill_calibration(samples, [still] * 2, fps=5)
    assert samples[0]["ball"][3] == pytest.approx([50.0, 30.0], abs=0.05)


def test_refine_on_lines_fixes_a_rough_calibration():
    import cv2

    from trama_match.vision import lines

    # Synthetic broadcast frame: green grass with the painted lines seen through CAMERA.
    frame = np.full((720, 1280, 3), (40, 140, 50), np.uint8)
    pts = image_of(lines.MODEL)
    for (a, b), (pa, pb) in zip(zip(lines.MODEL[:-1], lines.MODEL[1:]), zip(pts[:-1], pts[1:])):
        if np.hypot(*(b - a)) < 1.5:  # consecutive points of the same line
            cv2.line(frame, tuple(int(v) for v in pa), tuple(int(v) for v in pb), (235, 235, 235), 2)
    true_H = np.linalg.inv(CAMERA)
    # Off by ~25 px (a couple of metres) with a slight rotation.
    rough = np.array([[1.0, 0.03, 25.0], [-0.02, 1.0, -18.0], [0, 0, 1]]) @ CAMERA
    rough_H = np.linalg.inv(rough)
    out = lines.refine(rough_H / rough_H[2, 2], frame)
    assert out is not None
    H, score = out
    assert score > 0.6
    probe = np.array([[16.5, 14.0], [52.5, 34.0], [88.5, 54.0]])
    got = Calibration(H=H, inliers=10, error_m=0).to_pitch(image_of(probe))
    assert np.allclose(got, probe, atol=0.5)
    # Already right: stays right.
    again = lines.refine(true_H / true_H[2, 2], frame)
    assert again is not None and again[1] >= score - 0.05


def test_impossible_calibrations_are_rejected_and_never_produced():
    import cv2

    from trama_match.vision import lines

    # Only the halfway line and the circle in view: the fit could squeeze the pitch onto one line.
    frame = np.full((720, 1280, 3), (40, 140, 50), np.uint8)
    centre = lines.MODEL[(np.abs(lines.MODEL[:, 0] - 52.5) < 10.5) & (lines.MODEL[:, 1] > 0.5) & (lines.MODEL[:, 1] < 67.5)]
    pts = image_of(centre)
    for (a, b), (pa, pb) in zip(zip(centre[:-1], centre[1:]), zip(pts[:-1], pts[1:])):
        if np.hypot(*(b - a)) < 1.5:
            cv2.line(frame, tuple(int(v) for v in pa), tuple(int(v) for v in pb), (235, 235, 235), 2)
    region = lines.pitch_region(frame)
    true_H = np.linalg.inv(CAMERA)
    true_H = true_H / true_H[2, 2]
    assert lines.sane(true_H, region)
    # Everything mapped to one point of the halfway line (what the line fit fell into).
    collapsed = np.array([[0, 0, 52.5], [0, 0, 34.0], [0, 0, 1.0]]) + 1e-6 * np.eye(3)
    assert not lines.sane(collapsed, region)
    rough = np.linalg.inv(np.array([[1.0, 0.05, 60.0], [-0.04, 1.0, -40.0], [0, 0, 1]]) @ CAMERA)
    out = lines.refine(rough / rough[2, 2], frame, region=region)
    assert out is not None and lines.sane(out[0], region)


def test_referee_and_team_are_decided_stretch_by_stretch():
    class Shirts:  # colour value = cluster (0, 1) or 9 = matches neither team
        def assign(self, colors):
            c = colors[:, 0].astype(int)
            return np.where(c == 9, -1, c), np.ones(len(c))

    P, R = pipeline.KINDS.index("player"), pipeline.REFEREE
    # track 1: a team-0 player called "referee" once; track 2: the referee, called
    # "player" in 6 of 20 frames; track 3: the referee for 20 frames, then the tracker
    # swaps him with a team-1 player for 20 frames.
    rows = [(1, R if i == 3 else P, 0) for i in range(20)] \
        + [(2, P if i % 3 == 0 else R, 9) for i in range(20)] \
        + [(3, R, 9) for _ in range(20)] + [(3, P, 1) for _ in range(20)]
    samples = [{"objs": [[tid, kind, -2, 0, 0, 0, 0, None]]} for tid, kind, _ in rows]
    colors = [np.array([c, 0, 0], float) for _, _, c in rows]
    refs = [(i, 0) for i in range(len(rows))]
    pipeline._assign_teams(samples, Shirts(), colors, refs)
    by_track = {}
    for s in samples:
        by_track.setdefault(s["objs"][0][0], set()).add(s["objs"][0][2])
    split = 3 + pipeline.SPLIT_OFFSET
    assert by_track == {1: {0}, 2: {-3}, 3: {-3}, split: {1}}


def test_goalkeepers_join_their_team_and_assistants_are_officials():
    P = pipeline.KINDS.index("player")
    samples = []
    for i in range(10):
        objs = [
            [1, P, 0, 0, 0, 0, 0, [30.0 + i, 30.0]],     # team 0 plays on the left half
            [2, P, 1, 0, 0, 0, 0, [70.0 - i, 30.0]],     # team 1 on the right half
            [3, P, -1, 0, 0, 0, 0, [101.0, 34.0 + i % 3]],  # odd shirt in the right box
            [4, P, -1, 0, 0, 0, 0, [20.0 + 3 * i, -1.5]],   # odd shirt running outside the touchline
            [5, P, -1, 0, 0, 0, 0, [50.0, 30.0]],         # odd shirt in midfield: stays unknown
        ]
        samples.append({"objs": objs})
    label = {1: 0, 2: 1, 3: -1, 4: -1, 5: -1}
    keepers = pipeline._keepers_and_assistants(samples, label)
    assert keepers == {3}
    assert label == {1: 0, 2: 1, 3: 1, 4: -3, 5: -1}


def test_replays_are_found_where_the_scoreboard_disappears():
    from trama_match.vision import overlay

    rng = np.random.default_rng(3)
    times, finder = [], overlay.ReplayFinder()
    for i in range(300):
        t = i * 0.2
        frame = rng.integers(0, 255, (180, 320, 3), dtype=np.uint8)  # moving picture
        if 4 <= t and not 30 <= t < 40:  # scoreboard on screen after the opening seconds, except during the replay
            frame[10:30, 10:100] = 30
            frame[14:26, 20:90:6] = 230
        frame[150:170, 280:300] = (200, 200, 200)  # a channel logo, always there
        frame[152:168, 284:296] = 40
        finder.update(frame)
        times.append(t)
    flags = finder.finish(times, cuts=[0.0, 30.0, 40.0])
    replay_times = [t for t, f in zip(times, flags) if f]
    assert 29.5 < replay_times[0] < 30.1 and 39.8 < replay_times[-1] < 40.5
    # Without cuts in and out (a tactical camera panning) the same stretch is live play.
    assert not any(finder.finish(times, cuts=[0.0]))
    assert not any(f for t, f in zip(times, flags) if t < 29 or t > 41)  # the opening seconds are not a replay


def test_dark_green_and_yellow_shirts_are_not_taken_for_grass():
    import cv2

    from trama_match.vision import lines, teams

    frame = np.zeros((720, 1280, 3), np.uint8)
    frame[:] = (40, 120, 60)                       # floodlit grass (BGR)
    frame[200:260, 100:124] = (40, 70, 20)         # dark green shirt: inside the old "grass" hues
    frame[200:260, 300:324] = (60, 210, 225)       # yellow shirt
    region = lines.pitch_region(frame)
    grass = teams.grass_reference(frame, region)
    assert grass is not None
    green_box, yellow_box = np.array([96, 180, 128, 300.0]), np.array([296, 180, 328, 300.0])
    assert teams.jersey_color(frame, green_box) is None          # the fixed hue range loses it
    green = teams.jersey_color(frame, green_box, grass)
    yellow = teams.jersey_color(frame, yellow_box, grass)
    assert green is not None and yellow is not None
    assert np.linalg.norm(green - yellow) > 40
    assert np.linalg.norm(green - grass.lab) > grass.tol
