"""FotMob (no official API): formation, each starter's place on the pitch and substitutions of a match.

One request for the day's matches, one for the match; both stay in the cache, and the
project keeps what it needs, so an opened match never asks again.
"""

from __future__ import annotations

import json
import re
from datetime import date, datetime, timedelta, timezone
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any

from . import SourceError, fetch, saved_before_day_ended
from .names import normalise, similarity

BASE = "https://www.fotmob.com/api/data"
SAME_TEAM = 0.72
SAME_PLAYER = 0.6
YEAR_S = 365 * 24 * 3600
PENDING_RETRY_S = 6 * 3600   # a past day with matches not marked finished (postponed?) is asked again this often
SURE = 0.95                  # a match this close on the day asked needs no look at the days around it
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


def _pending(cache: Path) -> bool:
    """The cached day holds matches neither finished nor cancelled."""
    try:
        doc = json.loads(cache.read_bytes())
        for league in doc.get("leagues", []):
            for m in league.get("matches", []):
                status = m.get("status") or {}
                if not status.get("finished") and not status.get("cancelled"):
                    return True
    except (OSError, ValueError, AttributeError, TypeError):
        return True
    return False


def _day_age(cache: Path, day: date) -> float:
    today = datetime.now(timezone.utc).date()
    if day >= today:
        return 3600            # today's list may still gain results
    if saved_before_day_ended(cache, day):
        return 0               # saved while the day was being played
    if cache.is_file() and _pending(cache):
        return PENDING_RETRY_S
    return YEAR_S              # a finished past day does not change


def _day(day: date, cache_dir: Path) -> dict[str, Any]:
    stamp = day.strftime("%Y%m%d")
    cache = cache_dir / f"fotmob_day_{stamp}.json"
    data, _ = fetch(f"{BASE}/matches?date={stamp}", cache, max_age=_day_age(cache, day), timeout=20)
    return _json(data, "elenco delle partite")


# Words that make a different side of the same club: youth, reserve and women's teams.
OTHER_SIDE = {"u17", "u18", "u19", "u20", "u21", "u22", "u23", "women", "woman", "w", "femminile", "feminine", "frauen",
              "ii", "b", "reserves", "reserve", "primavera", "youth", "next", "gen", "nextgen"}
EXTRA_WORD = 0.2   # off the score for each word one name has and the other has not ("Inter" / "Inter Miami")


def team_score(asked: str, name: str) -> float:
    """How surely `name` is the team `asked`: 1 = the same name once normalised.

    A youth, reserve or women's side never passes for the first team, and each
    extra significant word ("Miami" in "Inter Miami") costs EXTRA_WORD.
    """
    base = similarity(asked, name)
    if base >= 1.0:
        return 1.0
    a = set(re.sub(r"(?<=u)\s+(?=\d)", "", normalise(asked)).split())
    b = set(re.sub(r"(?<=u)\s+(?=\d)", "", normalise(name)).split())
    differ = a ^ b
    if differ & OTHER_SIDE:
        return base * 0.5
    extra = [w for w in differ if len(w) > 2 and not w.isdigit()]
    if extra and not (a <= b or b <= a):
        # Different words on both sides ("Sporting CP" / "Sporting Braga"): the letters decide alone.
        return max(0.0, base - EXTRA_WORD * len(extra) / 2)
    return max(0.0, base - EXTRA_WORD * len(extra))


def _best(doc: dict[str, Any], home: str, away: str) -> dict[str, Any] | None:
    best = None
    for league in doc.get("leagues", []):
        for m in league.get("matches", []):
            a, b = m.get("home", {}).get("name", ""), m.get("away", {}).get("name", "")
            straight = min(team_score(home, a), team_score(away, b))
            crossed = min(team_score(home, b), team_score(away, a))
            score = max(straight, crossed)
            if score >= SAME_TEAM and (best is None or score > best["score"]):
                best = {"id": str(m["id"]), "swapped": crossed > straight, "score": score,
                        "finished": bool(m.get("status", {}).get("finished"))}
    return best


def find_match(home: str, away: str, day: str, cache_dir: Path) -> dict[str, Any] | None:
    """The match between two teams on a day; the days around it (a late kickoff) when that day has
    none or only a doubtful one, keeping the best score (the day asked wins a tie)."""
    try:
        when = date.fromisoformat(day[:10])
    except ValueError:
        return None
    best = None
    for delta in (0, 1, -1):
        found = _best(_day(when + timedelta(days=delta), cache_dir), home, away)
        if found and (best is None or found["score"] > best["score"]):
            best = found
        if best and best["score"] >= SURE:
            break
    return best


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


# -- team report: coach and the players' bio (preferred foot above all: ESPN does not give it) ---------

FOOT_IT = {"right": "destro", "left": "sinistro", "both": "ambidestro"}
PLAYER_MAX_AGE_S = 90 * 24 * 3600


def people(doc: dict[str, Any], side: str) -> dict[str, Any]:
    """Coach and players (FotMob id, name, number) of one side of a match, starters and bench."""
    team = (doc.get("content", {}).get("lineup", {}) or {}).get("homeTeam" if side == "home" else "awayTeam") or {}
    coach = team.get("coach") or {}
    if isinstance(coach, list):
        coach = coach[0] if coach else {}
    players = []
    for group in ("starters", "subs", "bench"):
        for p in team.get(group) or []:
            if not isinstance(p, dict) or not p.get("id"):
                continue
            number = str(p.get("shirtNumber") or "")
            players.append({"id": str(p["id"]), "name": p.get("name", ""), "number": int(number) if number.isdigit() else None})
    return {"coach": coach.get("name", "") if isinstance(coach, dict) else "", "team": team.get("name", ""), "players": players}


def player(player_id: str, cache_dir: Path) -> dict[str, Any]:
    if not player_id.isdigit():
        raise SourceError("Giocatore FotMob non valido")
    data, _ = fetch(f"{BASE}/playerData?id={player_id}", cache_dir / f"fotmob_player_{player_id}.json",
                    max_age=PLAYER_MAX_AGE_S, timeout=20)
    return _json(data, "giocatore")


def player_bio(doc: dict[str, Any]) -> dict[str, Any]:
    """Preferred foot, height (cm), birth date and country of a FotMob player page; what is missing is None."""
    out: dict[str, Any] = {"foot": None, "height": None, "birth": None, "country": None}
    for item in doc.get("playerInformation") or []:
        if not isinstance(item, dict):
            continue
        key = str(item.get("translationKey") or item.get("title") or "").lower()
        value = item.get("value") or {}
        if not isinstance(value, dict):
            value = {"fallback": value}
        if "foot" in key:
            raw = str(value.get("key") or value.get("fallback") or "").lower()
            out["foot"] = FOOT_IT.get(raw, None)
        elif "height" in key:
            number = value.get("numberValue")
            if number is None:
                m = re.search(r"(\d{3})", str(value.get("fallback") or ""))
                number = int(m.group(1)) if m else None
            try:
                out["height"] = int(number) if number and 140 <= float(number) <= 215 else None
            except (TypeError, ValueError):
                pass
        elif "country" in key:
            out["country"] = value.get("fallback") or None
    birth = doc.get("birthDate") or {}
    if isinstance(birth, dict) and birth.get("utcTime"):
        out["birth"] = str(birth["utcTime"])[:10]
    return out


def team_people(home: str, away: str, day: str, side: str, cache_dir: Path) -> dict[str, Any] | None:
    """Coach and players of the team on `side` ("home"/"away" as the caller names the teams) in a match, or None."""
    found = find_match(home, away, day, cache_dir)
    if not found:
        return None
    doc = details(found["id"], cache_dir)
    fotmob_side = side if not found["swapped"] else ("away" if side == "home" else "home")
    return people(doc, fotmob_side)


def match_player(name: str, number: int | None, players: list[dict[str, Any]]) -> dict[str, Any] | None:
    """The FotMob player of a roster name (shirt number first, then the name)."""
    by_number = [p for p in players if number is not None and p.get("number") == number]
    if len(by_number) == 1 and _same_player(by_number[0]["name"], name) >= 0.4:
        return by_number[0]
    ranked = sorted(players, key=lambda p: _same_player(p["name"], name), reverse=True)
    return ranked[0] if ranked and _same_player(ranked[0]["name"], name) >= 0.75 else None
