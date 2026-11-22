"""Joining broken tracks (engine/trama_match/vision/relink.py) against the truth, on the three open Metrica matches
with the players made to look like a video pre-analysis (degrade_tracks.py: every new id belongs to a known player).

    engine/.venv/bin/python scripts/eval/metrica_matches.py /tmp/metrica
    engine/.venv/bin/python scripts/eval/relink.py /tmp/metrica [partite=1,2,3] [semi=2] [vista=tutto,22] [squadre=0.1] [incroci=0,0.3] [p.<nome>=valore ...]

- vista: "tutto" = every player seen (as degrade.ts), a number = only those within that many metres of the camera;
- incroci: chance that two players closer than 1.5 m are both lost and come back with new ids (degrade_tracks.py),
  per sample: the hard case, breaks in a crowd. 0 = breaks only at random (as degrade.ts);
- squadre: share of detections with a wrong or unknown shirt colour (the pipeline joins before deciding teams);
- p.<nome>=valore: a setting of relink.Params (e.g. p.max_cost=1.2). The rule of the house: tune on match 1,
  check on 2 and 3.
On a real pre-analysis (no truth: only how much is joined, nothing is written):
    engine/.venv/bin/python scripts/eval/relink.py file=<Dati/progetti/<gara>/cache/analysis/<video>.json.gz>

Printed: median track length before and after (over the tracks, and over the detections: the length of the track
each detection is in); joins made, right (same player: precision) and wrong (an identity
switch added each); true continuations (the next track of the same player starting within max_gap_s, without a
cut) recovered (recall); time, on the whole match.
"""

from __future__ import annotations

import gzip
import json
import statistics
import sys
import time
from collections import defaultdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "engine"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from degrade_tracks import degrade  # noqa: E402
from trama_match.vision import relink  # noqa: E402


def spans(samples) -> dict[int, tuple[float, float]]:
    out: dict[int, list[float]] = {}
    for s in samples:
        for o in s["objs"]:
            if o[0] in out:
                out[o[0]][1] = s["t"]
            else:
                out[o[0]] = [s["t"], s["t"]]
    return {k: (a, b) for k, (a, b) in out.items()}


def median_life(sp: dict[int, tuple[float, float]], fps: float) -> float:
    return statistics.median(b - a + 1 / fps for a, b in sp.values())


def weighted_life(samples, sp: dict[int, tuple[float, float]], fps: float) -> float:
    """Length of the track a detection belongs to, median over the detections (the many tiny pieces weigh less)."""
    return statistics.median(sp[o[0]][1] - sp[o[0]][0] + 1 / fps for s in samples for o in s["objs"])


def run(doc, seed: int, view, team_noise: float, cross: float, params: relink.Params) -> dict[str, float]:
    deg, truth = degrade(doc, seed, view_m=view, team_noise=team_noise, crossing=cross)
    fps = deg.get("fps", 5.0)
    before = spans(deg["samples"])
    w0 = weighted_life(deg["samples"], before, fps)
    # True continuations: consecutive tracks of the same player, the next one starting within max_gap_s.
    by_player: dict[int, list[int]] = defaultdict(list)
    for tid in before:
        by_player[truth[tid]].append(tid)
    true_pairs = set()
    for tids in by_player.values():
        tids.sort(key=lambda k: before[k][0])
        for a, b in zip(tids, tids[1:]):
            if 0 < before[b][0] - before[a][1] <= params.max_gap_s:
                true_pairs.add((a, b))
    t0 = time.monotonic()
    stats = relink.relink(deg["samples"], params)
    elapsed = time.monotonic() - t0
    links = stats["links"]
    right = sum(1 for a, b in links.items() if truth[a] == truth[b])
    after = spans(deg["samples"])
    return {"tracks": len(before), "life0": median_life(before, fps), "life1": median_life(after, fps),
            "w0": w0, "w1": weighted_life(deg["samples"], after, fps),
            "joins": len(links), "right": right, "wrong": len(links) - right, "true": len(true_pairs),
            "found": sum(1 for pair in true_pairs if links.get(pair[0]) == pair[1]), "s": elapsed}


def real(path: str, params: relink.Params) -> None:
    with gzip.open(path, "rt") as f:
        doc = json.load(f)
    if doc.get("relinked"):
        print(f"già ricollegata: {doc['relinked']}")
    samples = doc["samples"]
    fps = doc.get("fps", 5.0)
    before = spans(samples)
    tracks = relink._tracks(samples, params)
    on_pitch = {k: (relink._end(tr.objs, params, True) is not None, relink._end(tr.objs, params, False) is not None)
                for k, tr in tracks.items()}
    t0 = time.monotonic()
    stats = relink.relink(samples, params)
    elapsed = time.monotonic() - t0
    after = spans(samples)
    image = sum(1 for a, b in stats["links"].items() if not (on_pitch[a][0] and on_pitch[b][1]))
    gaps = sorted(before[b][0] - before[a][1] for a, b in stats["links"].items())
    print(f"{len(samples)} campioni; tracce {len(before)} → {len(after)}; durata mediana {median_life(before, fps):.1f} →"
          f" {median_life(after, fps):.1f} s (per rilevamento {weighted_life(samples, before, fps):.1f} →"
          f" {weighted_life(samples, after, fps):.1f} s); unioni {stats['joined']} (sull'immagine, senza metri: {image});"
          f" pausa mediana {statistics.median(gaps) if gaps else 0:.1f} s; tempo {elapsed:.1f} s")


def main() -> None:
    args = sys.argv[1:]
    if not args:
        sys.exit(__doc__)
    if args[0].startswith("file="):
        params = relink.Params()
        for kv in args[1:]:
            k, v = kv.split("=", 1)
            setattr(params, k[2:], float(v))
        real(args[0][5:], params)
        return
    opt = dict(a.split("=", 1) for a in args[1:])
    params = relink.Params()
    for k, v in opt.items():
        if k.startswith("p."):
            setattr(params, k[2:], float(v))
    matches = [int(x) for x in opt.get("partite", "1,2,3").split(",")]
    seeds = int(opt.get("semi", 2))
    views = [None if v == "tutto" else float(v) for v in opt.get("vista", "tutto,22").split(",")]
    noise = float(opt.get("squadre", 0.1))
    crossings = [float(c) for c in opt.get("incroci", "0,0.3").split(",")]
    for n in matches:
        with gzip.open(Path(args[0]) / f"metrica{n}" / "analysis.json.gz", "rt") as f:
            doc = json.load(f)
        for view, cross in [(v, c) for c in crossings for v in views]:
            rows = [run(doc, seed, view, noise, cross, params) for seed in range(1, seeds + 1)]
            tot = {k: sum(r[k] for r in rows) for k in rows[0]}
            label = ("tutto il campo" if view is None else f"inquadratura ±{view:g} m") + (f", incroci {cross:g}" if cross else "")
            print(f"partita {n}, {label} ({len(doc['samples'])} campioni, {seeds} semi):"
                  f" tracce {tot['tracks'] / seeds:.0f}, durata mediana {tot['life0'] / seeds:.1f} → {tot['life1'] / seeds:.1f} s"
                  f" (per rilevamento {tot['w0'] / seeds:.1f} → {tot['w1'] / seeds:.1f} s);"
                  f" unioni {tot['joins'] / seeds:.0f}, giuste {tot['right'] / max(tot['joins'], 1):.1%},"
                  f" scambi di identità aggiunti {tot['wrong'] / seeds:.0f};"
                  f" continuazioni vere ritrovate {tot['found'] / max(tot['true'], 1):.1%} di {tot['true'] / seeds:.0f};"
                  f" tempo {tot['s'] / seeds:.1f} s")


if __name__ == "__main__":
    main()
