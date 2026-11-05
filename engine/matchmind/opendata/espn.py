"""Matches, line-ups, substitutions, minutes, box scores and logos from ESPN.

ESPN's site uses an undocumented JSON service (site.api.espn.com): free and
without a key, but it may change without notice. Everything read is cached;
when the service cannot be read the analyst gets a message, never a crash.
Times are in whole minutes: good for rosters, minutes played and references,
not for placing clips to the second.
"""

from __future__ import annotations

import json
import logging
import re
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from . import SourceError, fetch, saved_before_day_ended
from .names import similarity

log = logging.getLogger(__name__)

BASE = "https://site.api.espn.com/apis/site/v2/sports/soccer"
SAME_TEAM = 0.72
FULL_TIME_MIN = 90
EXTRA_TIME_MIN = 120   # a match that went to extra time (periods 3 and 4; 5 = penalties)
PENDING_RETRY_S = 6 * 3600   # a past day with matches not marked finished (postponed?) is asked again this often

# MatchMind league id → (ESPN league slug, name). ESPN also covers what Understat does not (Serie B, cups).
LEAGUES: dict[str, tuple[str, str]] = {
    "serie_a": ("ita.1", "Serie A"),
    "serie_b": ("ita.2", "Serie B"),
    "coppa_italia": ("ita.coppa_italia", "Coppa Italia"),
    "premier_league": ("eng.1", "Premier League"),
    "liga": ("esp.1", "LaLiga"),
    "bundesliga": ("ger.1", "Bundesliga"),
    "ligue_1": ("fra.1", "Ligue 1"),
    "champions": ("uefa.champions", "Champions League"),
    "europa": ("uefa.europa", "Europa League"),
    "conference": ("uefa.europa.conf", "Conference League"),
}

# ESPN position → MatchMind role letter (P, D, C, A).
_ROLES = {"G": "P", "GK": "P"}
_DEFENCE = ("CD", "CB", "LB", "RB", "LWB", "RWB", "SW", "D")
_MIDFIELD = ("DM", "CM", "AM", "LM", "RM", "M")
_ATTACK = ("F", "CF", "LW", "RW", "ST", "S")


def role(position: str) -> str:
    p = (position or "").upper()
    if p in _ROLES:
        return _ROLES[p]
    base = p.split("-")[0]
    if base in _DEFENCE:
        return "D"
    if base in _MIDFIELD:
        return "C"
    if base in _ATTACK:
        return "A"
    return ""


def _minute(clock: str | None) -> int | None:
    """"74'" → 74, "90'+3'" → 90."""
    m = re.match(r"\s*(\d+)", clock or "")
    return int(m.group(1)) if m else None


def _get(url: str, cache: Path, max_age: float) -> dict[str, Any]:
    data, _ = fetch(url, cache, max_age=max_age, timeout=20)
    try:
        return json.loads(data.decode("utf-8"))
    except ValueError as exc:
        raise SourceError(f"ESPN: risposta non leggibile ({exc})") from exc


def _slug(league: str) -> str:
    if league not in LEAGUES:
        raise KeyError(league)
    return LEAGUES[league][0]


def _match(e: dict[str, Any]) -> dict[str, Any] | None:
    """A scoreboard or schedule entry: id, date, teams, score (None if not played), logos."""
    comp = e["competitions"][0]
    sides = {c["homeAway"]: c for c in comp["competitors"]}
    if "home" not in sides or "away" not in sides:
        return None
    status = comp.get("status") or e.get("status") or {}
    played = bool(status.get("type", {}).get("completed"))

    def goals(c: dict[str, Any]) -> int | None:
        raw = c.get("score")
        raw = raw.get("displayValue") if isinstance(raw, dict) else raw
        return int(raw) if played and str(raw or "").isdigit() else None

    def colour(c: dict[str, Any]) -> str:
        value = str(c["team"].get("color") or "")
        return f"#{value.lower()}" if re.fullmatch(r"[0-9a-fA-F]{6}", value) else ""

    return {
        "id": str(e["id"]), "date": e["date"][:10],
        "home": sides["home"]["team"]["displayName"], "away": sides["away"]["team"]["displayName"],
        "home_id": str(sides["home"]["team"]["id"]), "away_id": str(sides["away"]["team"]["id"]),
        "home_goals": goals(sides["home"]), "away_goals": goals(sides["away"]), "played": played,
        "home_color": colour(sides["home"]), "away_color": colour(sides["away"]),
        "venue": (comp.get("venue") or {}).get("fullName", ""),
    }


def _pending(cache: Path) -> bool:
    """The cached scoreboard holds matches not marked as finished."""
    try:
        doc = json.loads(cache.read_text(encoding="utf-8"))
        for e in doc.get("events", []):
            m = _match(e)
            if m and not m["played"]:
                return True
    except (OSError, ValueError, KeyError, IndexError, TypeError, AttributeError):
        return True
    return False


def _scoreboard_age(cache: Path, day: date) -> float:
    """How long a cached scoreboard of `day` stays good."""
    today = datetime.now(timezone.utc).date()
    max_age = 3600 if day >= today - timedelta(days=2) else 30 * 24 * 3600
    if saved_before_day_ended(cache, day):
        return 0   # saved while the day was still being played: results may be missing
    if day < today and cache.is_file() and _pending(cache):
        return min(max_age, PENDING_RETRY_S)
    return max_age


def scoreboard(league: str, day: date, cache_dir: Path) -> list[dict[str, Any]]:
    """Matches of a league on one day (the service takes no date ranges)."""
    slug = _slug(league)
    cache = cache_dir / f"espn_{slug}_{day:%Y%m%d}.json"
    doc = _get(f"{BASE}/{slug}/scoreboard?dates={day:%Y%m%d}&limit=200", cache, max_age=_scoreboard_age(cache, day))
    return [m for m in (_match(e) for e in doc.get("events", [])) if m]


def teams(league: str, cache_dir: Path) -> list[dict[str, str]]:
    slug = _slug(league)
    doc = _get(f"{BASE}/{slug}/teams", cache_dir / f"espn_{slug}_teams.json", max_age=7 * 24 * 3600)
    out = []
    sports = doc.get("sports") or [{}]
    leagues = (sports[0] or {}).get("leagues") or [{}]
    for t in (leagues[0] or {}).get("teams") or []:
        team = t.get("team") if isinstance(t, dict) else None
        if not team or "id" not in team or not team.get("displayName"):
            continue
        out.append({"id": str(team["id"]), "name": team["displayName"], "logo": ((team.get("logos") or [{}])[0] or {}).get("href", "")})
    return out


def schedule(league: str, team_id: str, cache_dir: Path) -> list[dict[str, Any]]:
    """The team's matches this season in the league, played and to play."""
    if not team_id.isdigit():
        raise SourceError("Squadra ESPN non valida")
    slug = _slug(league)
    doc = _get(f"{BASE}/{slug}/teams/{team_id}/schedule", cache_dir / f"espn_{slug}_schedule_{team_id}.json", max_age=3600)
    return [m for m in (_match(e) for e in doc.get("events", [])) if m]


def find_team(league: str, name: str, cache_dir: Path) -> dict[str, str] | None:
    scored = sorted(((similarity(name, t["name"]), t) for t in teams(league, cache_dir)), key=lambda x: -x[0])
    return scored[0][1] if scored and scored[0][0] >= SAME_TEAM else None


def candidates(league: str, home: str, away: str, day: str | None, cache_dir: Path, limit: int = 8) -> list[dict[str, Any]]:
    """Played matches between the two teams, either way round: around the match date, else this season's."""
    if day:
        d = date.fromisoformat(day)
        pool, failed = [], []
        for k in range(-2, 3):
            try:
                pool += scoreboard(league, d + timedelta(days=k), cache_dir)
            except SourceError as exc:   # one day not readable: the others may still have the match
                failed.append(exc)
        if len(failed) == 5:
            raise failed[0]
    else:
        team = find_team(league, home, cache_dir)
        if team is None:
            raise SourceError(f"ESPN: squadra «{home}» non trovata in questo campionato")
        pool = schedule(league, team["id"], cache_dir)
    out = []
    for m in pool:
        if not m["played"]:
            continue
        straight = min(similarity(home, m["home"]), similarity(away, m["away"]))
        crossed = min(similarity(home, m["away"]), similarity(away, m["home"]))
        best = max(straight, crossed)
        if best >= SAME_TEAM:
            out.append({**m, "swapped": crossed > straight, "score": round(best, 2)})
    if day:
        out.sort(key=lambda m: abs((date.fromisoformat(m["date"]) - date.fromisoformat(day)).days))
    else:
        out.sort(key=lambda m: m["date"], reverse=True)
    return out[:limit]


def _completed(doc: dict[str, Any]) -> bool:
    return bool(doc.get("header", {}).get("competitions", [{}])[0].get("status", {}).get("type", {}).get("completed"))


def summary(league: str, event_id: str, cache_dir: Path) -> dict[str, Any]:
    """Everything about one match (rosters, key events, commentary, box score)."""
    if not event_id.isdigit():
        raise SourceError("Partita ESPN non valida")
    cache = cache_dir / f"espn_summary_{event_id}.json"
    if cache.is_file():
        try:
            kept = json.loads(cache.read_text(encoding="utf-8"))
            if _completed(kept):
                return kept   # a finished match does not change: no need to ask again
        except ValueError:
            pass
    return _get(f"{BASE}/{_slug(league)}/summary?event={event_id}", cache, max_age=3600)


def full_time(doc: dict[str, Any]) -> int:
    """Minutes of the match: 120 when it went to extra time (periods 3/4, or 5 = penalties), else 90."""
    status = (doc.get("header", {}).get("competitions") or [{}])[0].get("status") or {}
    periods = [int(status.get("period") or 0)]
    for k in doc.get("keyEvents") or []:
        try:
            periods.append(int((k.get("period") or {}).get("number") or 0))
        except (TypeError, ValueError, AttributeError):
            continue
    return EXTRA_TIME_MIN if max(periods) >= 3 else FULL_TIME_MIN


def _minutes(starter: bool, sub_in: int | None, sub_out: int | None, red: int | None, full: int = FULL_TIME_MIN) -> int:
    start = 0 if starter else sub_in
    if start is None:
        return 0
    end = min(x for x in (sub_out, red, full) if x is not None)
    # Whoever came on played, even if only in stoppage time.
    return max(1 if sub_in is not None else 0, end - start)


def lineup(doc: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Per side ("home"/"away"): team, formation, logo and the players with role, minutes and substitutions."""
    out: dict[str, dict[str, Any]] = {}
    full = full_time(doc)
    for team in doc.get("rosters", []):
        side = team.get("homeAway")
        if side not in ("home", "away"):
            continue
        by_name = {p["athlete"]["displayName"]: p for p in team.get("roster", [])}
        players = []
        for p in team.get("roster", []):
            sub_in = sub_out = red = None
            for play in p.get("plays", []):
                minute = _minute(play.get("clock", {}).get("displayValue"))
                if play.get("substitution"):
                    if p.get("subbedIn") and sub_in is None:
                        sub_in = minute
                    elif p.get("subbedOut"):
                        sub_out = minute
                if play.get("redCard"):
                    red = minute
            position = p.get("position", {}).get("abbreviation", "")
            if position == "SUB" and p.get("subbedInFor"):
                # A substitute takes the role of the player he replaced.
                replaced = by_name.get(p["subbedInFor"].get("athlete", {}).get("displayName", ""))
                position = replaced.get("position", {}).get("abbreviation", "") if replaced else ""
            starter = bool(p.get("starter"))
            players.append({
                "name": p["athlete"]["displayName"],
                "number": int(p["jersey"]) if str(p.get("jersey", "")).isdigit() else None,
                "role": role(position),
                "pos": position if position != "SUB" else "",
                "starter": starter,
                "sub_in": sub_in,
                "sub_out": sub_out,
                "minutes": _minutes(starter, sub_in, sub_out, red, full),
                "order": int(p.get("formationPlace") or 99) if starter else 100 + (sub_in or 99),
            })
        players.sort(key=lambda x: (not x["starter"], x["order"], x["sub_in"] is None))
        out[side] = {
            "team": team["team"]["displayName"], "team_id": str(team["team"]["id"]),
            "formation": team.get("formation", ""), "players": players,
            "logo": team["team"].get("logo") or (team["team"].get("logos") or [{}])[0].get("href", ""),
        }
    if set(out) != {"home", "away"}:
        raise SourceError("ESPN: formazioni non ancora disponibili per questa partita")
    return out


def logo(team_id: str, url: str, logos_dir: Path) -> str:
    """Downloads a team logo once; returns its file name in `logos_dir`."""
    if not team_id.isdigit() or not url.startswith("https://a.espncdn.com/"):
        raise SourceError("Logo non valido")
    name = f"espn-{team_id}.png"
    fetch(url, logos_dir / name, max_age=365 * 24 * 3600, timeout=20)
    return name


# ESPN play types → MatchMind kinds of match event.
_KEY_KINDS = {"goal": "gol", "own-goal": "gol", "penalty---scored": "gol", "yellow-card": "giallo", "red-card": "rosso",
              "substitution": "cambio"}
_SHOT_KINDS = {"shot-on-target": "tiro_porta", "shot-off-target": "tiro_fuori", "shot-blocked": "tiro_respinto",
               "goal": "gol", "corner-awarded": "corner", "offside": "fuorigioco"}
PERIOD_START_S = {1: 0, 2: 2700, 3: 5400, 4: 6300}
PERIOD_END_MIN = {1: 45, 2: 90, 3: 105, 4: 120}


def _elapsed(period: int, value: float | None, display: str) -> float | None:
    """Seconds from the period's kickoff. ESPN counts from the match start and stops the clock at 45'/90':
    in stoppage time ("45'+2'") the minute written is the only measure (middle of that minute)."""
    added = re.search(r"\+(\d+)", display or "")
    if added and period in PERIOD_END_MIN:
        return (PERIOD_END_MIN[period] + int(added.group(1)) - 1) * 60 + 30 - PERIOD_START_S[period] // 60 * 60
    if value is None or period not in PERIOD_START_S:
        return None
    return max(0.0, float(value) - PERIOD_START_S[period])


def match_events(doc: dict[str, Any], home: dict[str, str]) -> list[dict[str, Any]]:
    """Goals, cards, substitutions (key events) and shots, corners, offsides (commentary), each with its period,
    seconds from the period's kickoff and side ("home" = ESPN's home team, `home` from home_team)."""
    out: list[dict[str, Any]] = []

    def side(team: dict[str, Any] | None) -> str:
        if not team:
            return ""
        if "id" in team:
            return "home" if str(team["id"]) == home["id"] else "away"
        if team.get("displayName"):   # the commentary names the team only
            return "home" if team["displayName"] == home["name"] else "away"
        return ""

    def add(source: str, kinds: dict[str, str], item: dict[str, Any], play: dict[str, Any]) -> None:
        kind = kinds.get(play.get("type", {}).get("type", ""))
        if not kind:
            return
        period = int(play.get("period", {}).get("number") or 0)
        clock = play.get("clock") or item.get("clock") or item.get("time") or {}
        display = clock.get("displayValue") or ""
        elapsed = _elapsed(period, clock.get("value"), display)
        if elapsed is None:
            return
        out.append({"source": source, "kind": kind, "period": period, "seconds": round(elapsed, 1), "minute": display,
                    "side": side(play.get("team") or item.get("team")), "text": (play.get("text") or item.get("text") or "").strip(),
                    "players": [p["athlete"]["displayName"] for p in (play.get("participants") or item.get("participants") or [])
                                if p.get("athlete", {}).get("displayName")]})

    for k in doc.get("keyEvents", []):
        add("key", _KEY_KINDS, k, k)
    for c in doc.get("commentary", []):
        if c.get("play"):
            add("commentary", _SHOT_KINDS, c, c["play"])
    # Goals are both key events and commentary: keep the key event.
    keys = {(e["period"], e["seconds"]) for e in out if e["source"] == "key" and e["kind"] == "gol"}
    out = [e for e in out if not (e["source"] == "commentary" and e["kind"] == "gol" and (e["period"], e["seconds"]) in keys)]
    return sorted(out, key=lambda e: (e["period"], e["seconds"]))


def home_team(doc: dict[str, Any]) -> dict[str, str]:
    """ESPN's home team: id and name."""
    for c in doc.get("header", {}).get("competitions", [{}])[0].get("competitors", []):
        if c.get("homeAway") == "home":
            return {"id": str(c.get("id") or c.get("team", {}).get("id")), "name": c.get("team", {}).get("displayName", "")}
    raise SourceError("ESPN: squadra di casa non trovata")


# Abbreviations often found in video file names → league.
_HINTS = {"sa": "serie_a", "seriea": "serie_a", "sb": "serie_b", "serieb": "serie_b", "ci": "coppa_italia",
          "coppaitalia": "coppa_italia", "ucl": "champions", "cl": "champions", "uel": "europa", "uecl": "conference",
          "pl": "premier_league", "epl": "premier_league", "laliga": "liga", "bl": "bundesliga", "l1": "ligue_1"}
_DATES = (re.compile(r"(?<!\d)(20\d{2})[-_. ]?(\d{2})[-_. ]?(\d{2})(?!\d)"), re.compile(r"(?<!\d)(\d{2})[-_.](\d{2})[-_.](20\d{2})(?!\d)"))


def _file_date(text: str) -> date | None:
    for k, rx in enumerate(_DATES):
        for m in rx.finditer(text):
            y, mo, d = (m.group(1), m.group(2), m.group(3)) if k == 0 else (m.group(3), m.group(2), m.group(1))
            try:
                return date(int(y), int(mo), int(d))
            except ValueError:
                continue
    return None


def _named(team: str, words: set[str]) -> bool:
    """The team is named in the file: all the words of its normalised name, or one long enough to tell it."""
    from .names import normalise

    parts = [w for w in normalise(team).split() if len(w) > 2]
    return bool(parts) and (all(w in words for w in parts) or any(len(w) >= 6 and w in words for w in parts))


def guess_from_name(name: str, cache_dir: Path) -> dict[str, Any]:
    """The match a video file is about, from its name ("FROSINONE-SASSUOLO-SA-G07-20261016-TACT.mp4"):
    the date in it, then the matches of that day (±1) whose two teams are both named."""
    stem = Path(name).stem
    day = _file_date(stem)
    words = set(re.sub(r"[^a-z0-9]+", " ", stem.lower()).split())
    if day is None:
        return {"date": None, "matches": []}
    hinted = [_HINTS[w] for w in words if w in _HINTS]
    order = list(dict.fromkeys(hinted + list(LEAGUES)))
    for league in order:
        found = []
        for offset in (0, -1, 1):
            try:
                day_matches = scoreboard(league, day + timedelta(days=offset), cache_dir)
            except SourceError:
                continue
            found += [m | {"league": league, "league_name": LEAGUES[league][1]}
                      for m in day_matches if _named(m["home"], words) and _named(m["away"], words)]
        if found:
            return {"date": day.isoformat(), "matches": found}
    return {"date": day.isoformat(), "matches": []}


# Box-score figures kept for the report: ESPN name → MatchMind key.
BOX = {"possessionPct": "possesso", "totalShots": "tiri", "shotsOnTarget": "tiri_in_porta", "wonCorners": "corner",
       "foulsCommitted": "falli", "offsides": "fuorigioco", "saves": "parate", "totalPasses": "passaggi",
       "accuratePasses": "passaggi_riusciti", "totalCrosses": "cross", "accurateCrosses": "cross_riusciti",
       "totalLongBalls": "lanci", "accurateLongBalls": "lanci_riusciti", "totalTackles": "contrasti",
       "effectiveTackles": "contrasti_vinti", "interceptions": "intercetti", "totalClearance": "respinte",
       "yellowCards": "gialli", "redCards": "rossi"}


def box_score(doc: dict[str, Any]) -> dict[str, dict[str, float]]:
    """Team id → the box-score figures of BOX."""
    out: dict[str, dict[str, float]] = {}
    for t in doc.get("boxscore", {}).get("teams", []):
        figures = {}
        for s in t.get("statistics", []):
            key = BOX.get(s.get("name", ""))
            try:
                if key:
                    figures[key] = float(s.get("displayValue"))
            except (TypeError, ValueError):
                continue
        out[str(t["team"]["id"])] = figures
    return out


def team_form(league: str, team: str, before: str | None, cache_dir: Path, logos_dir: Path | None = None, n: int = 5) -> dict[str, Any]:
    """The team's last `n` played matches in the competition (before a date, if given), with score, venue,
    box score for and against, formation, starters, scorers; plus the squad over those matches
    (starts, minutes, goals) and the team logo."""
    found = find_team(league, team, cache_dir)
    if found is None:
        raise SourceError(f"ESPN: squadra «{team}» non trovata in {LEAGUES[league][1]}")
    played = [m for m in schedule(league, found["id"], cache_dir) if m["played"] and (not before or m["date"] < before)]
    played.sort(key=lambda m: m["date"], reverse=True)
    matches = []
    warnings: list[str] = []
    squad: dict[str, dict[str, Any]] = {}
    formations: list[str] = []
    for m in played[:n]:
        home = m["home_id"] == found["id"]
        side = "home" if home else "away"
        reason = "dati ESPN non disponibili"
        try:
            doc = summary(league, m["id"], cache_dir)
            reason = "ESPN non ha le formazioni"
            lineups = lineup(doc)
            reason = "dati ESPN non leggibili"
            box = box_score(doc)
            events = match_events(doc, home_team(doc))
        except (SourceError, KeyError, ValueError, TypeError) as exc:
            # One match without rosters (or not readable) must not take the others away.
            opponent = m["away"] if home else m["home"]
            log.warning("ESPN team_form: match %s skipped: %s", m["id"], exc)
            warnings.append(f"Partita del {m['date']} contro {opponent} esclusa: {reason}.")
            continue
        mine = lineups[side]
        gf, ga = (m["home_goals"], m["away_goals"]) if home else (m["away_goals"], m["home_goals"])
        scorers = [e["players"][0] for e in events if e["kind"] == "gol" and e["side"] == side and e["players"]]
        if mine["formation"]:
            formations.append(mine["formation"])
        for p in mine["players"]:
            row = squad.setdefault(p["name"], {"name": p["name"], "number": p["number"], "role": p["role"], "starts": 0,
                                               "apps": 0, "minutes": 0, "goals": 0})
            row["starts"] += int(p["starter"])
            row["apps"] += int(p["minutes"] > 0)
            row["minutes"] += p["minutes"]
            row["role"] = row["role"] or p["role"]
        for s in scorers:
            if s in squad:
                squad[s]["goals"] += 1
        matches.append({
            "date": m["date"], "event_id": m["id"],
            "opponent": m["away"] if home else m["home"], "venue": "casa" if home else "trasferta",
            "goals_for": gf, "goals_against": ga,
            "result": "" if gf is None or ga is None else ("V" if gf > ga else "N" if gf == ga else "P"),
            "box_for": box.get(found["id"], {}), "box_against": box.get(m["away_id"] if home else m["home_id"], {}),
            "formation": mine["formation"], "starters": [p["name"] for p in mine["players"] if p["starter"]],
            "scorers": scorers,
        })
    logo_name = ""
    if logos_dir is not None and found.get("logo"):
        try:
            logo_name = logo(found["id"], found["logo"], logos_dir)
        except SourceError:
            pass
    players = sorted((p for p in squad.values() if p["apps"]), key=lambda p: (-p["minutes"], -p["starts"]))
    common = max(set(formations), key=formations.count) if formations else ""
    return {"team": found["name"], "team_id": found["id"], "league": league, "league_name": LEAGUES[league][1],
            "logo": logo_name, "matches": matches, "players": players, "formations": formations, "formation": common,
            "warnings": warnings}
