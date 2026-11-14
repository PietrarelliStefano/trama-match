"""Makes the players of clean tracking (Metrica, after external/convert.py) look like a video pre-analysis, and
keeps the truth: which real player every new track id belongs to. Used by scripts/eval/relink.py and keepers.py.

The players' part of scripts/eval/degrade.ts (same settings, own random numbers), plus what a broadcast camera
does and degrade.ts leaves out:
- a player in ten is not seen (half one sample at a time, half for a second or two), positions are off by about a
  metre (a drift shared by the whole picture and a jitter of each), now and then by 3-10 m (a wrong box);
- a track gets a new id at a sample with chance `new_track` (median life 2.6 s at 0.05, as on Frosinone-Sassuolo);
- `view_m`: only the players within this many metres (along the pitch) of the camera, which follows the ball, are
  seen at all (a wide shot shows about 40-50 m). None = everybody, as degrade.ts;
- as the real tracker (track.py, max_age 1.5 s), a player unseen for more than `max_age` s comes back with a new id;
- `team_noise`: share of detections whose team is wrong or unknown (the shirt colour of one frame);
- `crossing`: two players closer than 1.5 m (a crossing, a duel) are both lost with this chance per sample, for
  0.2-1.2 s, and come back with new ids: the hard case, where breaks happen in a crowd and not at random.

Deterministic for a seed.
"""

from __future__ import annotations

import math
import random
from typing import Any


def degrade(doc: dict[str, Any], seed: int, *, unseen: float = 0.1, new_track: float = 0.05, drift_m: float = 1.0,
            jitter_m: float = 1.0, jump: float = 0.003, view_m: float | None = None, max_age: float = 1.5,
            team_noise: float = 0.0, crossing: float = 0.0) -> tuple[dict[str, Any], dict[int, int]]:
    """Returns (degraded document, {new track id: real track id})."""
    r = random.Random(seed)
    ids: dict[int, int] = {}
    last_seen: dict[int, float] = {}
    truth: dict[int, int] = {}
    occluded: dict[int, int] = {}
    fresh: set[int] = set()
    next_id = 100_000
    dx = dy = 0.0
    cam: float | None = None
    out = []
    prev_t = None
    for s in doc["samples"]:
        t = s["t"]
        if prev_t is None or t - prev_t > 1.0:
            cam = None   # half time
        prev_t = t
        dx = 0.97 * dx + (r.random() - 0.5) * 0.6 * drift_m
        dy = 0.97 * dy + (r.random() - 0.5) * 0.6 * drift_m
        ball = s.get("ball")
        if ball and ball[3]:
            bx = ball[3][0]
            cam = bx if cam is None else 0.9 * cam + 0.1 * bx   # the camera follows the ball with a lag
        if crossing:
            seen = [o for o in s["objs"] if o[7] is not None and occluded.get(o[0], 0) <= 0]
            for a in range(len(seen)):
                for b in range(a + 1, len(seen)):
                    pa, pb = seen[a][7], seen[b][7]
                    if abs(pa[0] - pb[0]) < 1.5 and math.hypot(pa[0] - pb[0], pa[1] - pb[1]) < 1.5 and r.random() < crossing:
                        for o in (seen[a], seen[b]):
                            occluded[o[0]] = 1 + int(r.random() * 6)
                            fresh.add(o[0])
        objs = []
        for o in s["objs"]:
            real = o[0]
            if view_m is not None and o[7] is not None and cam is not None:
                centre = min(105 - view_m, max(view_m, cam))
                if abs(o[7][0] - centre) > view_m:
                    continue
            left = occluded.get(real, 0)
            if left > 0:
                occluded[real] = left - 1
                continue
            if r.random() < unseen / 2:
                continue
            if r.random() < unseen / 2 / 7:
                occluded[real] = 4 + int(r.random() * 6)
                continue
            if real not in ids or r.random() < new_track or t - last_seen.get(real, -1e9) > max_age or real in fresh:
                fresh.discard(real)
                ids[real] = next_id
                truth[next_id] = real
                next_id += 1
            last_seen[real] = t
            pos = o[7]
            if pos is not None:
                pos = [pos[0] + dx + (r.random() - 0.5) * 2 * jitter_m, pos[1] + dy + (r.random() - 0.5) * 2 * jitter_m]
                if r.random() < jump:
                    far, angle = 3 + r.random() * 7, r.random() * 2 * math.pi
                    pos = [pos[0] + math.cos(angle) * far, pos[1] + math.sin(angle) * far]
                pos = [round(pos[0], 2), round(pos[1], 2)]
            team = o[2]
            if team_noise and team in (0, 1) and r.random() < team_noise:
                team = -1 if r.random() < 0.5 else 1 - team
            objs.append([ids[real], o[1], team, *o[3:7], pos])
        out.append({**s, "objs": objs})
    return {**doc, "samples": out}, truth
