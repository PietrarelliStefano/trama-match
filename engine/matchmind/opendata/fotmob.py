"""FotMob (no official API): formation, each starter's place on the pitch and substitutions of a match.

One request for the day's matches, one for the match; both stay in the cache, and the
project keeps what it needs, so an opened match never asks again.
"""

from __future__ import annotations

import json
import re
from datetime import date, timedelta
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any

from . import SourceError, fetch
from .names import similarity

BASE = "https://www.fotmob.com/api/data"
SAME_TEAM = 0.72
SAME_PLAYER = 0.6
YEAR_S = 365 * 24 * 3600
# Seconds already played when a period starts, and the minute it ends on the clock.
PERIODS = ((1, 0, 45), (2, 2700, 90), (3, 5400, 105), (4, 6300, 120))


def _json(data: bytes, what: str) -> dict[str, Any]:
    try:
        doc = json.loads(data)
    except ValueError as exc:
        raise SourceError(f"FotMob: {what} non leggibile") from exc
    if not isinstance(doc, dict) or doc.get("error"):
        raise SourceError(f"FotMob: {what} non disponibile")
    return doc


def _day(day: date, cache_dir: Path) -> dict[str, Any]:
    stamp = day.strftime("%Y%m%d")
    # A past day does not change; today's list may still gain results.
    age = YEAR_S if day < date.today() else 3600
    data, _ = fetch(f"{BASE}/matches?date={stamp}", cache_dir / f"fotmob_day_{stamp}.json", max_age=age, timeout=20)
    return _json(data, "elenco delle partite")


def _best(doc: dict[str, Any], home: str, away: str) -> dict[str, Any] | None:
    best = None
    for league in doc.get("leagues", []):
        for m in league.get("matches", []):
            a, b = m.get("home", {}).get("name", ""), m.get("away", {}).get("name", "")
            straight = min(similarity(home, a), similarity(away, b))
            crossed = min(similarity(home, b), similarity(away, a))
            score = max(straight, crossed)
            if score >= SAME_TEAM and (best is None or score > best["score"]):
                best = {"id": str(m["id"]), "swapped": crossed > straight, "score": score,
                        "finished": bool(m.get("status", {}).get("finished"))}
    return best


def find_match(home: str, away: str, day: str, cache_dir: Path) -> dict[str, Any] | None:
    """The match between two teams on a day; the days around it only when that day has none (a late kickoff)."""
    try:
        when = date.fromisoformat(day[:10])
    except ValueError:
        return None
    for delta in (0, 1, -1):
        found = _best(_day(when + timedelta(days=delta), cache_dir), home, away)
        if found:
            return found
    return None


def details(match_id: str, cache_dir: Path) -> dict[str, Any]:
    """Everything about a match. A finished one is never asked for twice."""
    if not match_id.isdigit():
        raise SourceError("Partita FotMob non valida")
    cache = cache_dir / f"fotmob_match_{match_id}.json"
    url = f"{BASE}/matchDetails?matchId={match_id}"
    if cache.is_file():
        kept = _json(cache.read_bytes(), "partita")
        if kept.get("general", {}).get("finished") or kept.get("header", {}).get("status", {}).get("finished"):
            return kept
    data, _ = fetch(url, cache, max_age=3600, timeout=20)
    return _json(data, "partita")


def lineup(doc: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Per side: team, formation and the starters with number and place (x from the own goal, y from the team's left; 0–1)."""
    out: dict[str, dict[str, Any]] = {}
    teams = doc.get("content", {}).get("lineup", {})
    for side, key in (("home", "homeTeam"), ("away", "awayTeam")):
        team = teams.get(key) or {}
        starters = []
        for p in team.get("starters") or []:
            place = p.get("horizontalLayout") or {}
            if place.get("x") is None or place.get("y") is None:
                continue
            number = str(p.get("shirtNumber") or "")
            starters.append({"name": p.get("name", ""), "number": int(number) if number.isdigit() else None,
                             "x": float(place["x"]), "y": float(place["y"])})
        out[side] = {"team": team.get("name", ""), "formation": team.get("formation") or "", "starters": starters}
    if not out["home"]["starters"] or not out["away"]["starters"]:
        raise SourceError("FotMob: formazioni non disponibili per questa partita")
    return out


def _plain(name: str) -> str:
    import unicodedata

    text = unicodedata.normalize("NFD", name).lower()
    return re.sub(r"[^a-z ]", "", "".join(c for c in text if not unicodedata.combining(c))).strip()


def _same_player(a: str, b: str) -> float:
    pa, pb = _plain(a), _plain(b)
    whole = SequenceMatcher(None, pa, pb).ratio()
    surname = SequenceMatcher(None, pa.split(" ")[-1], pb.split(" ")[-1]).ratio()
    return max(whole, surname)


def places(roster: list[dict[str, Any]], starters: list[dict[str, Any]]) -> dict[str, tuple[float, float]]:
    """Roster player id → place. The shirt number decides, the name helps when the number differs or is missing."""
    out: dict[str, tuple[float, float]] = {}
    pool = [p for p in roster if p.get("starter")]
    for s in starters:
        by_number = [p for p in pool if s["number"] is not None and p.get("number") == s["number"]]
        match = by_number[0] if len(by_number) == 1 else None
        if match is None:
            ranked = sorted(pool, key=lambda p: _same_player(p["name"], s["name"]), reverse=True)
            if ranked and _same_player(ranked[0]["name"], s["name"]) >= SAME_PLAYER:
                match = ranked[0]
        if match is not None:
            out[match["id"]] = (s["x"], s["y"])
            pool.remove(match)
    return out


def substitutions(doc: dict[str, Any]) -> list[dict[str, Any]]:
    """Substitutions, in the same form as ESPN's match events ("home" = FotMob's home team). FotMob gives only the minute."""
    out = []
    for e in doc.get("content", {}).get("matchFacts", {}).get("events", {}).get("events", []):
        if e.get("type") != "Substitution":
            continue
        minute = int(e.get("time") or 0)
        extra = int(e.get("overloadTime") or 0)
        names = [s.get("name", "") for s in e.get("swap") or []]
        if len(names) != 2 or minute <= 0:
            continue
        period, base = next(((p, b) for p, b, end in PERIODS if minute <= end), PERIODS[-1][:2])
        out.append({"source": "key", "kind": "cambio", "period": period,
                    # Minute 58 means somewhere after 57:00: at its start, so the new player is not late on screen.
                    "seconds": float(max(0, (minute - 1) * 60 - base + extra * 60)),
                    "minute": f"{minute}'+{extra}'" if extra else f"{minute}'",
                    "side": "home" if e.get("isHome") else "away",
                    "text": "", "players": names})
    return out
