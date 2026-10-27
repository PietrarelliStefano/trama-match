"""xG, xG against and PPDA per match from understat.com.

Understat has no official API. Its league data is read either from the JSON
endpoint the site itself loads, or (older layout) from the `teamsData`
variable embedded in the league page. If both fail the report simply goes
without xG, saying so.
"""

from __future__ import annotations

import codecs
import json
import re
from pathlib import Path
from typing import Any

from . import LEAGUES, SourceError, fetch

BASE = "https://understat.com"


def _teams_from_html(html: str) -> dict[str, Any]:
    m = re.search(r"var\s+teamsData\s*=\s*JSON\.parse\('(.+?)'\)", html, re.S)
    if not m:
        raise SourceError("Understat: dati delle squadre non trovati nella pagina")
    return json.loads(codecs.decode(m.group(1), "unicode_escape"))


def parse(data: bytes) -> dict[str, list[dict[str, Any]]]:
    """Team name -> its matches: date, venue, xG, xGA, PPDA (own pressing), deep completions."""
    text = data.decode("utf-8", errors="replace").strip()
    if text.startswith("{"):
        raw = json.loads(text)
        teams = raw.get("teams", raw)
    else:
        teams = _teams_from_html(text)
    out: dict[str, list[dict[str, Any]]] = {}
    for team in teams.values():
        rows = []
        for h in team.get("history", []):
            ppda = h.get("ppda") or {}
            rows.append({
                "date": str(h.get("date", ""))[:10],
                "venue": "casa" if h.get("h_a") == "h" else "trasferta",
                "xg": round(float(h.get("xG", 0)), 2),
                "xga": round(float(h.get("xGA", 0)), 2),
                "ppda": round(ppda["att"] / ppda["def"], 1) if ppda.get("def") else None,
                "deep": h.get("deep"),
            })
        out[team["title"]] = rows
    return out


def league_raw(league: str, start: int, cache_dir: Path) -> tuple[bytes, bool]:
    """The league document the site loads (teams, players, matches) for a season."""
    slug = LEAGUES[league].understat
    cache = cache_dir / f"understat_{slug}_{start}"
    # The endpoint the league page itself calls: it answers only to the page's own requests.
    page = f"{BASE}/league/{slug}/{start}"
    xhr = {"X-Requested-With": "XMLHttpRequest", "Referer": page}
    return fetch(f"{BASE}/getLeagueData/{slug}/{start}", cache.with_suffix(".json"), headers=xhr)


def league_data(league: str, start: int, cache_dir: Path) -> tuple[dict[str, list[dict[str, Any]]], bool]:
    try:
        data, stale = league_raw(league, start, cache_dir)
        return parse(data), stale
    except (SourceError, ValueError, KeyError):
        slug = LEAGUES[league].understat
        data, stale = fetch(f"{BASE}/league/{slug}/{start}", cache_dir / f"understat_{slug}_{start}.html")
        return parse(data), stale


def matches(league: str, start: int, cache_dir: Path) -> list[dict[str, Any]]:
    """The season's matches: id, date, teams, score (None when not played yet)."""
    data, _ = league_raw(league, start, cache_dir)
    out = []
    for m in json.loads(data.decode("utf-8")).get("dates", []):
        played = bool(m.get("isResult"))
        out.append({
            "id": str(m["id"]),
            "date": str(m.get("datetime", ""))[:10],
            "home": m["h"]["title"],
            "away": m["a"]["title"],
            "home_goals": int(m["goals"]["h"]) if played and m.get("goals", {}).get("h") is not None else None,
            "away_goals": int(m["goals"]["a"]) if played and m.get("goals", {}).get("a") is not None else None,
            "played": played,
        })
    return out


def _role(position: str) -> str:
    """Understat position code -> the roster's role letter (P, D, C, A)."""
    p = position.upper()
    if p == "GK":
        return "P"
    if p.startswith("DM") or p.startswith("M") or p.startswith("AM"):
        return "C"
    if p.startswith("D"):
        return "D"
    if p.startswith("FW"):
        return "A"
    return ""


def lineup(match_id: str, cache_dir: Path) -> dict[str, list[dict[str, Any]]]:
    """Players of both sides: the eleven starters in formation order, then the substitutes who came on."""
    if not match_id.isdigit():
        raise SourceError("Partita non valida")
    xhr = {"X-Requested-With": "XMLHttpRequest", "Referer": f"{BASE}/match/{match_id}"}
    # A played match does not change: its line-ups are kept for good.
    data, _ = fetch(f"{BASE}/getMatchData/{match_id}", cache_dir / f"understat_match_{match_id}.json",
                    max_age=365 * 24 * 3600, headers=xhr)
    rosters = json.loads(data.decode("utf-8"))["rosters"]
    out: dict[str, list[dict[str, Any]]] = {}
    for side, key in (("home", "h"), ("away", "a")):
        rows = rosters.get(key, {})
        by_id = {str(p.get("id")): p for p in rows.values()}
        players = []
        for p in rows.values():
            sub = p.get("position") == "Sub"
            # A substitute takes the role of the player he replaced (`roster_out`).
            replaced = by_id.get(str(p.get("roster_out")), {}) if sub else p
            players.append({
                "name": p["player"],
                "role": _role(replaced.get("position", "")),
                "starter": not sub,
                "minutes": int(p.get("time") or 0),
                "order": int(p.get("positionOrder") or 99),
            })
        players.sort(key=lambda x: (not x["starter"], x["order"], -x["minutes"]))
        out[side] = players
    return out
