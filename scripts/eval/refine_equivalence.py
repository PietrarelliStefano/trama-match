"""Old numeric fit against the new analytic one (vision/lines.refine), on synthetic frames with known truth.

    engine/.venv/bin/python scripts/eval/refine_equivalence.py [casi=300]

Three uses, as in the program: (a) from the previous sample's calibration (one pass, a few px off: every sample
of the pre-analysis); (b) from the keypoints (two passes, anchored on them; keypoints 3 px off); (c) from a
calibration some metres off without anchors (two passes: vision/ground.py). For each: alignment score, error in
metres on the pitch in view (median of the frame), how far the two answers are from each other, time.
No models needed. A synthetic frame is much cleaner than TV: this says the two fits behave the same, not how good they are.
"""

from __future__ import annotations

import sys
import time
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "engine"))
from trama_match.vision import lines, synthetic as sy  # noqa: E402
from trama_match.vision.pitch import VERTICES, PitchKeypoints, calibrate  # noqa: E402

GRID = np.array([[x, y] for x in range(2, 104, 6) for y in range(2, 67, 6)], float)


def case(r: np.random.Generator, use: str, seed: int):
    G = sy.camera_G(r.uniform(-28, 28), r.uniform(0.9, 2.2), r.uniform(15, 24))
    img = sy.render(G, np.c_[r.uniform(5, 100, 22), r.uniform(3, 65, 22)], seed)
    region = lines.pitch_region(img)
    mask = lines.line_mask(img, region)
    anchors, passes = None, 2
    if use == "b":
        xy = sy.project(G, VERTICES.astype(float))
        vis = (xy[:, 0] > 5) & (xy[:, 0] < sy.W - 5) & (xy[:, 1] > 5) & (xy[:, 1] < sy.H - 5)
        kp = PitchKeypoints(xy=(xy + r.normal(0, 3, xy.shape)).astype(np.float32), conf=np.where(vis, 0.9, 0.05).astype(np.float32), score=0.9)
        found = calibrate(kp)
        if found is None:
            return None
        start, anchors = found.H, (VERTICES[vis], kp.xy[vis])
    else:
        px = 4 if use == "a" else 12
        passes = 1 if use == "a" else 2
        P = np.array([[1 + r.normal(0, .003), r.normal(0, .003), r.normal(0, px)], [r.normal(0, .003), 1 + r.normal(0, .003), r.normal(0, px)], [0, 0, 1.0]])
        start = np.linalg.inv(P @ G)
        start /= start[2, 2]
    im = sy.project(G, GRID)
    v = (im[:, 0] > 0) & (im[:, 0] < sy.W) & (im[:, 1] > 0) & (im[:, 1] < sy.H)

    def on_pitch(Hm):
        p = np.c_[im[v], np.ones(v.sum())] @ Hm.T
        return p[:, :2] / p[:, 2:]

    out = []
    for flag in (False, True):
        best = 1e9
        for _ in range(2):
            t = time.perf_counter()
            res = lines.refine(start, img, anchors, mask, passes=passes, region=region, analytic=flag)
            best = min(best, time.perf_counter() - t)
        if res is None:
            return None
        out.append((res[1], float(np.median(np.linalg.norm(on_pitch(res[0]) - GRID[v], axis=1))), best * 1000, on_pitch(res[0])))
    return out[0][:3], out[1][:3], float(np.median(np.linalg.norm(out[0][3] - out[1][3], axis=1)))


def main() -> None:
    n = next((int(a.split("=")[1]) for a in sys.argv[1:] if a.startswith("casi=")), 300)
    names = {"a": "(a) dal campione precedente, 1 passata", "b": "(b) dai punti del campo, 2 passate", "c": "(c) da qualche metro, senza punti, 2 passate"}
    for use in "abc":
        r = np.random.default_rng(7)
        rows = [x for x in (case(r, use, k) for k in range(n)) if x is not None]
        num = np.array([x[0] for x in rows])
        ana = np.array([x[1] for x in rows])
        gap = np.array([x[2] for x in rows])
        worse, better = int(np.sum(ana[:, 1] > num[:, 1] + 0.3)), int(np.sum(num[:, 1] > ana[:, 1] + 0.3))
        print(f"{names[use]}: {len(rows)} casi\n"
              f"  allineamento medio: numerico {num[:, 0].mean():.3f}, analitico {ana[:, 0].mean():.3f} (differenza mediana {np.median(abs(num[:, 0] - ana[:, 0])):.3f}, massima {abs(num[:, 0] - ana[:, 0]).max():.3f})\n"
              f"  errore in metri (mediana del fotogramma): numerico mediana {np.median(num[:, 1]):.3f} p90 {np.quantile(num[:, 1], .9):.3f} >1 m {np.mean(num[:, 1] > 1):.1%}"
              f" | analitico mediana {np.median(ana[:, 1]):.3f} p90 {np.quantile(ana[:, 1], .9):.3f} >1 m {np.mean(ana[:, 1] > 1):.1%}\n"
              f"  distanza tra le due risposte: mediana {np.median(gap):.3f} m, p90 {np.quantile(gap, .9):.3f} m; analitico peggiore di oltre 0,3 m in {worse} casi, migliore in {better}\n"
              f"  tempo: numerico {np.median(num[:, 2]):.1f} ms, analitico {np.median(ana[:, 2]):.1f} ms ({np.median(num[:, 2]) / np.median(ana[:, 2]):.1f}×)", flush=True)


if __name__ == "__main__":
    main()
