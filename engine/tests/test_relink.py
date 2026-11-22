"""Joining broken tracks of the pre-analysis (vision/relink.py) and goalkeepers across the change of ends."""

from __future__ import annotations

import time

import numpy as np
import pytest

from trama_match.vision import pipeline, relink

P = 0  # player kind


def sample(t: float, objs: list, **extra) -> dict:
    return {"t": round(t, 2), "shot": "campo_largo", "cut": False, "objs": objs, "ball": None, **extra}


def runner(tid: int, x0: float, y0: float, vx: float, vy: float, t: float, team: int = 0, kind: int = P) -> list:
    """A player at constant velocity, as an analysis object (box near the feet, ~10% of the frame tall)."""
    x, y = x0 + vx * t, y0 + vy * t
    u = x / 105
    return [tid, kind, team, round(u - 0.01, 4), 0.5, round(u + 0.01, 4), 0.6, [round(x, 2), round(y, 2)]]


def two_pieces(gap_s: float = 1.0, jump_m: float = 0.0, fps: float = 5.0) -> list[dict]:
    """One player running at 5 m/s: track 1 for 3 s, then nothing for gap_s, then track 2 for 3 s."""
    out = []
    n = int(round((6 + gap_s) * fps))
    for i in range(n):
        t = i / fps
        if t < 3 - 1e-9:
            objs = [runner(1, 20, 30, 5, 0, t)]
        elif t < 3 + gap_s - 1e-9:
            objs = []
        else:
            o = runner(2, 20, 30, 5, 0, t)
            o[7][1] += jump_m
            objs = [o]
        out.append(sample(t, objs))
    return out


def ids(samples: list[dict]) -> set[int]:
    return {o[0] for s in samples for o in s["objs"]}


def test_a_track_resumed_after_a_gap_is_joined():
    samples = two_pieces(gap_s=1.0)
    out = relink.relink(samples)
    assert out["joined"] == 1 and out["map"] == {2: 1} and out["links"] == {1: 2}
    assert ids(samples) == {1}


def test_too_far_for_a_runner_is_not_joined():
    samples = two_pieces(gap_s=1.0, jump_m=15.0)   # 15 m sideways in 1.2 s
    assert relink.relink(samples)["joined"] == 0
    assert ids(samples) == {1, 2}
    # Nor after a gap longer than max_gap_s.
    samples = two_pieces(gap_s=4.0)
    assert relink.relink(samples)["joined"] == 0


@pytest.mark.parametrize("mark", [{"cut": True}, {"shot": "replay"}])
def test_never_across_a_camera_cut_or_a_replay(mark):
    samples = two_pieces(gap_s=1.0)
    gap = next(i for i, s in enumerate(samples) if not s["objs"])
    samples[gap].update(mark)
    assert relink.relink(samples)["joined"] == 0


def test_never_two_teams_or_a_referee_with_a_player():
    samples = two_pieces(gap_s=0.6)
    for s in samples:
        for o in s["objs"]:
            if o[0] == 2:
                o[2] = 1
    assert relink.relink(samples)["joined"] == 0
    samples = two_pieces(gap_s=0.6)
    for s in samples:
        for o in s["objs"]:
            if o[0] == 2:
                o[1], o[2] = pipeline.REFEREE, -3
    assert relink.relink(samples)["joined"] == 0


def test_conflicts_are_resolved_together_not_first_come():
    # End 1 fits start 3 best, but end 2 can only go to 3: together, 1 → 4 and 2 → 3.
    edges = [(1, 3, 0.3), (1, 4, 0.4), (2, 3, 0.35)]
    params = relink.Params(ambiguity=0)
    assert relink.resolve(edges, params) == {1: 4, 2: 3}


def test_two_players_crossing_keep_their_own_continuation():
    # Two teammates running in opposite directions 4 m apart, both lost for 0.8 s at the same time.
    samples = []
    for i in range(40):
        t = i * 0.2
        if 3 - 1e-9 <= t < 3.8 - 1e-9:
            samples.append(sample(t, []))
            continue
        late = t >= 3.8 - 1e-9
        samples.append(sample(t, [runner(3 if late else 1, 40, 30, 6, 0, t),
                                  runner(4 if late else 2, 80, 34, -6, 0, t)]))
    out = relink.relink(samples)
    assert out["links"] == {1: 3, 2: 4}


def test_joins_in_the_picture_follow_the_camera_without_calibration():
    # No positions in metres; the camera pans right (everything moves left 0.01 a sample).
    samples = []
    for i in range(30):
        t = i * 0.2
        pan = -0.01 * i
        objs = []
        for tid, x in ((10, 0.3), (11, 0.7)):        # other players, seen throughout
            objs.append([tid, P, 0, x + pan - 0.01, 0.5, x + pan + 0.01, 0.6, None])
        if t < 2.8:
            objs.append([1, P, 1, 0.5 + pan - 0.01, 0.4, 0.5 + pan + 0.01, 0.5, None])
        elif t >= 3.4:
            objs.append([2, P, 1, 0.5 + pan - 0.01, 0.4, 0.5 + pan + 0.01, 0.5, None])
        samples.append(sample(t, objs))
    assert relink.relink(samples)["links"] == {1: 2}


def test_a_saved_analysis_is_joined_once_and_teams_settle():
    samples = two_pieces(gap_s=0.6)
    for s in samples:
        for o in s["objs"]:
            if o[0] == 2:
                o[2] = -1          # too short to have a team of its own
    doc = {"samples": samples}
    first = relink.relink_document(doc)
    assert first["joined"] == 1 and doc["relinked"] == {"version": relink.VERSION, "joined": 1}
    assert {(o[0], o[2]) for s in samples for o in s["objs"]} == {(1, 0)}
    assert relink.relink_document(doc) is None


def test_pipeline_votes_teams_on_the_joined_track():
    class Shirts:
        def assign(self, colors):
            return np.array([int(c[0]) for c in colors]), None

    samples = two_pieces(gap_s=0.6)
    colors, refs = [], []
    for si, s in enumerate(samples):
        for oi, o in enumerate(s["objs"]):
            o[2] = -2
            # The second piece mostly looks like "neither team" (shadow): on its own it would stay unknown.
            colors.append(np.array([0 if o[0] == 1 or si % 3 == 0 else -1, 0, 0], float))
            refs.append((si, oi))
    joined = pipeline._assign_teams(samples, Shirts(), colors, refs, relink_tracks=True)
    assert joined == 1
    assert {(o[0], o[2]) for s in samples for o in s["objs"]} == {(1, 0)}


def test_relink_route_runs_in_the_background(client, media_dir):
    project = client.post("/api/projects", json={"home_name": "A", "away_name": "B"}).json()
    video = client.post(f"/api/projects/{project['id']}/videos", json={"path": str(media_dir / "partita.mp4")}).json()
    base = f"/api/projects/{project['id']}/videos/{video['id']}/analysis"
    assert client.post(base + "/relink").status_code == 404
    store = client.app.state.store
    store.start_analysis(project["id"], video["id"])
    store.set_analysis_state(project["id"], video["id"], status="running", progress=0.5)
    path = store.analysis_path(project["id"], video["id"])
    pipeline.save({"version": 1, "fps": 5.0, "samples": two_pieces(), "elapsed": 1.0}, path)
    assert client.post(base + "/relink").status_code == 409
    store.set_analysis_state(project["id"], video["id"], status="done", progress=1)
    assert client.post(base + "/relink").status_code == 202
    for _ in range(100):
        info = client.get(base).json()
        if info["stats"].get("relinked"):
            break
        time.sleep(0.05)
    assert info["stats"]["relinked"] == {"version": relink.VERSION, "joined": 1}
    assert info["stats"]["tracks"] == 1
    assert ids(pipeline.load(path)["samples"]) == {1}
    # Done once: asking again changes nothing.
    assert client.post(base + "/relink").status_code == 202


# -- goalkeepers in whole-match videos -------------------------------------------------

def match(pause_s: float, seconds: float = 5400, half: float = 2700, seed: int = 0) -> list[dict]:
    """Two teams around their halves (team 0 left in the 1st half, right in the 2nd), noisy, a sample every 3 s."""
    rng = np.random.default_rng(seed)
    out = []
    t = 0.0
    while t < seconds + pause_s:
        if half <= t < half + pause_s:
            t += 3
            continue
        second = t >= half
        # Early in the 2nd half the camera shows the teams closer together than at the end of the 1st.
        spread = 2.5 if second and t < half + pause_s + 300 else 14.5
        objs = []
        for k in range(8):
            for team in (0, 1):
                left = (team == 0) != second
                x = 52.5 + (-spread if left else spread) + rng.normal(0, 15)
                objs.append([1 + k + 10 * team, P, team, 0, 0, 0, 0, [float(np.clip(x, 0, 105)), 34.0]])
        out.append({"t": t, "objs": objs})
        t += 3
    return out


@pytest.mark.parametrize("pause_s", [0.0, 900.0])
def test_the_change_of_ends_is_found_with_or_without_half_time(pause_s):
    samples = match(pause_s)
    pts = {0: [], 1: []}
    for s in samples:
        for o in s["objs"]:
            pts[o[2]].append((s["t"], o[7][0]))
    team_t = {k: np.array([p[0] for p in v]) for k, v in pts.items()}
    team_x = {k: np.array([p[1] for p in v]) for k, v in pts.items()}
    found = pipeline._change_of_ends(team_t, team_x)
    assert found is not None and 2700 - 30 <= found <= 2700 + pause_s + 30
    # One half only: no change.
    first = {k: team_t[k] < 2700 for k in (0, 1)}
    assert pipeline._change_of_ends({k: team_t[k][first[k]] for k in (0, 1)}, {k: team_x[k][first[k]] for k in (0, 1)}) is None


def test_goalkeeper_just_after_half_time_takes_the_right_team():
    samples = match(0.0)
    # An odd shirt in the right box from 30 s into the 2nd half: there team 0 defends the right goal. A window of
    # ±300 s around it mixes in the end of the 1st half, where the teams stand further apart, and says team 1.
    for s in samples:
        if 2730 <= s["t"] < 2760:
            s["objs"].append([99, P, -1, 0, 0, 0, 0, [101.0, 34.0]])
        if 2640 <= s["t"] < 2670:   # and one in the right box just before half time: team 1
            s["objs"].append([98, P, -1, 0, 0, 0, 0, [101.0, 34.0]])
    label = {tid: (0 if tid <= 10 else 1) for tid in range(1, 19)} | {99: -1, 98: -1}
    keepers = pipeline._keepers_and_assistants(samples, label)
    assert keepers == {98, 99}
    assert label[99] == 0 and label[98] == 1
