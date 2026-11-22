"""Goalkeepers' team and role in both halves of a whole-match video (pipeline._keepers_and_assistants), on the
three open Metrica matches, with the players made to look like a video pre-analysis (degrade_tracks.py).

    engine/.venv/bin/python scripts/eval/metrica_matches.py /tmp/metrica
    engine/.venv/bin/python scripts/eval/keepers.py /tmp/metrica [partite=1,2,3] [semi=3] [vista=tutto,22] [pausa=10]

- vista: "tutto" = every player seen, a number = only those within that many metres of the camera (degrade_tracks.py);
- pausa: seconds between the two halves in the video (metrica_matches.py leaves 10; 0 = the break cut out);
- also printed: where the change of ends is found, against the real start of the 2nd half.

What the pipeline sees: the outfield players' tracks with their team (the shirt colour), the goalkeepers' tracks
with "neither team" (-1). For every goalkeeper track with enough positions in a penalty area (the ones the pipeline
can call goalkeepers), is it called a goalkeeper, and of the right team? Counted per half and, apart, in the
10 minutes either side of half time (where a window around the track takes in the other half too).
The goalkeepers are the players of each team most often in a penalty area (Metrica's CSV does not mark them).
"""

from __future__ import annotations

import gzip
import json
import sys
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "engine"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from degrade_tracks import degrade  # noqa: E402
from trama_match.vision import pipeline  # noqa: E402
from trama_match.vision.pitch import LENGTH, PENALTY_L, PENALTY_W, WIDTH  # noqa: E402


def in_box(p) -> bool:
    return (WIDTH - PENALTY_W) / 2 <= p[1] <= (WIDTH + PENALTY_W) / 2 and (p[0] <= PENALTY_L or p[0] >= LENGTH - PENALTY_L)


def keepers_of(doc) -> dict[int, int]:
    """{real track: team} of the two goalkeepers."""
    share: dict[int, list[int]] = defaultdict(lambda: [0, 0])
    team: dict[int, int] = {}
    for s in doc["samples"]:
        for o in s["objs"]:
            if o[7]:
                share[o[0]][0] += in_box(o[7])
                share[o[0]][1] += 1
                team[o[0]] = o[2]
    out = {}
    for k in (0, 1):
        best = max((tid for tid in share if team[tid] == k), key=lambda tid: share[tid][0] / max(1, share[tid][1]))
        out[best] = k
    return out


def change_found(doc) -> float:
    import numpy as np
    pts: dict[int, list] = {0: [], 1: []}
    for s in doc["samples"]:
        for o in s["objs"]:
            if o[7] and o[1] == 0 and o[2] in (0, 1):
                pts[o[2]].append((s["t"], o[7][0]))
    found = pipeline._change_of_ends({k: np.array([p[0] for p in v]) for k, v in pts.items()},
                                     {k: np.array([p[1] for p in v]) for k, v in pts.items()})
    return float("nan") if found is None else found


def run(doc, second_half: float, seed: int, view: float | None) -> dict[str, list[int]]:
    keepers = keepers_of(doc)
    deg, truth = degrade(doc, seed, view_m=view)
    label: dict[int, int] = {}
    for s in deg["samples"]:
        for o in s["objs"]:
            real = truth[o[0]]
            label[o[0]] = -1 if real in keepers else o[2]
            o[2] = label[o[0]]
            o[1] = 0
    found = pipeline._keepers_and_assistants(deg["samples"], label)
    when: dict[int, list[float]] = defaultdict(list)
    pts: dict[int, list] = defaultdict(list)
    for s in deg["samples"]:
        for o in s["objs"]:
            if o[7] and truth[o[0]] in keepers:
                when[o[0]].append(s["t"])
                pts[o[0]].append(o[7])
    res: dict[str, list[int]] = defaultdict(lambda: [0, 0, 0])   # eligible, right, wrong team
    for tid, ps in pts.items():
        if len(ps) < 5 or sum(map(in_box, ps)) / len(ps) < pipeline.KEEPER_SHARE:
            continue
        t = sum(when[tid]) / len(when[tid])
        groups = ["1° tempo" if t < second_half else "2° tempo"]
        if abs(t - second_half) <= 600:
            groups.append("±10 min dall'intervallo")
        for g in groups + ["totale"]:
            res[g][0] += 1
            if tid in found and label[tid] == keepers[truth[tid]]:
                res[g][1] += 1
            elif tid in found:
                res[g][2] += 1
    return res


def main() -> None:
    args = sys.argv[1:]
    if not args:
        sys.exit(__doc__)
    opt = dict(a.split("=", 1) for a in args[1:])
    matches = [int(x) for x in opt.get("partite", "1,2,3").split(",")]
    seeds = int(opt.get("semi", 3))
    views = [None if v == "tutto" else float(v) for v in opt.get("vista", "tutto,22").split(",")]
    for n in matches:
        folder = Path(args[0]) / f"metrica{n}"
        with gzip.open(folder / "analysis.json.gz", "rt") as f:
            doc = json.load(f)
        second = json.loads((folder / "events.json").read_text())["second_half"]
        if "pausa" in opt:
            shift = 10.0 - float(opt["pausa"]) - 0.2   # metrica_matches.py: 2nd half from the end of the 1st + 10 s
            for s in doc["samples"]:
                if s["t"] >= second:
                    s["t"] = round(s["t"] - shift, 2)
            second -= shift
        whole = [o for s in doc["samples"] for o in s["objs"]]
        print(f"partita {n}: cambio di campo trovato a {change_found(doc):.1f} s, 2° tempo da {second:.1f} s ({len(whole)} posizioni)")
        for view in views:
            total: dict[str, list[int]] = defaultdict(lambda: [0, 0, 0])
            for seed in range(1, seeds + 1):
                for g, v in run(doc, second, seed, view).items():
                    total[g] = [a + b for a, b in zip(total[g], v)]
            label = "tutto il campo" if view is None else f"inquadratura ±{view:g} m"
            print(f"partita {n}, {label}:")
            for g in ("1° tempo", "2° tempo", "±10 min dall'intervallo", "totale"):
                e, ok, bad = total[g]
                print(f"  {g:26s} tracce portiere {e:4d}  giuste {ok / max(e, 1):6.1%}  squadra sbagliata {bad / max(e, 1):6.1%}  non riconosciute {(e - ok - bad) / max(e, 1):6.1%}")


if __name__ == "__main__":
    main()
