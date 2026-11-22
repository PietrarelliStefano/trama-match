"""The tracker (vision/track.py) and the team decision (pipeline._assign_teams) on Metrica players seen by a
synthetic camera that follows the ball: how long an id lives, how often it jumps to another player, how many
detections end in the wrong team. Promoted from scripts/eval/prototipi/visione/trk.py.

    engine/.venv/bin/python scripts/eval/metrica_matches.py /tmp/metrica
    engine/.venv/bin/python scripts/eval/track_sim.py /tmp/metrica [partite=1] [minuti=30] [semi=1]
        [squadra=0,0.3,0.6] [kalman=0,1] [dividi=0,1] [deboli=0] [falsi=0] [persi=0.1] [colore=0.15] [ombra=0]

What is simulated (none of this is a real video):
- boxes of 1.71 m players through the camera, ±1.5 px, `persi` of them missed, the hidden one of two overlapping
  boxes dropped (as the detector's NMS does);
- shirt colour of each box: the kit of its team (Lab) ± 6, and with chance `colore` the opponent's kit (another
  player in front) or no colour at all; `ombra`: lightness lost by whoever stands in the far half of the pitch;
- `deboli`: share of the missed boxes that come back with a low score (0.1-0.3), plus `falsi` false weak boxes
  per frame at random places: what the detector throws away today, for the second association stage.
Settings compared: `squadra` = Tracker(team_weight), `kalman`, `dividi` = split a track on a stable change of shirt.
Printed: tracks per minute, median life (over tracks / over detections), identity switches per minute and how many
between opponents, detections tracked, detections with the wrong team after the pipeline's decision, pieces added.
The rule of the house: tune on match 1, check on 2 and 3.
"""

from __future__ import annotations

import collections
import gzip
import itertools
import json
import sys
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "engine"))
from trama_match.vision import pipeline, synthetic as sy, teams, track  # noqa: E402
from trama_match.vision.onnx import nms  # noqa: E402

GRID = np.array([[x, y] for x in range(0, 106, 7) for y in range(0, 69, 7)], float)
KIT_LAB = np.array([[110.0, 150.0, 140.0], [200.0, 128.0, 128.0]], np.float32)


def run(doc: dict, minutes: float, seed: int, *, team_weight: float, kalman: bool, split: bool, weak: float,
        false_weak: float, miss: float, color_noise: float, shadow: float) -> dict:
    r = np.random.default_rng(seed)
    S = [s for s in doc["samples"] if s["t"] <= minutes * 60]
    TEAM = {o[0]: o[2] for s in S for o in s["objs"]}
    tr = track.Tracker(team_weight=team_weight, kalman=kalman, low=0.1 if weak or false_weak else 0.2)
    cam_x, prevG, prev_t = 52.5, None, None
    owner: dict[int, int] = {}
    life: dict[int, list[float]] = collections.defaultdict(list)
    switches = cross = dets = tracked = seen_total = 0
    samples, colors, refs, truth_team = [], [], [], {}
    for s in S:
        t = s["t"]
        pos = {o[0]: o[7] for o in s["objs"] if o[7] and o[2] in (0, 1)}
        ball = s["ball"][3] if s["ball"] else None
        cut = prev_t is None or t - prev_t > 1.0
        if cut:
            tr.reset()
            prevG = None
        if ball:
            cam_x = 0.85 * cam_x + 0.15 * ball[0]
        G = sy.camera_G(float(np.degrees(np.arctan2(cam_x - 52.5, 79))), 1.0)
        ids = list(pos)
        sample = {"t": t, "shot": "campo_largo", "cut": cut, "q": 1, "objs": [], "ball": None}
        samples.append(sample)
        prev_t = t
        if not ids:
            continue
        P = np.array([pos[k] for k in ids], float)
        boxes, vis = sy.boxes_of(G, P)
        foot = sy.project(G, P)
        vis &= (foot[:, 0] > 0) & (foot[:, 0] < sy.W) & (foot[:, 1] > 0) & (foot[:, 1] < sy.H)
        boxes = boxes + r.normal(0, 1.5, boxes.shape)
        idx = np.where(vis)[0]
        if len(idx):
            idx = idx[nms(boxes[idx], foot[idx, 1], 0.5)]   # the nearer player hides the other
        seen_total += len(idx)
        u = r.random(len(idx))
        strong = idx[u >= miss]
        weak_idx = idx[(u < miss) & (r.random(len(idx)) < weak)]
        det_boxes = [boxes[k] for k in strong] + [boxes[k] for k in weak_idx]
        det_real = [ids[k] for k in strong] + [ids[k] for k in weak_idx]
        det_scores = [0.8] * len(strong) + list(r.uniform(0.1, 0.29, len(weak_idx)))
        det_pos = [P[k] for k in strong] + [P[k] for k in weak_idx]
        for _ in range(r.poisson(false_weak)):
            x, y, h = r.uniform(0, sy.W), r.uniform(200, sy.H), r.uniform(25, 60)
            det_boxes.append(np.array([x - h / 6, y - h, x + h / 6, y]))
            det_real.append(-1)
            det_scores.append(r.uniform(0.1, 0.29))
            det_pos.append(None)
        det_colors: list[np.ndarray | None] = []
        for real, p in zip(det_real, det_pos):
            if real < 0:
                det_colors.append(r.uniform([60, 100, 100], [220, 160, 160]).astype(np.float32))
                continue
            team = TEAM[real]
            if r.random() < color_noise:
                if r.random() < 0.5:
                    det_colors.append(None)
                    continue
                team = 1 - team
            c = KIT_LAB[team] + r.normal(0, 6, 3)
            if shadow and p[1] < 34:
                c[0] -= shadow
            det_colors.append(c.astype(np.float32))
        A = None
        if prevG is not None:
            A, _ = cv2.estimateAffinePartial2D(sy.project(prevG, GRID).astype(np.float32), sy.project(G, GRID).astype(np.float32))
        prevG = G
        if not det_boxes:
            continue
        b = np.array(det_boxes, np.float32)
        out = tr.update(t, b, np.array(det_scores, np.float32), A.astype(np.float32) if A is not None else None, det_colors)
        for j, (tid, real, score) in enumerate(zip(out, det_real, det_scores)):
            if score < 0.3 and not tid:
                continue   # a weak box is kept only when it continues a track
            if real < 0:
                # A false box taken into a track: counted as a switch away from the player.
                if tid in owner and owner[tid] != real:
                    switches += 1
                owner[tid] = real
                continue
            dets += 1
            if tid:
                tracked += 1
                if tid in owner and owner[tid] != real:
                    switches += 1
                    cross += owner[tid] >= 0 and TEAM[owner[tid]] != TEAM[real]
                owner[tid] = real
                life[int(tid)].append(t)
            p = det_pos[j]
            sample["objs"].append([int(tid), 0, -2, *[float(v) for v in b[j] / [sy.W, sy.H, sy.W, sy.H]], [float(p[0]), float(p[1])]])
            truth_team[(len(samples) - 1, len(sample["objs"]) - 1)] = TEAM[real]
            if det_colors[j] is not None:
                colors.append(det_colors[j])
                refs.append((len(samples) - 1, len(sample["objs"]) - 1))
    before = len({o[0] for s in samples for o in s["objs"] if o[0]})
    model = teams.fit(np.array(colors))
    pipeline._assign_teams(samples, model, colors, refs, split_on_color=split)
    after = len({o[0] for s in samples for o in s["objs"] if o[0]})
    # Which cluster is which team: the better of the two readings.
    pairs = [(truth_team[(si, oi)], o[2]) for si, s in enumerate(samples) for oi, o in enumerate(s["objs"]) if o[0]]
    wrong = min(sum(1 for a, b in pairs if b != (a if flip == 0 else 1 - a)) for flip in (0, 1)) / max(1, len(pairs))
    d = np.array([v[-1] - v[0] + 0.2 for v in life.values()])
    n = np.array([len(v) for v in life.values()])
    mins = (S[-1]["t"] - S[0]["t"]) / 60
    return {"per_min": len(d) / mins, "life": float(np.median(d)), "life_w": float(np.median(np.repeat(d, n))),
            "switch_min": switches / mins, "cross": cross, "switches": switches, "tracked": tracked / max(1, seen_total),
            "wrong_team": wrong, "pieces": after - before}


def main() -> None:
    args = dict(a.split("=", 1) for a in sys.argv[2:] if "=" in a)
    folder = Path(sys.argv[1])

    def floats(key: str, default: str) -> list[float]:
        return [float(v) for v in args.get(key, default).split(",")]

    common = dict(weak=float(args.get("deboli", 0)), false_weak=float(args.get("falsi", 0)), miss=float(args.get("persi", 0.1)),
                  color_noise=float(args.get("colore", 0.15)), shadow=float(args.get("ombra", 0)))
    print({k: v for k, v in common.items()}, "minuti", args.get("minuti", "30"))
    for m in (int(x) for x in args.get("partite", "1").split(",")):
        doc = json.load(gzip.open(folder / f"metrica{m}" / "analysis.json.gz"))
        for seed in range(1, int(args.get("semi", "1")) + 1):
            for tw, k, sp in itertools.product(floats("squadra", "0,0.3,0.6"), floats("kalman", "0"), floats("dividi", "0")):
                o = run(doc, float(args.get("minuti", "30")), seed, team_weight=tw, kalman=bool(k), split=bool(sp), **common)
                print(f"partita {m} seme {seed} | squadra {tw:g} kalman {int(k)} dividi {int(sp)}: tracce/min {o['per_min']:.0f}, vita mediana {o['life']:.1f} s"
                      f" (per rilevamento {o['life_w']:.0f} s), scambi {o['switch_min']:.1f}/min di cui tra avversari {o['cross']} su {o['switches']},"
                      f" tracciati {o['tracked']:.1%} dei visibili, squadra sbagliata {o['wrong_team']:.2%}, pezzi aggiunti {o['pieces']}", flush=True)


if __name__ == "__main__":
    main()
