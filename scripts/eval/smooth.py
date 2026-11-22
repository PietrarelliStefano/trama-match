"""Smoothed positions (engine/trama_match/vision/smooth.py) against the truth, on the open Metrica matches made to
look like a video pre-analysis (degrade_tracks.py), after joining the tracks as the pipeline does (relink.py).

    engine/.venv/bin/python scripts/eval/metrica_matches.py /tmp/metrica
    engine/.venv/bin/python scripts/eval/smooth.py /tmp/metrica [partite=1,2,3] [semi=1] [vista=tutto|22] [incroci=0]
        [accel=3] [noise=0.8] [gate=nessuno|3.5] [ogni=3]

Printed for each match:
- position error (RMSE, median, 99th percentile) raw → smoothed, and on the joined tracks only around their joins;
- speed error (RMSE, m/s) against the true speed: two samples 0.2 s apart; the straight line on ±1 s as the app
  does (proposals.playerSpeeds) on the raw positions and on the smoothed ones (is smoothing twice worse?); the
  filter's own speed;
- distance covered / true distance, raw and smoothed;
- time for the whole match.
The rule of the house: tune on match 1, check on 2 and 3. `ogni`: speeds are measured on one detection in N.
"""

from __future__ import annotations

import copy
import gzip
import json
import math
import sys
import time
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "engine"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from degrade_tracks import degrade  # noqa: E402
from trama_match.vision import relink, smooth  # noqa: E402


def line_speed(ts: np.ndarray, xy: np.ndarray, k: int, half: float = 1.0) -> float | None:
    """proposals.playerSpeeds: slope of the least-squares line through the points within ±half s."""
    lo, hi = np.searchsorted(ts, ts[k] - half), np.searchsorted(ts, ts[k] + half, side="right")
    if hi - lo < 4 or ts[hi - 1] - ts[lo] < 0.7:
        return None
    t = ts[lo:hi] - ts[lo:hi].mean()
    den = float(t @ t)
    return math.hypot(float(t @ xy[lo:hi, 0]) / den, float(t @ xy[lo:hi, 1]) / den)


def run(folder: Path, match: int, seed: int, p: smooth.Params, view: float | None, crossing: float, every: int) -> str:
    doc = json.load(gzip.open(folder / f"metrica{match}" / "analysis.json.gz"))
    T = [s["t"] for s in doc["samples"]]
    clean = {(i, o[0]): o[7] for i, s in enumerate(doc["samples"]) for o in s["objs"] if o[7]}
    kw = dict(view_m=view, team_noise=0.1, crossing=crossing)
    deg, truth = degrade(copy.deepcopy(doc), seed, **kw)
    before = [[o[0] for o in s["objs"]] for s in deg["samples"]]
    relink.relink(deg["samples"])
    started = time.perf_counter()
    stats = smooth.apply(deg["samples"], p)
    elapsed = time.perf_counter() - started
    tracks: dict[int, list] = {}
    for i, (s, ids) in enumerate(zip(deg["samples"], before)):
        for o, old in zip(s["objs"], ids):
            real = truth[old]
            if o[7] is None or (i, real) not in clean:
                continue
            tracks.setdefault(o[0], []).append((i, s["t"], smooth.raw_position(o), o[7], clean[(i, real)], real, old))

    def true_speed(i: int, real: int) -> float | None:
        a, b = clean.get((i - 2, real)), clean.get((i + 2, real))
        if a is None or b is None or i + 2 >= len(T) or T[i + 2] - T[i - 2] > 1.0:
            return None
        return math.hypot(b[0] - a[0], b[1] - a[1]) / (T[i + 2] - T[i - 2])

    e_raw, e_s, e_join_raw, e_join_s = [], [], [], []
    v_fd, v_line_raw, v_line_s, v_rts = [], [], [], []
    slow = {"raw": [0, 0], "s": [0, 0]}
    d_raw = d_s = d_true = 0.0
    count = 0
    for pts in tracks.values():
        if len(pts) < 5:
            continue
        ts = np.array([q[1] for q in pts])
        z, sm, g = (np.array([q[j] for q in pts], float) for j in (2, 3, 4))
        er, es = np.linalg.norm(z - g, axis=1), np.linalg.norm(sm - g, axis=1)
        e_raw += list(er)
        e_s += list(es)
        same = np.array([pts[k][5] == pts[k + 1][5] for k in range(len(pts) - 1)])
        joined = np.array([pts[k][6] != pts[k + 1][6] for k in range(len(pts) - 1)])
        for k in np.where(joined)[0]:   # around every join: the samples within 1 s on both sides
            near = np.abs(ts - ts[k]) <= 1.0
            e_join_raw += list(er[near])
            e_join_s += list(es[near])
        ok = (np.diff(ts) < 0.5) & same
        d_raw += float(np.linalg.norm(np.diff(z, axis=0), axis=1)[ok].sum())
        d_s += float(np.linalg.norm(np.diff(sm, axis=0), axis=1)[ok].sum())
        d_true += float(np.linalg.norm(np.diff(g, axis=0), axis=1)[ok].sum())
        _, vel = smooth.rts(ts, z, p)
        for k, q in enumerate(pts):
            count += 1
            if count % every:
                continue
            sp = true_speed(q[0], q[5])
            if sp is None:
                continue
            v_rts.append(math.hypot(*vel[k]) - sp)
            if k and ts[k] - ts[k - 1] < 0.3:
                v_fd.append(float(np.linalg.norm(z[k] - z[k - 1])) / (ts[k] - ts[k - 1]) - sp)
            a, b = line_speed(ts, z, k), line_speed(ts, sm, k)
            if a is not None and b is not None:
                v_line_raw.append(a - sp)
                v_line_s.append(b - sp)
                if sp < 1.5:   # a player standing or walking: is he read as slow?
                    slow["raw"][0] += a < 1.5
                    slow["raw"][1] += 1
                    slow["s"][0] += b < 1.5
                    slow["s"][1] += 1

    def rm(a) -> float:
        return float(np.sqrt(np.mean(np.square(a)))) if len(a) else float("nan")

    def three(a) -> str:
        return f"{rm(a):.2f} / {np.median(a):.2f} / {np.quantile(a, .99):.2f}"

    return (f"partita {match} seme {seed}: posizione m (RMSE / mediana / p99) grezza {three(e_raw)} → levigata {three(e_s)}"
            f" | attorno alle unioni ({len(e_join_raw)}): {rm(e_join_raw):.2f} → {rm(e_join_s):.2f}\n"
            f"   velocità RMSE m/s: due campioni {rm(v_fd):.2f}; retta ±1 s sul grezzo {rm(v_line_raw):.2f}, sul levigato {rm(v_line_s):.2f}; del filtro {rm(v_rts):.2f}"
            f" | scarto medio retta: grezzo {np.mean(v_line_raw):+.2f}, levigato {np.mean(v_line_s):+.2f}"
            f" | lenti (<1,5 m/s) riconosciuti: grezzo {slow['raw'][0] / max(1, slow['raw'][1]):.0%}, levigato {slow['s'][0] / max(1, slow['s'][1]):.0%}\n"
            f"   distanza percorsa / vera: grezza {d_raw / d_true:.2f}, levigata {d_s / d_true:.2f} | {stats['positions']} posizioni in {elapsed:.1f} s")


def main() -> None:
    args = dict(a.split("=", 1) for a in sys.argv[2:] if "=" in a)
    folder = Path(sys.argv[1])
    gate = args.get("gate", "nessuno")
    base = smooth.Params()
    p = smooth.Params(accel=float(args.get("accel", base.accel)), noise=float(args.get("noise", base.noise)),
                      gate=None if gate == "nessuno" else float(gate))
    view = None if args.get("vista", "tutto") == "tutto" else float(args["vista"])
    print(f"accel {p.accel} noise {p.noise} gate {p.gate} vista {view or 'tutto'} incroci {args.get('incroci', '0')}")
    for m in (int(x) for x in args.get("partite", "1,2,3").split(",")):
        for seed in range(1, int(args.get("semi", "1")) + 1):
            print(run(folder, m, seed, p, view, float(args.get("incroci", "0")), int(args.get("ogni", "3"))), flush=True)


if __name__ == "__main__":
    main()
