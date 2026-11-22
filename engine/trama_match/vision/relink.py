"""Joins the broken tracks of a pre-analysis: a track that ends and one that starts shortly after, where the
same player could have run, become one track.

The tracker (track.py) loses a player after 1.5 s without a match, and an occlusion, a wrong box or a jerk of
the camera gives him a new id: tracks last a few seconds. Here, after the whole video is read:
- candidates: a track ending and another starting within `max_gap_s`, never across a camera cut or a replay,
  never overlapping in time, with compatible team (a decided team only joins the same team; a referee only a
  referee) and similar box size;
- on the pitch (both ends with a position in metres): the distance must be within reach at `max_speed`, and the
  cost is how far each end lands from where the other one's motion would have taken it, relative to the
  noise of the positions and how much a player can change course in the gap;
- without a position (no calibration): the feet in the picture, after the camera moved as the other players
  seen at both instants did, within a few body heights; only over short gaps and at a higher cost;
- conflicts are resolved for all the ends and starts at once (Hungarian assignment on each group of tracks that
  compete for each other), not first come first served.

The joined track takes the id of its first piece. Works on the pipeline's samples (before the teams are
decided, the votes are the shirt colours of each detection) and on a saved analysis (`relink_document`).
"""

from __future__ import annotations

import bisect
import math
from collections import Counter
from dataclasses import dataclass, field
from typing import Any

import numpy as np
from scipy.optimize import linear_sum_assignment

VERSION = 1
REPLAY = "replay"
REFEREE_KIND = 2
KEEPER_KIND = 1
ASPECT = 16 / 9   # analysis frames are 16:9: x is normalised on the width, y on the height


@dataclass
class Params:
    max_gap_s: float = 2.5      # longest gap between the end of a track and the start of the next
    max_speed: float = 9.0      # m/s: a player cannot have covered more than this (plus the margin) in the gap
    margin_m: float = 2.0       # position noise allowed on top of the running distance
    noise_m: float = 2.0        # typical error of an end position (calibration, box)
    turn_ms: float = 2.0        # m/s: how much the velocity can change across the gap
    max_cost: float = 1.5       # residual / (noise_m + turn_ms · gap) above this: not the same player
    reward: float = 3.0         # gain of a join in the assignment (cost − reward is minimised)
    ambiguity: float = 0.5      # a join is dropped when another one for the same end or start costs at most this share more
    end_s: float = 0.6          # positions averaged at each end (s)
    velocity_s: float = 1.2     # positions used for the velocity at each end (s)
    size_ratio: float = 1.6     # box heights at the two ends may differ by this factor at most
    image_gap_s: float = 1.0    # longest gap for a join in the picture (no positions in metres)
    image_margin_h: float = 0.6  # body heights allowed on top of ...
    image_speed_h: float = 3.0   # ... body heights per second
    image_penalty: float = 1.5   # picture joins cost this much more than joins on the pitch
    team_share: float = 0.7     # share of a track's shirt votes for its team to count as decided
    referee_share: float = 0.5  # share of referee detections for a track to be a referee


@dataclass
class _Track:
    id: int
    first: int                      # sample index
    last: int
    objs: list[tuple[int, float, list[Any]]] = field(default_factory=list)   # (sample index, t, obj)
    team: int | None = None
    referee: bool = False

    @property
    def t0(self) -> float:
        return self.objs[0][1]

    @property
    def t1(self) -> float:
        return self.objs[-1][1]


def _tracks(samples: list[dict[str, Any]], p: Params) -> dict[int, _Track]:
    tracks: dict[int, _Track] = {}
    for i, s in enumerate(samples):
        t = float(s.get("t", i))
        for obj in s.get("objs", ()):
            tid = obj[0]
            if not tid:
                continue
            tr = tracks.get(tid)
            if tr is None:
                tr = tracks[tid] = _Track(tid, i, i)
            tr.last = i
            tr.objs.append((i, t, obj))
    for tr in tracks.values():
        votes = Counter(o[2] for _, _, o in tr.objs if o[2] in (0, 1))
        n_votes = sum(votes.values())
        if n_votes:
            team, n = votes.most_common(1)[0]
            if n >= p.team_share * n_votes and (n_votes >= 2 or len(tr.objs) == 1):
                tr.team = team
        refs = sum(1 for _, _, o in tr.objs if o[1] == REFEREE_KIND or o[2] == -3)
        tr.referee = refs >= p.referee_share * len(tr.objs)
    return tracks


def _end(objs: list[tuple[int, float, list[Any]]], p: Params, at_end: bool):
    """(time, x, y, vx, vy) from the positions near one end of a track, or None without positions."""
    seq = objs[::-1] if at_end else objs
    edge = seq[0][1]
    pts = []
    for _, t, o in seq:
        if abs(t - edge) > p.velocity_s:
            break
        if o[7] is not None:
            pts.append((t, o[7][0], o[7][1]))
    near = [q for q in pts if abs(q[0] - edge) <= p.end_s]
    if not near:
        return None
    n = len(near)
    t_mean = sum(q[0] for q in near) / n
    x, y = sum(q[1] for q in near) / n, sum(q[2] for q in near) / n
    vx = vy = 0.0
    ts = [q[0] for q in pts]
    if max(ts) - min(ts) >= 0.4:
        m = len(pts)
        tm, xm, ym = sum(ts) / m, sum(q[1] for q in pts) / m, sum(q[2] for q in pts) / m
        var = sum((t - tm) ** 2 for t in ts)
        vx = sum((q[0] - tm) * (q[1] - xm) for q in pts) / var
        vy = sum((q[0] - tm) * (q[2] - ym) for q in pts) / var
        speed = math.hypot(vx, vy)
        if speed > p.max_speed:
            vx, vy = vx * p.max_speed / speed, vy * p.max_speed / speed
    return t_mean, x, y, vx, vy


def _height(objs: list[tuple[int, float, list[Any]]], at_end: bool) -> float:
    seq = objs[::-1][:3] if at_end else objs[:3]
    hs = sorted(o[6] - o[4] for _, _, o in seq)
    return hs[len(hs) // 2] if hs else 0.0


def _feet(obj: list[Any]) -> tuple[float, float]:
    return (obj[3] + obj[5]) / 2 * ASPECT, obj[6]


def _compatible(a: _Track, b: _Track) -> bool:
    if a.referee != b.referee:
        return False
    return a.team is None or b.team is None or a.team == b.team


def _pan(samples: list[dict[str, Any]], i: int, j: int, skip: set[int]) -> tuple[float, float]:
    """How the picture moved from sample i to j: median shift of the feet of the tracks seen in both."""
    before = {o[0]: _feet(o) for o in samples[i]["objs"] if o[0] and o[0] not in skip}
    shifts = [(_feet(o)[0] - before[o[0]][0], _feet(o)[1] - before[o[0]][1])
              for o in samples[j]["objs"] if o[0] in before]
    if not shifts:
        return 0.0, 0.0
    arr = np.array(shifts)
    return float(np.median(arr[:, 0])), float(np.median(arr[:, 1]))


def candidates(samples: list[dict[str, Any]], tracks: dict[int, _Track], p: Params) -> list[tuple[int, int, float]]:
    """(ending track, starting track, cost) of every possible join."""
    breaks = np.cumsum([1 if s.get("cut") or s.get("shot") == REPLAY else 0 for s in samples]).tolist()
    starts = sorted(tracks.values(), key=lambda tr: tr.t0)
    start_t = [tr.t0 for tr in starts]
    head = {tr.id: (_end(tr.objs, p, False), _height(tr.objs, False)) for tr in starts}
    out = []
    for a in tracks.values():
        lo = bisect.bisect_right(start_t, a.t1)
        hi = bisect.bisect_right(start_t, a.t1 + p.max_gap_s)
        if lo == hi:
            continue
        ea, ha = _end(a.objs, p, True), _height(a.objs, True)
        for b in starts[lo:hi]:
            if b.first <= a.last or breaks[b.first] != breaks[a.last] or not _compatible(a, b):
                continue
            eb, hb = head[b.id]
            if ha > 0 and hb > 0 and max(ha, hb) > p.size_ratio * min(ha, hb):
                continue
            if ea is not None and eb is not None:
                gap = max(eb[0] - ea[0], b.t0 - a.t1)
                if math.hypot(eb[1] - ea[1], eb[2] - ea[2]) > p.max_speed * gap + p.margin_m:
                    continue
                miss = (math.hypot(ea[1] + ea[3] * gap - eb[1], ea[2] + ea[4] * gap - eb[2])
                        + math.hypot(eb[1] - eb[3] * gap - ea[1], eb[2] - eb[4] * gap - ea[2])) / 2
                cost = miss / (p.noise_m + p.turn_ms * gap)
                if cost <= p.max_cost:
                    out.append((a.id, b.id, cost))
                continue
            # In the picture, when an end has no position in metres (no calibration).
            gap = b.t0 - a.t1
            if gap > p.image_gap_s or ha <= 0 or hb <= 0:
                continue
            dx, dy = _pan(samples, a.last, b.first, {a.id, b.id})
            fa, fb = _feet(a.objs[-1][2]), _feet(b.objs[0][2])
            d = math.hypot(fb[0] - fa[0] - dx, fb[1] - fa[1] - dy) / ((ha + hb) / 2)
            cost = d / (p.image_margin_h + p.image_speed_h * gap)
            if cost <= 1.0:
                out.append((a.id, b.id, p.image_penalty * cost * p.max_cost))
    return out


def resolve(edges: list[tuple[int, int, float]], p: Params,
            spans: dict[int, tuple[float, float]] | None = None) -> dict[int, int]:
    """{ending track: starting track}: the best joins for all the ends and starts at once."""
    parent: dict[tuple[str, int], tuple[str, int]] = {}

    def find(x):
        parent.setdefault(x, x)
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for a, b, _ in edges:
        ra, rb = find(("e", a)), find(("s", b))
        if ra != rb:
            parent[ra] = rb
    groups: dict[tuple[str, int], list[tuple[int, int, float]]] = {}
    for e in edges:
        groups.setdefault(find(("e", e[0])), []).append(e)
    out: dict[int, int] = {}
    for group in groups.values():
        if len(group) == 1:
            out[group[0][0]] = group[0][1]
            continue
        rows = sorted({a for a, _, _ in group})
        cols = sorted({b for _, b, _ in group})
        ri, ci = {a: k for k, a in enumerate(rows)}, {b: k for k, b in enumerate(cols)}
        m = np.zeros((len(rows), len(cols)))
        for a, b, c in group:
            m[ri[a], ci[b]] = c - p.reward
        for r, c in zip(*linear_sum_assignment(m)):
            if m[r, c] < 0:
                out[rows[r]] = cols[c]
    if p.ambiguity > 0 and spans:
        # A rival is another start for the same end that overlaps the chosen one in time (a later
        # piece of the same player is no rival), or another end for the same start overlapping that end.
        by_end: dict[int, list[tuple[int, float]]] = {}
        by_start: dict[int, list[tuple[int, float]]] = {}
        cost = {}
        for a, b, c in edges:
            by_end.setdefault(a, []).append((b, c))
            by_start.setdefault(b, []).append((a, c))
            cost[a, b] = c
        for a, b in list(out.items()):
            limit = cost[a, b] * (1 + p.ambiguity) + 0.02
            if any(x != b and spans[x][0] <= spans[b][1] and c <= limit for x, c in by_end[a]) or \
                    any(x != a and spans[x][1] >= spans[a][0] and c <= limit for x, c in by_start[b]):
                del out[a]
    return out


def relink(samples: list[dict[str, Any]], params: Params | None = None, *, settle: bool = False) -> dict[str, Any]:
    """Joins broken tracks in place. Returns {"joined": n, "tracks_before", "tracks_after", "map": {old: new},
    "links": {ending track: the track that continues it}}.

    `settle`: the samples are a finished analysis (teams decided per track): a joined track takes one team,
    and the goalkeeper role, from its pieces.
    """
    p = params or Params()
    tracks = _tracks(samples, p)
    links = resolve(candidates(samples, tracks, p), p, {k: (tr.t0, tr.t1) for k, tr in tracks.items()})
    prev = {b: a for a, b in links.items()}
    new_id: dict[int, int] = {}
    for tid in sorted(tracks, key=lambda k: tracks[k].t0):
        if tid in prev:
            new_id[tid] = new_id.get(prev[tid], prev[tid])
    if settle and links:
        chains: dict[int, list[_Track]] = {}
        for tid, tr in tracks.items():
            chains.setdefault(new_id.get(tid, tid), []).append(tr)
        for pieces in chains.values():
            if len(pieces) < 2:
                continue
            objs = [o for tr in pieces for _, _, o in tr.objs]
            votes = Counter(o[2] for o in objs if o[2] in (0, 1))
            team = votes.most_common(1)[0][0] if votes else None
            keeper = sum(1 for o in objs if o[1] == KEEPER_KIND) * 2 > len(objs)
            for o in objs:
                if team is not None and o[2] not in (0, 1, -3):
                    o[2] = team
                if keeper and o[1] not in (KEEPER_KIND, REFEREE_KIND):
                    o[1] = KEEPER_KIND
    for s in samples:
        for obj in s.get("objs", ()):
            if obj[0] in new_id:
                obj[0] = new_id[obj[0]]
    return {"joined": len(links), "tracks_before": len(tracks), "tracks_after": len(tracks) - len(links),
            "map": new_id, "links": links}


def relink_document(doc: dict[str, Any], params: Params | None = None) -> dict[str, Any] | None:
    """Joins the tracks of a saved analysis once: marks it `relinked`; None if it already was (same version)."""
    done = doc.get("relinked") or {}
    if done.get("version") == VERSION:
        return None
    stats = relink(doc.get("samples", []), params, settle=True)
    doc["relinked"] = {"version": VERSION, "joined": stats["joined"]}
    return stats
