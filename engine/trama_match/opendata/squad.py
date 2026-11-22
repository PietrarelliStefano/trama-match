"""The squad page of the team report: ESPN roster (bio), the league season so far (minutes, goals, shots…
from the match sheets), FotMob for what ESPN lacks (preferred foot, coach), and the next match.

Every source is optional except the ESPN roster: what cannot be read becomes a warning and an empty cell
the analyst fills in the report. Everything is cached like the rest of opendata.
"""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

from . import SourceError, espn, fotmob
from .names import similarity

log = logging.getLogger(__name__)

ROLE_ORDER = {"G": 0, "D": 1, "M": 2, "F": 3}
FOTMOB_PLAYERS_MAX = 40   # player pages read per team (each one cached for months)


def _plain(name: str) -> str:
    import unicodedata

    return "".join(c for c in unicodedata.normalize("NFD", name.lower()) if not unicodedata.combining(c)).strip()


def _find(name: str, table: dict[str, Any]) -> Any:
    if name in table:
        return table[name]
    plain = _plain(name)
    for k, v in table.items():
        if _plain(k) == plain:
            return v
    best = max(table, key=lambda k: similarity(k, name), default=None)
    return table[best] if best is not None and similarity(best, name) >= 0.85 else None


def merge(roster: list[dict[str, Any]], season: dict[str, dict[str, Any]], bios: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    """One row per roster player: bio (ESPN, FotMob where ESPN has nothing), season figures, injuries."""
    rows = []
    for p in roster:
        s = _find(p["name"], season) or {}
        b = bios.get(p["name"]) or {}
        role = espn.detailed_role(s.get("positions") or {}) or p.get("role_it", "")
        rows.append({
            "name": p["name"], "number": p.get("number"), "position": p.get("position", ""), "role": role,
            "birth": p.get("birth") or b.get("birth"), "age": p.get("age"),
            "country": p.get("country") or "", "nationality": p.get("nationality") or b.get("country") or "",
            "height": p.get("height") or b.get("height"), "foot": b.get("foot") or "",
            "apps": s.get("apps", 0), "starts": s.get("starts", 0), "minutes": s.get("minutes", 0),
            "goals": s.get("goals", 0), "assists": s.get("assists", 0), "shots": s.get("shots", 0),
            "on_target": s.get("on_target", 0), "fouls_won": s.get("fouls_won", 0),
            "yellow": s.get("yellow", 0), "red": s.get("red", 0),
            "injured": "; ".join(p.get("injuries") or []),
        })
    rows.sort(key=lambda r: (ROLE_ORDER.get(r["position"], 4), -r["minutes"], r["number"] or 99))
    return rows


def team_squad(league: str, team: str, before: str | None, cache_dir: Path, logos_dir: Path | None = None) -> dict[str, Any]:
    found = espn.find_team(league, team, cache_dir)
    if found is None:
        raise SourceError(f"ESPN: squadra «{team}» non trovata in {espn.LEAGUES[league][1]}")
    team_id = found["id"]
    warnings: list[str] = []
    sources = ["ESPN"]
    roster = espn.roster(league, team_id, cache_dir)
    try:
        season = espn.season_figures(league, team_id, before, cache_dir)
    except SourceError as exc:
        log.warning("season figures: %s", exc)
        season = {"matches": 0, "players": {}}
        warnings.append("Presenze e minuti della stagione non disponibili (ESPN).")
    # FotMob: coach and preferred foot, from the team's last match.
    coach = ""
    bios: dict[str, dict[str, Any]] = {}
    played = sorted((m for m in espn.schedule(league, team_id, cache_dir) if m["played"] and (not before or m["date"] < before)),
                    key=lambda m: m["date"], reverse=True)
    if played:
        last = played[0]
        side = "home" if last["home_id"] == team_id else "away"
        try:
            people = fotmob.team_people(last["home"], last["away"], last["date"], side, cache_dir)
            if people:
                coach = people["coach"]
                for p in roster[:FOTMOB_PLAYERS_MAX * 2]:
                    if len(bios) >= FOTMOB_PLAYERS_MAX:
                        break
                    match = fotmob.match_player(p["name"], p.get("number"), people["players"])
                    if match:
                        try:
                            bios[p["name"]] = fotmob.player_bio(fotmob.player(match["id"], cache_dir))
                        except SourceError:
                            continue
                sources.append("FotMob")
            else:
                warnings.append("FotMob: partita non trovata, piede e allenatore da inserire a mano.")
        except (SourceError, KeyError, ValueError, TypeError) as exc:
            log.warning("fotmob people: %s", exc)
            warnings.append("FotMob non raggiungibile: piede preferito e allenatore da inserire a mano.")
    nxt = None
    try:
        nxt = espn.next_match(league, team_id, before and _day_before(before), cache_dir)
    except SourceError:
        warnings.append("Prossima partita non disponibile (ESPN).")
    colour = ""
    logo_name = ""
    if logos_dir is not None:
        logos = {t["id"]: t["logo"] for t in espn.teams(league, cache_dir)}
        for tid, key in ((team_id, None), *(((nxt["home_id"], "home_logo"), (nxt["away_id"], "away_logo")) if nxt else ())):
            if not logos.get(tid):
                continue
            try:
                name = espn.logo(tid, logos[tid], logos_dir)
            except SourceError:
                continue
            if key is None:
                logo_name = name
            elif nxt is not None:
                nxt[key] = name
    roster_doc_colour = _roster_colour(league, team_id, cache_dir)
    colour = roster_doc_colour or colour
    return {
        "team": found["name"], "team_id": team_id, "league": league, "league_name": espn.LEAGUES[league][1],
        "color": colour, "logo": logo_name, "coach": coach, "next": nxt, "season_matches": season["matches"],
        "players": merge(roster, season["players"], bios), "warnings": warnings, "sources": sources,
    }


def _day_before(iso: str) -> str:
    from datetime import date, timedelta

    try:
        return (date.fromisoformat(iso[:10]) - timedelta(days=1)).isoformat()
    except ValueError:
        return iso


def _roster_colour(league: str, team_id: str, cache_dir: Path) -> str:
    import json
    import re

    path = cache_dir / f"espn_{espn.LEAGUES[league][0]}_roster_{team_id}.json"
    try:
        value = str(json.loads(path.read_text(encoding="utf-8")).get("team", {}).get("color") or "")
    except (OSError, ValueError, AttributeError):
        return ""
    return f"#{value.lower()}" if re.fullmatch(r"[0-9a-fA-F]{6}", value) else ""
