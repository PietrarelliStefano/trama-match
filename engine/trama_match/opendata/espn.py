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

from . import SourceError, fetch, saved_before_day_ended, season_start
from .names import similarity

log = logging.getLogger(__name__)

BASE = "https://site.api.espn.com/apis/site/v2/sports/soccer"
SAME_TEAM = 0.72
FULL_TIME_MIN = 90
EXTRA_TIME_MIN = 120   # a match that went to extra time (periods 3 and 4; 5 = penalties)
NO_ROSTER_RETRY_S = 120   # a finished match saved before ESPN had its line-ups is asked again this soon
NEAR_DAYS = 2             # a match this close to the date of the project needs no wider search
PENDING_RETRY_S = 6 * 3600   # a past day with matches not marked finished (postponed?) is asked again this often

# Trama Match league id → (ESPN league slug, name). ESPN also covers what Understat does not (Serie B, cups).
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

# ESPN position → Trama Match role letter (P, D, C, A).
_ROLES = {"G": "P", "GK": "P"}
_DEFENCE = ("CD", "CB", "LB", "RB", "LWB", "RWB", "SW", "D")
_MIDFIELD = ("DM", "CM", "AM", "LM", "RM", "M")
# ESPN's wingers of a 4-3-3 are LF / RF (left and right forward).
_ATTACK = ("F", "CF", "LW", "RW", "LF", "RF", "ST", "S")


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
        "home_short": str(sides["home"]["team"].get("abbreviation") or ""), "away_short": str(sides["away"]["team"].get("abbreviation") or ""),
        "home_id": str(sides["home"]["team"]["id"]), "away_id": str(sides["away"]["team"]["id"]),
        "home_goals": goals(sides["home"]), "away_goals": goals(sides["away"]), "played": played,
        "home_color": colour(sides["home"]), "away_color": colour(sides["away"]),
        "venue": (comp.get("venue") or {}).get("fullName", ""),
        "kickoff": e["date"] if "T" in e["date"] and e.get("timeValid", True) else "",
        "city": ((comp.get("venue") or {}).get("address") or {}).get("city", ""),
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
        out.append({"id": str(team["id"]), "name": team["displayName"], "short": str(team.get("abbreviation") or ""), "logo": ((team.get("logos") or [{}])[0] or {}).get("href", "")})
    return out


def schedule(league: str, team_id: str, cache_dir: Path, season: int | None = None) -> list[dict[str, Any]]:
    """The team's matches of a season in the league (`season` = the year it starts; none = the current one)."""
    if not team_id.isdigit():
        raise SourceError("Squadra ESPN non valida")
    slug = _slug(league)
    query, tag = (f"?season={season}", f"_{season}") if season else ("", "")
    doc = _get(f"{BASE}/{slug}/teams/{team_id}/schedule{query}", cache_dir / f"espn_{slug}_schedule_{team_id}{tag}.json", max_age=3600)
    return [m for m in (_match(e) for e in doc.get("events", [])) if m]


def find_team(league: str, name: str, cache_dir: Path) -> dict[str, str] | None:
    scored = sorted(((similarity(name, t["name"]), t) for t in teams(league, cache_dir)), key=lambda x: -x[0])
    return scored[0][1] if scored and scored[0][0] >= SAME_TEAM else None


def _between(pool: list[dict[str, Any]], home: str, away: str, league: str) -> list[dict[str, Any]]:
    """The played matches of the pool between the two teams, either way round (one entry per match)."""
    out: dict[str, dict[str, Any]] = {}
    for m in pool:
        if not m["played"]:
            continue
        straight = min(similarity(home, m["home"]), similarity(away, m["away"]))
        crossed = min(similarity(home, m["away"]), similarity(away, m["home"]))
        best = max(straight, crossed)
        if best >= SAME_TEAM:
            out[m["id"]] = {**m, "swapped": crossed > straight, "score": round(best, 2),
                            "league": league, "league_name": LEAGUES[league][1]}
    return list(out.values())


def _days_apart(a: str, b: str) -> int:
    return abs((date.fromisoformat(a) - date.fromisoformat(b)).days)


def candidates(league: str, home: str, away: str, day: str | None, cache_dir: Path, limit: int = 8) -> list[dict[str, Any]]:
    """Played matches between the two teams in a league, either way round, nearest to the date first (without a
    date: the latest first). The days around the date come first; when they have none, the whole season does:
    the date of a match created by hand is often the day it was created."""
    failed: SourceError | None = None
    if day:
        d = date.fromisoformat(day)
        pool, errors = [], []
        for k in range(-NEAR_DAYS, NEAR_DAYS + 1):
            try:
                pool += scoreboard(league, d + timedelta(days=k), cache_dir)
            except SourceError as exc:   # one day not readable: the others may still have the match
                errors.append(exc)
        out = _between(pool, home, away, league)
        if out:
            return sorted(out, key=lambda m: _days_apart(m["date"], day))[:limit]
        if len(errors) == 2 * NEAR_DAYS + 1:
            failed = errors[0]
    out = _season_matches(league, home, away, day, cache_dir, failed)
    if day:
        out.sort(key=lambda m: _days_apart(m["date"], day))
    else:
        out.sort(key=lambda m: m["date"], reverse=True)
    return out[:limit]


def _season_matches(league: str, home: str, away: str, day: str | None, cache_dir: Path,
                    failed: SourceError | None) -> list[dict[str, Any]]:
    """The two teams' matches in the season of the date (none: the current one), else in the one before.
    `failed` = the days around the date could not be read: raised when the season cannot be read either."""
    try:
        team = find_team(league, home, cache_dir) or find_team(league, away, cache_dir)
    except SourceError as exc:
        raise failed or exc
    if team is None:
        if failed:
            raise failed
        if day:
            return []
        raise SourceError(f"ESPN: squadra «{home}» non trovata in questo campionato")
    when = date.fromisoformat(day) if day else datetime.now(timezone.utc).date()
    start = season_start((when.year, when.month))
    current = season_start((date.today().year, date.today().month))
    out: list[dict[str, Any]] = []
    for season in (start, start - 1):
        try:
            out = _between(schedule(league, team["id"], cache_dir, None if season == current else season), home, away, league)
        except SourceError as exc:
            if season == start:
                raise failed or exc
            break
        if out:
            break
    return out


def search(league: str, home: str, away: str, day: str | None, cache_dir: Path) -> list[dict[str, Any]]:
    """The matches between two teams for the analyst to choose from: in the competition asked, and when it has none
    (or none was asked) in every competition that lists both teams."""
    first: SourceError | None = None
    found: list[dict[str, Any]] = []
    if league:
        try:
            found = candidates(league, home, away, day, cache_dir)
        except SourceError as exc:
            first = exc
        if found:
            return found
    read = bool(league) and first is None
    for other in LEAGUES:
        if other == league:
            continue
        try:
            if not (find_team(other, home, cache_dir) and find_team(other, away, cache_dir)):
                read = True
                continue
            found += candidates(other, home, away, day, cache_dir)
            read = True
        except SourceError as exc:   # one competition not readable: the others may have the match
            first = first or exc
    if not found and not read and first:
        raise first
    found.sort(key=(lambda m: _days_apart(m["date"], day)) if day else (lambda m: -date.fromisoformat(m["date"]).toordinal()))
    return found[:8]


def _completed(doc: dict[str, Any]) -> bool:
    return bool(doc.get("header", {}).get("competitions", [{}])[0].get("status", {}).get("type", {}).get("completed"))


def _has_rosters(doc: dict[str, Any]) -> bool:
    """Both teams have players: ESPN closes a match some time before (or without) publishing its line-ups."""
    with_players = [t for t in doc.get("rosters") or [] if isinstance(t, dict) and t.get("roster")]
    return len(with_players) >= 2


def summary(league: str, event_id: str, cache_dir: Path) -> dict[str, Any]:
    """Everything about one match (rosters, key events, commentary, box score)."""
    if not event_id.isdigit():
        raise SourceError("Partita ESPN non valida")
    cache = cache_dir / f"espn_summary_{event_id}.json"
    max_age = 3600.0
    if cache.is_file():
        try:
            kept = json.loads(cache.read_text(encoding="utf-8"))
            if _completed(kept) and _has_rosters(kept):
                return kept   # a finished match with its line-ups does not change: no need to ask again
            if not _has_rosters(kept):
                max_age = NO_ROSTER_RETRY_S   # saved before the line-ups were out: they may be there now
        except (ValueError, AttributeError, IndexError, TypeError):
            max_age = 0
    return _get(f"{BASE}/{_slug(league)}/summary?event={event_id}", cache, max_age=max_age)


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
    for team in doc.get("rosters") or []:
        side = team.get("homeAway")
        if side not in ("home", "away"):
            continue
        # A row without a name, or a field ESPN left empty (null), must not take the whole roster away.
        roster = [p for p in team.get("roster") or [] if isinstance(p, dict) and (p.get("athlete") or {}).get("displayName")]
        by_name = {p["athlete"]["displayName"]: p for p in roster}
        players = []
        for p in roster:
            sub_in = sub_out = red = None
            for play in p.get("plays") or []:
                minute = _minute((play.get("clock") or {}).get("displayValue"))
                if play.get("substitution"):
                    if p.get("subbedIn") and sub_in is None:
                        sub_in = minute
                    elif p.get("subbedOut"):
                        sub_out = minute
                if play.get("redCard"):
                    red = minute
            position = (p.get("position") or {}).get("abbreviation") or ""
            replaces = p.get("subbedInFor")
            if position == "SUB" and isinstance(replaces, dict):
                # A substitute takes the role of the player he replaced.
                replaced = by_name.get((replaces.get("athlete") or {}).get("displayName") or "")
                position = ((replaced.get("position") or {}).get("abbreviation") or "") if replaced else ""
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
                "order": (int(p["formationPlace"]) if str(p.get("formationPlace") or "").isdigit() else 99) if starter else 100 + (sub_in or 99),
            })
        players.sort(key=lambda x: (not x["starter"], x["order"], x["sub_in"] is None))
        out[side] = {
            "team": team["team"]["displayName"], "team_id": str(team["team"]["id"]),
            "formation": team.get("formation") or "", "players": players,
            "logo": team["team"].get("logo") or (team["team"].get("logos") or [{}])[0].get("href", ""),
        }
    # A team listed without players is no line-up: importing it would empty the roster already there.
    if set(out) != {"home", "away"} or not all(t["players"] for t in out.values()):
        raise SourceError("ESPN: formazioni non ancora disponibili per questa partita")
    return out


def _team_colour(matches: list[dict[str, Any]], team_id: str) -> str:
    for m in matches:
        colour = m.get("home_color") if m.get("home_id") == team_id else m.get("away_color") if m.get("away_id") == team_id else ""
        if colour:
            return colour
    return ""


def logo(team_id: str, url: str, logos_dir: Path) -> str:
    """Downloads a team logo once; returns its file name in `logos_dir`."""
    if not team_id.isdigit() or not url.startswith("https://a.espncdn.com/"):
        raise SourceError("Logo non valido")
    name = f"espn-{team_id}.png"
    fetch(url, logos_dir / name, max_age=365 * 24 * 3600, timeout=20)
    return name


# ESPN play types → Trama Match kinds of match event.
_KEY_KINDS = {"goal": "gol", "own-goal": "gol", "penalty---scored": "gol", "yellow-card": "giallo", "red-card": "rosso",
              "substitution": "cambio"}
_SHOT_KINDS = {"shot-on-target": "tiro_porta", "shot-off-target": "tiro_fuori", "shot-blocked": "tiro_respinto",
               "goal": "gol", "corner-awarded": "corner", "offside": "fuorigioco"}


def _play_type(play: dict[str, Any]) -> str:
    """ESPN's type of a play; "goal---header", "goal---volley", "goal---free-kick"… are all goals."""
    kind = (play.get("type") or {}).get("type") or ""
    return "goal" if kind.startswith("goal---") else kind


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
        kind = kinds.get(_play_type(play))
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


def match_day(doc: dict[str, Any]) -> str:
    """The day of the match in Italian time ("" when ESPN does not say)."""
    comp = ((doc.get("header") or {}).get("competitions") or [{}])[0]
    raw = str(comp.get("date") or "")
    return local_kickoff(raw)[0] or (raw[:10] if re.fullmatch(r"\d{4}-\d{2}-\d{2}", raw[:10]) else "")


def same_day(a: str, b: str) -> bool:
    """The same day, or the one next to it (a late kick-off far from Italy)."""
    try:
        return _days_apart(a, b) <= 1
    except ValueError:
        return False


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


def _named_in(m: dict[str, Any], words: set[str]) -> bool:
    """Both teams are in the file name, by name or by ESPN's abbreviation ("TOR-LAZ")."""
    return all(_named(m[side], words) or (len(m.get(f"{side}_short") or "") >= 3 and m[f"{side}_short"].lower() in words)
               for side in ("home", "away"))


def _season_guess(words: set[str], order: list[str], cache_dir: Path) -> list[dict[str, Any]]:
    """Without a date in the name: this season's played matches between the two teams it names, latest first."""
    for league in order:
        try:
            named = [t for t in teams(league, cache_dir) if _named(t["name"], words)]
            if len(named) != 2:
                continue
            found = candidates(league, named[0]["name"], named[1]["name"], None, cache_dir)
        except SourceError:
            continue
        if found:
            return [{**m, "swapped": False} for m in found]
    return []


def guess_from_name(name: str, cache_dir: Path) -> dict[str, Any]:
    """The match a video file is about, from its name ("FROSINONE-SASSUOLO-SA-G07-20261016-TACT.mp4"):
    the date in it, then the matches of that day (±1) whose two teams are both named."""
    stem = Path(name).stem
    day = _file_date(stem)
    words = set(re.sub(r"[^a-z0-9]+", " ", stem.lower()).split())
    hinted = [_HINTS[w] for w in words if w in _HINTS]
    order = list(dict.fromkeys(hinted + list(LEAGUES)))
    if day is None:
        return {"date": None, "matches": _season_guess(words, order, cache_dir)}
    for league in order:
        found = []
        for offset in (0, -1, 1):
            try:
                day_matches = scoreboard(league, day + timedelta(days=offset), cache_dir)
            except SourceError:
                continue
            found += [m | {"league": league, "league_name": LEAGUES[league][1]}
                      for m in day_matches if _named_in(m, words)]
        if found:
            return {"date": day.isoformat(), "matches": found}
    return {"date": day.isoformat(), "matches": []}


# Box-score figures kept for the report: ESPN name → Trama Match key.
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
    season = schedule(league, found["id"], cache_dir)
    played = [m for m in season if m["played"] and (not before or m["date"] < before)]
    played.sort(key=lambda m: m["date"], reverse=True)
    try:
        days = matchdays(season, fixtures(league, found["id"], cache_dir))
    except SourceError:
        days = matchdays(season, [])
    matches = []
    warnings: list[str] = []
    squad: dict[str, dict[str, Any]] = {}
    formations: list[str] = []
    for m in played[:n]:
        home = m["home_id"] == found["id"]
        side = "home" if home else "away"
        mine: dict[str, Any] = {"formation": "", "players": []}
        box: dict[str, dict[str, float]] = {}
        events: list[dict[str, Any]] = []
        sheet = None
        reason = "dati ESPN non disponibili"
        try:
            doc = summary(league, m["id"], cache_dir)
            reason = "ESPN non ha le formazioni"
            mine = lineup(doc)[side]
            reason = "dati ESPN non leggibili"
            box = box_score(doc)
            events = match_events(doc, home_team(doc))
            sheet = match_sheet(doc, side)
        except (SourceError, KeyError, ValueError, TypeError, AttributeError, IndexError) as exc:
            # One match without rosters (or not readable) must not take the others away, nor leave the report:
            # its result stays and the analyst can write the formation.
            opponent = m["away"] if home else m["home"]
            log.warning("ESPN team_form: match %s incomplete: %s", m["id"], exc)
            warnings.append(f"Partita del {italian_date(m['date'])} contro {opponent} senza formazione: {reason}. "
                            "Puoi scriverla in «Formazioni».")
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
            "scorers": scorers, "sheet": sheet, "matchday": days.get(m["id"]), "venue_name": m.get("venue", ""),
            "home": m["home"], "away": m["away"],
        })
    logo_name = ""
    if logos_dir is not None and found.get("logo"):
        try:
            logo_name = logo(found["id"], found["logo"], logos_dir)
        except SourceError:
            pass
    players = sorted((p for p in squad.values() if p["apps"]), key=lambda p: (-p["minutes"], -p["starts"]))
    common = max(set(formations), key=formations.count) if formations else ""
    return {"team": found["name"], "team_id": found["id"], "team_color": _team_colour(season, found["id"]), "league": league, "league_name": LEAGUES[league][1],
            "logo": logo_name, "matches": matches, "players": players, "formations": formations, "formation": common,
            "warnings": warnings}


# -- team report: squad bio, season figures, match sheets, next match -------------------------

INCH_CM = 2.54
# ESPN's position names (roster) → Italian role as the analyst writes it.
POSITION_IT = {"G": "Portiere", "D": "Difensore", "M": "Centrocampista", "F": "Attaccante"}
# Detailed match positions → Italian role (from the match sheets, more precise than the roster's G/D/M/F).
DETAIL_IT = {
    "G": "Portiere", "GK": "Portiere", "CD": "Difensore centrale", "CB": "Difensore centrale", "SW": "Difensore centrale",
    "LB": "Terzino sinistro", "RB": "Terzino destro", "LWB": "Esterno sinistro", "RWB": "Esterno destro",
    "DM": "Mediano", "CM": "Centrocampista", "LM": "Esterno sinistro", "RM": "Esterno destro", "AM": "Trequartista",
    "LW": "Ala sinistra", "RW": "Ala destra", "LF": "Ala sinistra", "RF": "Ala destra", "F": "Punta centrale", "CF": "Punta centrale", "ST": "Punta centrale",
}


def parse_roster(doc: dict[str, Any]) -> list[dict[str, Any]]:
    """Squad of a team (ESPN /teams/<id>/roster): bio and this season's figures in the league, as ESPN gives them.
    Missing values stay None: the analyst fills them in the report."""
    out = []
    for a in doc.get("athletes") or []:
        if not isinstance(a, dict) or not a.get("displayName"):
            continue
        stats: dict[str, float] = {}
        for cat in ((a.get("statistics") or {}).get("splits") or {}).get("categories") or []:
            for s in cat.get("stats") or []:
                try:
                    stats[s["name"]] = float(s.get("value"))
                except (KeyError, TypeError, ValueError):
                    continue
        height = a.get("height")
        try:
            height_cm = round(float(height) * INCH_CM) if height else None
        except (TypeError, ValueError):
            height_cm = None
        birth = str(a.get("dateOfBirth") or "")[:10] or None
        country = (a.get("citizenshipCountry") or {}).get("abbreviation") or ""
        position = (a.get("position") or {}).get("abbreviation") or ""
        jersey = str(a.get("jersey") or "")
        injuries = []
        for inj in a.get("injuries") or []:
            if isinstance(inj, dict):
                injuries.append(str(inj.get("status") or inj.get("type", {}).get("description") or "infortunato"))
        out.append({
            "espn_id": str(a.get("id") or ""), "name": a["displayName"],
            "number": int(jersey) if jersey.isdigit() else None,
            "position": position, "role_it": POSITION_IT.get(position, ""),
            "birth": birth, "age": a.get("age") if isinstance(a.get("age"), int) else None,
            "height": height_cm if height_cm and 140 <= height_cm <= 215 else None,
            "nationality": a.get("citizenship") or "", "country": country,
            "season_apps": int(stats["appearances"]) if "appearances" in stats else None,
            "season_goals": int(stats["totalGoals"]) if "totalGoals" in stats else None,
            "season_assists": int(stats["goalAssists"]) if "goalAssists" in stats else None,
            "injuries": injuries,
        })
    return out


def roster(league: str, team_id: str, cache_dir: Path) -> list[dict[str, Any]]:
    if not team_id.isdigit():
        raise SourceError("Squadra ESPN non valida")
    slug = _slug(league)
    doc = _get(f"{BASE}/{slug}/teams/{team_id}/roster", cache_dir / f"espn_{slug}_roster_{team_id}.json", max_age=24 * 3600)
    return parse_roster(doc)


def fixtures(league: str, team_id: str, cache_dir: Path) -> list[dict[str, Any]]:
    """The team's matches still to play in the league (with kick-off time in UTC)."""
    if not team_id.isdigit():
        raise SourceError("Squadra ESPN non valida")
    slug = _slug(league)
    doc = _get(f"{BASE}/{slug}/teams/{team_id}/schedule?fixture=true", cache_dir / f"espn_{slug}_fixtures_{team_id}.json",
               max_age=6 * 3600)
    out = []
    for e in doc.get("events", []):
        m = _match(e)
        if m:
            out.append(m)
    return out


_MONTHS = ["gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio", "agosto", "settembre", "ottobre",
           "novembre", "dicembre"]
_DAYS = ["Lunedì", "Martedì", "Mercoledì", "Giovedì", "Venerdì", "Sabato", "Domenica"]


def local_kickoff(iso: str, tz: str = "Europe/Rome") -> tuple[str, str]:
    """(date YYYY-MM-DD, time HH:MM) of an ESPN UTC time, in Italian time. ("", "") if not readable."""
    try:
        from zoneinfo import ZoneInfo

        when = datetime.fromisoformat(iso.replace("Z", "+00:00")).astimezone(ZoneInfo(tz))
    except (ValueError, KeyError, ImportError):
        return "", ""
    return when.date().isoformat(), when.strftime("%H:%M")


def italian_day(day: str) -> str:
    """"2026-11-22" → "Domenica 22 novembre 2026"."""
    try:
        d = date.fromisoformat(day)
    except ValueError:
        return day
    return f"{_DAYS[d.weekday()]} {d.day} {_MONTHS[d.month - 1]} {d.year}"


def italian_date(day: str) -> str:
    """"2026-11-22" → "22/11/2026"."""
    y, _, rest = day.partition("-")
    m, _, d = rest.partition("-")
    return f"{d}/{m}/{y}" if y and m and d else day


def matchdays(played: list[dict[str, Any]], upcoming: list[dict[str, Any]]) -> dict[str, int]:
    """Event id → matchday of the team (its n-th match of the league season, by date)."""
    seen: dict[str, dict[str, Any]] = {}
    for m in played + upcoming:
        seen.setdefault(m["id"], m)
    ordered = sorted(seen.values(), key=lambda m: (m.get("kickoff") or m["date"]))
    return {m["id"]: k + 1 for k, m in enumerate(ordered)}


def next_match(league: str, team_id: str, after: str | None, cache_dir: Path) -> dict[str, Any] | None:
    """The team's first league match after `after` (or from today): opponent, venue, time, matchday."""
    upcoming = fixtures(league, team_id, cache_dir)
    played = schedule(league, team_id, cache_dir)
    days = matchdays(played, upcoming)
    start = after or datetime.now(timezone.utc).date().isoformat()
    pool = sorted((m for m in played + upcoming if m["date"] > start), key=lambda m: m["date"])
    if not pool:
        return None
    m = pool[0]
    home = m["home_id"] == team_id
    day, time_ = local_kickoff(m.get("kickoff") or "") if m.get("kickoff") else (m["date"], "")
    return {
        "event_id": m["id"], "date": day or m["date"], "time": time_, "home": m["home"], "away": m["away"],
        "home_id": m["home_id"], "away_id": m["away_id"], "home_color": m.get("home_color", ""),
        "away_color": m.get("away_color", ""), "team_is_home": home, "stadium": m.get("venue", ""),
        "city": m.get("city", ""), "matchday": days.get(m["id"]), "competition": LEAGUES[league][1],
    }


def _player_stats(entry: dict[str, Any]) -> dict[str, float]:
    out = {}
    for s in entry.get("stats") or []:
        try:
            out[s["name"]] = float(s.get("value"))
        except (KeyError, TypeError, ValueError):
            continue
    return out


# How a goal was scored, from ESPN's play type (the report's «come nascono i gol»); "" = any other goal.
GOAL_HOW = {"penalty---scored": "rigore", "own-goal": "autogol", "goal---header": "testa", "goal---free-kick": "punizione"}


def goal_how(play_type: str) -> str:
    return GOAL_HOW.get(play_type, "")


def match_sheet(doc: dict[str, Any], side: str) -> dict[str, Any]:
    """What the report draws of one match for the team on `side`: both line-ups with positions, the substitutions
    with minutes, the goals (own goals and penalties marked), per-player figures of the team."""
    lu = lineup(doc)
    home = home_team(doc)
    other = "away" if side == "home" else "home"
    figures: dict[str, dict[str, float]] = {}
    for team in doc.get("rosters") or []:
        if team.get("homeAway") == side:
            for p in team.get("roster") or []:
                name = (p.get("athlete") or {}).get("displayName")
                if name:
                    figures[name] = _player_stats(p)
    subs, goals = [], []
    for k in doc.get("keyEvents") or []:
        kind = _play_type(k)
        raw_kind = (k.get("type") or {}).get("type") or ""
        team = k.get("team") or {}
        who = "home" if str(team.get("id", "")) == home["id"] else "away" if team else ""
        names = [p["athlete"]["displayName"] for p in k.get("participants") or [] if p.get("athlete", {}).get("displayName")]
        minute = (k.get("clock") or {}).get("displayValue", "")
        period = int((k.get("period") or {}).get("number") or 0)
        if kind == "substitution" and len(names) == 2:
            subs.append({"minute": minute, "period": period, "side": who, "in": names[0], "out": names[1],
                         "seconds": _elapsed(period, (k.get("clock") or {}).get("value"), minute)})
        elif kind in ("goal", "own-goal", "penalty---scored") and names:
            goals.append({"minute": minute, "player": names[0], "side": who, "own": kind == "own-goal",
                          "penalty": kind == "penalty---scored", "how": goal_how(raw_kind)})
    return {
        "home": lu["home"]["team"], "away": lu["away"]["team"], "side": side,
        "formation": lu[side]["formation"], "opp_formation": lu[other]["formation"],
        "players": [{**p, "figures": figures.get(p["name"], {})} for p in lu[side]["players"]],
        "opponents": [{k: p[k] for k in ("name", "number", "role", "pos", "starter", "sub_in", "sub_out")} for p in lu[other]["players"]],
        "subs": subs, "goals": goals,
    }


SEASON_MAX = 40   # league matches read for the season figures (a whole season)


def season_figures(league: str, team_id: str, before: str | None, cache_dir: Path) -> dict[str, Any]:
    """Each player's league season so far (before a date): appearances, starts, minutes, goals, assists, shots,
    shots on target, fouls won, cards; from the match sheets (finished matches are cached for good)."""
    played = [m for m in schedule(league, team_id, cache_dir) if m["played"] and (not before or m["date"] < before)]
    played.sort(key=lambda m: m["date"])
    players: dict[str, dict[str, Any]] = {}
    read = 0
    for m in played[-SEASON_MAX:]:
        side = "home" if m["home_id"] == team_id else "away"
        try:
            sheet = match_sheet(summary(league, m["id"], cache_dir), side)
        except (SourceError, KeyError, ValueError, TypeError, IndexError) as exc:
            log.warning("ESPN season_figures: match %s skipped: %s", m["id"], exc)
            continue
        read += 1
        for p in sheet["players"]:
            row = players.setdefault(p["name"], {"name": p["name"], "apps": 0, "starts": 0, "minutes": 0, "goals": 0,
                                                 "assists": 0, "shots": 0, "on_target": 0, "fouls_won": 0,
                                                 "yellow": 0, "red": 0, "positions": {}})
            if p["minutes"] <= 0:
                continue
            f = p["figures"]
            row["apps"] += 1
            row["starts"] += int(p["starter"])
            row["minutes"] += p["minutes"]
            row["goals"] += int(f.get("totalGoals", 0))
            row["assists"] += int(f.get("goalAssists", 0))
            row["shots"] += int(f.get("totalShots", 0))
            row["on_target"] += int(f.get("shotsOnTarget", 0))
            row["fouls_won"] += int(f.get("foulsSuffered", 0))
            row["yellow"] += int(f.get("yellowCards", 0))
            row["red"] += int(f.get("redCards", 0))
            if p.get("pos"):
                row["positions"][p["pos"]] = row["positions"].get(p["pos"], 0) + 1
    return {"matches": read, "players": players}


def detailed_role(positions: dict[str, int]) -> str:
    """The Italian role of the position a player played most ("CD-L" → "Difensore centrale")."""
    if not positions:
        return ""
    top = max(positions.items(), key=lambda kv: kv[1])[0]
    return DETAIL_IT.get(top.split("-")[0].upper(), "")
