"""Results and match statistics from football-data.co.uk (one CSV per league and season)."""

from __future__ import annotations

import csv
import io
from datetime import date, datetime
from pathlib import Path
from typing import Any

from . import LEAGUES, fetch

BASE = "https://www.football-data.co.uk/mmz4281"

# CSV column -> our name, for the home side ("H") and the away side ("A").
STATS = {"S": "tiri", "ST": "tiri_in_porta", "C": "corner", "F": "falli", "Y": "gialli", "R": "rossi"}


def season_code(start: int) -> str:
    """2026 -> "2627"."""
    return f"{start % 100:02d}{(start + 1) % 100:02d}"


def url(league: str, start: int) -> str:
    return f"{BASE}/{season_code(start)}/{LEAGUES[league].football_data}.csv"


def _date(text: str) -> date | None:
    for fmt in ("%d/%m/%Y", "%d/%m/%y"):
        try:
            return datetime.strptime(text.strip(), fmt).date()
        except ValueError:
            continue
    return None


def _int(row: dict[str, str], key: str) -> int | None:
    value = (row.get(key) or "").strip()
    try:
        return int(float(value))
    except ValueError:
        return None


def parse(data: bytes) -> list[dict[str, Any]]:
    """Played matches, oldest first."""
    text = data.decode("utf-8-sig", errors="replace")
    out = []
    for row in csv.DictReader(io.StringIO(text)):
        day = _date(row.get("Date", ""))
        home, away = (row.get("HomeTeam") or "").strip(), (row.get("AwayTeam") or "").strip()
        hg, ag = _int(row, "FTHG"), _int(row, "FTAG")
        if not day or not home or not away or hg is None or ag is None:
            continue
        match = {"date": day.isoformat(), "home": home, "away": away, "home_goals": hg, "away_goals": ag,
                 "home_stats": {}, "away_stats": {}}
        for code, name in STATS.items():
            match["home_stats"][name] = _int(row, "H" + code)
            match["away_stats"][name] = _int(row, "A" + code)
        if row.get("Referee"):
            match["referee"] = row["Referee"].strip()
        out.append(match)
    out.sort(key=lambda m: m["date"])
    return out


def matches(league: str, start: int, cache_dir: Path) -> tuple[list[dict[str, Any]], bool]:
    data, cached = fetch(url(league, start), cache_dir / f"football-data_{LEAGUES[league].football_data}_{season_code(start)}.csv")
    return parse(data), cached


def teams(all_matches: list[dict[str, Any]]) -> list[str]:
    return sorted({m["home"] for m in all_matches} | {m["away"] for m in all_matches})


def team_view(match: dict[str, Any], team: str) -> dict[str, Any]:
    """A match seen from `team`: venue, opponent, goals for/against, stats for/against."""
    home = match["home"] == team
    side, other = ("home", "away") if home else ("away", "home")
    gf, ga = match[f"{side}_goals"], match[f"{other}_goals"]
    return {
        "date": match["date"],
        "venue": "casa" if home else "trasferta",
        "opponent": match[other],
        "goals_for": gf,
        "goals_against": ga,
        "result": "V" if gf > ga else "P" if gf < ga else "N",
        "for": match[f"{side}_stats"],
        "against": match[f"{other}_stats"],
    }


def last_matches(all_matches: list[dict[str, Any]], team: str, n: int = 5, before: str | None = None) -> list[dict[str, Any]]:
    """The team's last `n` matches (before a date, if given), most recent first."""
    played = [m for m in all_matches if team in (m["home"], m["away"]) and (before is None or m["date"] < before)]
    return [team_view(m, team) for m in reversed(played[-n:])]
