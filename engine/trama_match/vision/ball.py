"""Choosing the ball in play among the ball candidates of a frame.

Spare balls left by the touchlines and behind the goals (for quick throw-ins
and goal kicks) look exactly like the match ball. They are recognised because
they stand still in pitch coordinates for a while, near or beyond the lines;
balls clearly outside the pitch are never the one in play.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

from .pitch import LENGTH, WIDTH

OUTSIDE_MARGIN = 1.0   # m beyond the lines still accepted (calibration error, ball on the line)
LINE_ZONE = 2.0        # m inside the lines where a still ball is treated as a spare one
STILL_RADIUS = 0.8     # m: a spot whose ball moves less than this is "still"
STILL_AFTER = 1.5      # s of stillness before a spot counts as a spare ball
STILL_GAP = 0.6        # s unseen at a spot that break its stillness (the ball in play passing by again later)
FORGET_AFTER = 30.0    # s unseen before a spot is forgotten
MAX_SPEED = 40.0       # m/s, a hard shot
CORNER_ZONE = 2.5      # m from a corner flag where a still ball is a corner kick, not a spare ball
CORNERS = np.array([[0, 0], [0, WIDTH], [LENGTH, 0], [LENGTH, WIDTH]], dtype=float)


def distance_outside(p: np.ndarray) -> float:
    """Metres beyond the pitch lines (negative inside: distance to the nearest line)."""
    dx = max(-p[0], p[0] - LENGTH)
    dy = max(-p[1], p[1] - WIDTH)
    if dx > 0 or dy > 0:
        return float(np.hypot(max(dx, 0), max(dy, 0)))
    return float(max(dx, dy))


@dataclass
class _Spot:
    pos: np.ndarray
    first: float
    last: float
    hits: int = 1


@dataclass
class BallPicker:
    spots: list[_Spot] = field(default_factory=list)
    last: tuple[float, np.ndarray] | None = None      # time and pitch position of the last ball in play
    rejected: int = 0                                  # candidates discarded as spare / out of the pitch

    def _spot(self, t: float, p: np.ndarray) -> _Spot:
        for s in self.spots:
            if np.linalg.norm(s.pos - p) <= STILL_RADIUS:
                if t - s.last > STILL_GAP:
                    # Not seen there for a while: a ball back on the same spot is not one
                    # that never moved (the stillness must be continuous).
                    s.first, s.hits = t, 0
                s.last = t
                s.hits += 1
                return s
        s = _Spot(p.copy(), t, t)
        self.spots.append(s)
        return s

    def pick(self, t: float, conf: np.ndarray, pitch: np.ndarray | None) -> int | None:
        """Index of the ball in play among the candidates, or None.

        `pitch` holds the candidates' pitch positions (None without calibration:
        then only the most confident candidate is taken).
        """
        if not len(conf):
            return None
        if pitch is None:
            return int(np.argmax(conf))
        self.spots = [s for s in self.spots if t - s.last <= FORGET_AFTER]
        best, best_score = None, -np.inf
        for i, (c, p) in enumerate(zip(conf, pitch)):
            out = distance_outside(p)
            spot = self._spot(t, p)
            still = spot.last - spot.first >= STILL_AFTER and spot.hits >= 3
            at_corner = np.min(np.linalg.norm(CORNERS - p, axis=1)) <= CORNER_ZONE
            if out > OUTSIDE_MARGIN or (still and out > -LINE_ZONE and not at_corner):
                self.rejected += 1
                continue
            score = float(c)
            if self.last is not None:
                dt = max(t - self.last[0], 1e-3)
                reach = MAX_SPEED * dt + 3.0
                d = float(np.linalg.norm(p - self.last[1]))
                score += 0.3 * max(0.0, 1 - d / reach)
            if still:
                score -= 0.2                 # a still ball in the middle (free kick) is fine, but a moving one wins
            if score > best_score:
                best, best_score = i, score
        if best is not None:
            self.last = (t, pitch[best].copy())
        return best

    def reset(self) -> None:
        """After a cut: continuity is lost, but the spare balls are still where they were."""
        self.last = None
