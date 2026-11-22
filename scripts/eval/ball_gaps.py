"""How wrong is the estimated ball position (`ball_est`, pipeline._estimate_ball) by length of the gap, on the open
Metrica matches: the ball is hidden for stretches of random length and the straight line between the two sightings is
compared with where it really was.

    engine/.venv/bin/python scripts/eval/metrica_matches.py /tmp/metrica
    engine/.venv/bin/python scripts/eval/ball_gaps.py /tmp/metrica [partite=1,2,3] [seme=1] [rumore=1.0]

`rumore`: metres of error (uniform, each way) added to the sightings, as a video gives them.
Printed for each gap length (seconds between the two sightings): how many, the error of the estimate in metres
(median, 90th percentile) and the share within 2 m: this is how `ball_estimate_max_gap_s` was chosen.
"""

from __future__ import annotations

import copy
import gzip
import json
import random
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "engine"))
from trama_match.vision import pipeline  # noqa: E402


def main() -> None:
    args = dict(a.split("=", 1) for a in sys.argv[2:] if "=" in a)
    noise = float(args.get("rumore", 1.0))
    for m in (int(x) for x in args.get("partite", "1,2,3").split(",")):
        doc = json.load(gzip.open(Path(sys.argv[1]) / f"metrica{m}" / "analysis.json.gz"))
        r = random.Random(int(args.get("seme", 1)))
        samples = copy.deepcopy(doc["samples"])
        truth = [s["ball"][3] if s["ball"] and s["ball"][3] else None for s in samples]
        hidden = [False] * len(samples)
        i = 0
        while i < len(samples):
            if r.random() < 0.08:
                n = r.randint(1, 12)
                for j in range(i, min(len(samples), i + n)):
                    hidden[j] = True
                i += n + 1
            else:
                i += 1
        for s, h in zip(samples, hidden):
            if h:
                s["ball"] = None
            elif s["ball"] and s["ball"][3]:
                s["ball"][3] = [s["ball"][3][0] + (r.random() - 0.5) * 2 * noise, s["ball"][3][1] + (r.random() - 0.5) * 2 * noise]
        pipeline._estimate_ball(samples, 10.0)
        by: dict[float, list[float]] = {}
        k = 0
        while k < len(samples):
            if "ball_est" not in samples[k]:
                k += 1
                continue
            j = k
            while j < len(samples) and "ball_est" in samples[j]:
                j += 1
            gap = round(samples[j]["t"] - samples[k - 1]["t"], 1)
            for q in range(k, j):
                if truth[q]:
                    by.setdefault(gap, []).append(float(np.hypot(samples[q]["ball_est"][0] - truth[q][0], samples[q]["ball_est"][1] - truth[q][1])))
            k = j
        print(f"partita {m} (rumore ±{noise:g} m):")
        for gap in sorted(by):
            e = np.array(by[gap])
            if gap <= 2.6:
                print(f"   buco {gap:.1f} s: {len(e):5d} stime, errore mediana {np.median(e):.2f} m, p90 {np.quantile(e, .9):.2f} m, entro 2 m {np.mean(e <= 2):.0%}")


if __name__ == "__main__":
    main()
