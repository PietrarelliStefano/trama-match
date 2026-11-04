"""Open data on the top-5 European leagues, for the opponent report.

- football-data.co.uk: results and basic match statistics (CSV per league and season);
- Understat: xG, xG against and PPDA per match (no official API: read from the site);
- ESPN and FotMob (espn.py, fotmob.py; no official API): rosters, formations, substitutions.

Everything downloaded is cached under $MATCHMIND_HOME/cache/opendata, so a
report can be rebuilt offline from what was last fetched.
"""

from __future__ import annotations

import gzip
import time
import urllib.request
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class League:
    id: str
    name: str
    football_data: str   # file code on football-data.co.uk
    understat: str       # league slug on understat.com


LEAGUES = {
    l.id: l
    for l in (
        League("serie_a", "Serie A", "I1", "Serie_A"),
        League("premier_league", "Premier League", "E0", "EPL"),
        League("liga", "LaLiga", "SP1", "La_liga"),
        League("bundesliga", "Bundesliga", "D1", "Bundesliga"),
        League("ligue_1", "Ligue 1", "F1", "Ligue_1"),
    )
}

USER_AGENT = "MatchMind/0.1 (uso personale; report avversario)"
MAX_AGE_S = 6 * 3600


class SourceError(Exception):
    """A source could not be read (offline, changed format, blocked)."""


def season_start(today: tuple[int, int]) -> int:
    """Season of a (year, month): from July on it is the season starting that year."""
    year, month = today
    return year if month >= 7 else year - 1


def fetch(url: str, cache: Path, max_age: float = MAX_AGE_S, timeout: float = 20.0,
          headers: dict[str, str] | None = None) -> tuple[bytes, bool]:
    """Body of `url`, from the cache when fresh. Returns (data, stale).

    When the download fails, an old cached copy is still used and `stale` is True.
    """
    if cache.is_file() and time.time() - cache.stat().st_mtime < max_age:
        return cache.read_bytes(), False
    try:
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept-Encoding": "gzip", **(headers or {})})
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = resp.read()
        if data[:2] == b"\x1f\x8b":  # gzip, whether or not the server says so
            data = gzip.decompress(data)
    except Exception as exc:  # noqa: BLE001 - any network failure falls back to the cache
        if cache.is_file():
            return cache.read_bytes(), True
        raise SourceError(f"{url}: {exc}") from exc
    cache.parent.mkdir(parents=True, exist_ok=True)
    tmp = cache.with_suffix(".tmp")
    tmp.write_bytes(data)
    tmp.replace(cache)
    return data, False
