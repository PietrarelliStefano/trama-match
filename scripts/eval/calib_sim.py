"""The calibration of the pre-analysis on a synthetic sequence with known truth, with and without the checks in time
(vision/calibtime.py). Promoted from scripts/eval/prototipi/visione/calib*.py. No models needed.

    engine/.venv/bin/python scripts/eval/calib_sim.py [secondi=60] [sigma=4] [senza_linee=10-16,34-40] [errati=0] [semi=1]

The scene: a camera that pans and zooms over a pitch with players (vision/synthetic.py); the keypoint network is
replaced by the true landmarks ± `sigma` px. `senza_linee`: stretches (seconds) where the painted lines cannot be
seen, so the calibration can only come from the keypoints; `errati`: every n-th answer of the keypoint network is
off by 40 px as a whole (0 = never).
Three runs of the whole pipeline on the same pictures: as before (no check), with `calib_check_neighbours`, and with
`calib_smooth` too. Printed: error in metres of the pitch in view (median of each frame: median, 90th percentile,
share of frames over 1 m and over 3 m), the same by source of the calibration, and how much a fixed point of the
pitch jumps from one sample to the next.
This is a clean synthetic picture: it says whether the checks do what they should, not how often a real video needs them.
"""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "engine"))
from trama_match.vision import pipeline, synthetic as sy  # noqa: E402

GRID = np.array([[x, y] for x in range(2, 104, 6) for y in range(2, 67, 6)], float)
NAMES = {"l": "linee", "k": "solo punti", "p": "portata dalla camera", "b": "a ritroso", "r": "sostituita"}


def measure(doc: dict, truth: list[sy.Frame]) -> str:
    per, by, jumps = [], {}, []
    prev = None
    for s, f in zip(doc["samples"], truth):
        if "H" not in s:
            prev = None
            continue
        H = np.array(s["H"]).reshape(3, 3)
        im = sy.project(f.G, GRID)
        v = (im[:, 0] > 0) & (im[:, 0] < sy.W) & (im[:, 1] > 0) & (im[:, 1] < sy.H)
        p = np.c_[im[v], np.ones(v.sum())] @ H.T
        off = p[:, :2] / p[:, 2:] - GRID[v]
        e = float(np.median(np.linalg.norm(off, axis=1)))
        per.append(e)
        by.setdefault(s.get("cs", "?"), []).append(e)
        here = dict(zip(map(tuple, GRID[v]), off))
        if prev is not None:
            jumps += [float(np.linalg.norm(here[k] - prev[k])) for k in here if k in prev]
        prev = here
    per = np.array(per)
    parts = [f"calibrati {len(per)}/{len(truth)}: errore m mediana {np.median(per):.2f} p90 {np.quantile(per, .9):.2f}, oltre 1 m {np.mean(per > 1):.1%}, oltre 3 m {np.mean(per > 3):.1%}"
             f" | salto di un punto fermo: mediana {np.median(jumps):.2f} p90 {np.quantile(jumps, .9):.2f} m"]
    parts.append("     per origine: " + "; ".join(f"{NAMES.get(k, k)} {len(v)} (mediana {np.median(v):.2f}, p90 {np.quantile(v, .9):.2f} m)" for k, v in sorted(by.items())))
    return "\n".join(parts)


def main() -> None:
    args = dict(a.split("=", 1) for a in sys.argv[1:] if "=" in a)
    seconds, sigma = float(args.get("secondi", 60)), float(args.get("sigma", 4))
    no_lines = tuple(tuple(float(v) for v in part.split("-")) for part in args.get("senza_linee", "10-16,34-40").split(",") if part)
    bad = int(args.get("errati", 0))
    for seed in range(1, int(args.get("semi", 1)) + 1):
        scene = sy.Scene(seed=2 + seed, no_lines=no_lines)
        truth = list(scene.frames(int(seconds * scene.fps), images=False))
        print(f"seme {seed}: {seconds:g} s, punti ± {sigma:g} px, senza linee {no_lines or 'mai'}, risposte errate ogni {bad or 'mai'}")
        for label, options in (("com'era        ", {"calib_check_neighbours": False}),
                               ("controllo vicini", {"calib_check_neighbours": True}),
                               ("+ levigatura   ", {"calib_check_neighbours": True, "calib_smooth": True})):
            det, pit = sy.FakeDetector(r=np.random.default_rng(seed)), sy.FakePitch(sigma=sigma, bad_every=bad, r=np.random.default_rng(seed))
            pipeline.read_frames = sy.reader(scene, det, pit, seconds)
            doc = pipeline.analyze(Path("sintetico"), pipeline.Models(det, pit), fps=scene.fps, duration=seconds,
                                   options={**options, "smooth_positions": False, "ball_estimate": False})
            checked = doc.get("calibration_checked")
            print(f"  {label} {measure(doc, truth)}" + (f"\n     controllati {checked['judged']}, sostituiti {checked['replaced']}" if checked else ""), flush=True)


if __name__ == "__main__":
    main()
