"""Line-ups of a match for the Gara page: find the match in the open sources and read both rosters."""

from __future__ import annotations

from datetime import date
from pathlib import Path
from typing import Any

from . import understat
from .names import similarity

SAME_TEAM = 0.72


def _days(a: str, b: str) -> int:
    try:
        return abs((date.fromisoformat(a) - date.fromisoformat(b)).days)
    except ValueError:
        return 9999


def candidates(league: str, start: int, home: str, away: str, day: str | None, cache_dir: Path, limit: int = 8) -> list[dict[str, Any]]:
    """Played matches between the two teams (either way round), nearest to the date first.

    `swapped` tells that the source lists the teams the other way round from the project.
    """
    out = []
    for m in understat.matches(league, start, cache_dir):
        if not m["played"]:
            continue
        straight = min(similarity(home, m["home"]), similarity(away, m["away"]))
        crossed = min(similarity(home, m["away"]), similarity(away, m["home"]))
        best = max(straight, crossed)
        if best < SAME_TEAM:
            continue
        out.append({**m, "swapped": crossed > straight, "score": round(best, 2),
                    "days": _days(m["date"], day) if day else None})
    if day:
        out.sort(key=lambda m: (m["days"], -m["score"]))
    else:
        out.sort(key=lambda m: m["date"], reverse=True)  # most recent first
    return out[:limit]


def import_lineup(match_id: str, swapped: bool, cache_dir: Path) -> dict[str, list[dict[str, Any]]]:
    """Both rosters, keyed by the project's sides."""
    lu = understat.lineup(match_id, cache_dir)
    if swapped:
        lu = {"home": lu["away"], "away": lu["home"]}
    return lu
