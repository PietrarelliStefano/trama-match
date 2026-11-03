"""A match from an outside source, in MatchMind's terms."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Literal

Side = Literal["home", "away"]


@dataclass
class ExtPlayer:
    track: int                 # MatchMind track id (stable over the match)
    team: Side
    name: str
    number: int | None
    keeper: bool


@dataclass
class ExtFrame:
    period: int                # 1, 2 (3, 4 extra time)
    t: float                   # seconds from the start of the period
    ball: tuple[float, float] | None
    players: list[tuple[int, float, float]]   # (track, x m, y m)


@dataclass
class ExtEvent:
    period: int
    t: float
    code: str                  # MatchMind code: an event (tiro, cross…) or a set-piece moment (corner…)
    team: Side | None
    labels: dict[str, str] = field(default_factory=dict)
    player: int | None = None  # track of the player
    x: float | None = None
    y: float | None = None


@dataclass
class ExtMatch:
    source: str
    home_name: str
    away_name: str
    players: dict[int, ExtPlayer]
    frames: list[ExtFrame]
    events: list[ExtEvent]
    # Positions as filmed: home attacks right in the first half and the teams change ends after it.
    home_attacks_first: Literal["left", "right"] = "right"
