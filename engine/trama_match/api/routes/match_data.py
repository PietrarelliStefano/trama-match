"""Open data about the match and the teams: ESPN, FotMob, Understat line-ups, football-data form, logos."""

from __future__ import annotations

import json
import logging
import re
import time
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import FileResponse

from ... import media, opendata
from ...opendata import espn, fotmob
from ...opendata import form as opendata_form
from ...opendata import lineups as opendata_lineups
from ...opendata.names import similarity
from ..context import Context
from ..models import EspnImportIn, LineupImportIn, VideoGuessIn

log = logging.getLogger("trama_match.api")

# After FotMob did not answer for a match, how long before it is asked again.
FOTMOB_RETRY_S = 600


def register(app: FastAPI, ctx: Context) -> None:
    store = ctx.store
    opendata_cache = ctx.opendata_cache
    logos_dir = ctx.logos_dir
    fotmob_retry_after = ctx.fotmob_retry_after

    def _season(season: int | None) -> int:
        if season is not None:
            return season
        from datetime import date

        today = date.today()
        return opendata.season_start((today.year, today.month))

    @app.get("/api/opendata/leagues")
    def opendata_leagues() -> dict[str, Any]:
        return {"leagues": [{"id": l.id, "name": l.name} for l in opendata.LEAGUES.values()], "season": _season(None)}

    @app.get("/api/opendata/{league}/teams")
    def opendata_teams(league: str, season: int | None = None) -> dict[str, Any]:
        if league not in opendata.LEAGUES:
            raise HTTPException(404, "Campionato non disponibile")
        try:
            return {"teams": opendata_form.teams(league, _season(season), opendata_cache)}
        except opendata.SourceError as exc:
            raise HTTPException(502, f"Dati aperti non raggiungibili (serve Internet la prima volta): {exc}") from exc

    @app.get("/api/opendata/{league}/form")
    def opendata_recent(league: str, team: str, season: int | None = None, n: int = Query(5, ge=1, le=10),
                        before: str | None = None) -> dict[str, Any]:
        if league not in opendata.LEAGUES:
            raise HTTPException(404, "Campionato non disponibile")
        try:
            return opendata_form.recent(league, _season(season), team, opendata_cache, n, before)
        except opendata.SourceError as exc:
            raise HTTPException(502, f"Dati aperti non raggiungibili (serve Internet la prima volta): {exc}") from exc

    def _project_season(project: dict[str, Any], season: int | None) -> int:
        if season is not None:
            return season
        if project.get("match_date"):
            y, m = (int(x) for x in project["match_date"][:7].split("-"))
            return opendata.season_start((y, m))
        return _season(None)

    @app.get("/api/projects/{project_id}/lineups/search")
    def lineups_search(project_id: str, league: str, season: int | None = None) -> dict[str, Any]:
        if league not in opendata.LEAGUES:
            raise HTTPException(404, "Campionato non disponibile")
        project = store.get_project(project_id)
        start = _project_season(project, season)
        try:
            found = opendata_lineups.candidates(league, start, project["home_name"], project["away_name"],
                                                project.get("match_date") or None, opendata_cache)
        except (opendata.SourceError, ValueError, KeyError) as exc:
            raise HTTPException(502, f"Formazioni non raggiungibili (serve Internet): {exc}") from exc
        return {"league": league, "season": start, "matches": found, "source": "understat.com"}

    @app.post("/api/projects/{project_id}/lineups/import")
    def lineups_import(project_id: str, body: LineupImportIn) -> list[dict[str, Any]]:
        store.get_project(project_id)
        try:
            lu = opendata_lineups.import_lineup(body.match_id, body.swapped, opendata_cache)
        except (opendata.SourceError, ValueError, KeyError) as exc:
            raise HTTPException(502, f"Formazioni non raggiungibili (serve Internet): {exc}") from exc
        players: list[dict[str, Any]] = []
        for side in ("home", "away"):
            roster = [{"number": None, "name": p["name"], "role": p["role"], "starter": p["starter"]} for p in lu[side]]
            players = store.replace_players(project_id, side, roster)
        store.update_project(project_id, {"fotmob_event": ""})   # new rosters: places to be read again
        return players

    # -- ESPN: line-ups, substitutions, minutes, logos ------------------------

    @app.get("/api/espn/leagues")
    def espn_leagues() -> list[dict[str, str]]:
        return [{"id": k, "name": v[1]} for k, v in espn.LEAGUES.items()]

    @app.get("/api/espn/team-squad")
    def espn_team_squad(league: str, team: str, before: str | None = None) -> dict[str, Any]:
        """Squad bio and season figures, coach, colour and next match of a team (team report, section 1-2)."""
        from ...opendata import squad as opendata_squad

        if league not in espn.LEAGUES:
            raise HTTPException(404, "Competizione non disponibile")
        try:
            return opendata_squad.team_squad(league, team, before, opendata_cache, logos_dir)
        except (opendata.SourceError, ValueError, KeyError) as exc:
            raise HTTPException(502, f"ESPN non raggiungibile o squadra non trovata: {exc}") from exc

    @app.get("/api/espn/team-form")
    def espn_team_form(league: str, team: str, before: str | None = None) -> dict[str, Any]:
        """The team's last 5 matches with box scores, formations, squad minutes and logo (for the report)."""
        if league not in espn.LEAGUES:
            raise HTTPException(404, "Competizione non disponibile")
        try:
            form = espn.team_form(league, team, before, opendata_cache, logos_dir)
        except (opendata.SourceError, ValueError, KeyError) as exc:
            raise HTTPException(502, f"ESPN non raggiungibile o squadra non trovata: {exc}") from exc
        form["sources"] = ["ESPN"]
        form.setdefault("warnings", [])
        # xG, xG against and PPDA from Understat, for the leagues it covers.
        if league in opendata.LEAGUES and form.get("matches"):
            from ...opendata import understat
            from ...opendata.names import best_match

            try:
                y, m = (int(x) for x in form["matches"][0]["date"][:7].split("-"))
                xg, _ = understat.league_data(league, opendata.season_start((y, m)), opendata_cache)
                name = best_match(form["team"], list(xg))
                if name:
                    by_date = {r["date"]: r for r in xg[name]}
                    for match in form["matches"]:
                        row = by_date.get(match["date"])
                        if row:
                            match.update(xg=row["xg"], xga=row["xga"], ppda=row["ppda"])
                    form["sources"].append("Understat")
            except (opendata.SourceError, ValueError, KeyError):
                form["warnings"].append("xG e PPDA non disponibili: Understat non raggiungibile.")
        return form

    @app.post("/api/espn/guess")
    def espn_guess(body: VideoGuessIn) -> dict[str, Any]:
        """The match a video file is about (teams, date, competition, colours), read from its name."""
        path = Path(body.path).expanduser()
        try:
            info = media.probe(path)
        except media.MediaError as exc:
            raise HTTPException(422, str(exc)) from exc
        try:
            guess = espn.guess_from_name(path.name, opendata_cache)
        except (opendata.SourceError, ValueError) as exc:
            guess = {"date": None, "matches": [], "error": f"ESPN non raggiungibile: {exc}"}
        return guess | {"duration": info.duration, "file_name": path.name}

    @app.get("/api/projects/{project_id}/espn/search")
    def espn_search(project_id: str, league: str = "") -> dict[str, Any]:
        """The matches between the project's teams: near its date, else in the season; without a league, in all of them."""
        if league and league not in espn.LEAGUES:
            raise HTTPException(404, "Competizione non disponibile")
        project = store.get_project(project_id, with_videos=False)
        try:
            found = espn.search(league, project["home_name"], project["away_name"], project.get("match_date") or None, opendata_cache)
        except (opendata.SourceError, ValueError, KeyError) as exc:
            raise HTTPException(502, f"ESPN non raggiungibile (serve Internet): {exc}") from exc
        return {"league": league, "matches": found, "source": "espn.com"}

    @app.post("/api/projects/{project_id}/espn/import")
    def espn_import(project_id: str, body: EspnImportIn) -> dict[str, Any]:
        """Both rosters (numbers, roles, starters, bench, minutes) and the team logos; the match is remembered."""
        before = store.get_project(project_id, with_videos=False)
        if body.league not in espn.LEAGUES:
            raise HTTPException(404, "Competizione non disponibile")
        try:
            doc = espn.summary(body.league, body.event_id, opendata_cache)
        except (opendata.SourceError, ValueError, KeyError) as exc:
            raise HTTPException(502, f"ESPN non raggiungibile (serve Internet): {exc}") from exc
        try:
            lu = espn.lineup(doc)
        except opendata.SourceError as exc:
            # Reached, but without line-ups: not a network problem, and the roster already there stays.
            raise HTTPException(409, "ESPN non ha ancora pubblicato le formazioni di questa partita: riprova più tardi, "
                                     "oppure incolla l'elenco dei giocatori. La rosa che c'era non è stata toccata.") from exc
        except (ValueError, KeyError, TypeError, AttributeError, IndexError) as exc:
            log.warning("ESPN: formazioni della partita %s non leggibili", body.event_id, exc_info=True)
            raise HTTPException(502, "Le formazioni di ESPN per questa partita non si leggono: incolla l'elenco dei giocatori.") from exc
        if body.swapped:
            lu = {"home": lu["away"], "away": lu["home"]}
        players: list[dict[str, Any]] = []
        for side in ("home", "away"):
            players = store.replace_players(project_id, side, lu[side]["players"])
        changes = {"espn_league": body.league, "espn_event": body.event_id,
                   "home_formation": lu["home"]["formation"], "away_formation": lu["away"]["formation"],
                   # New rosters: the places on the pitch are read again from FotMob's saved copy.
                   "fotmob_event": "",
                   "formation_sources": json.dumps({side: {"espn": lu[side]["formation"]} for side in ("home", "away")})}
        for side in ("home", "away"):
            try:
                changes[f"{side}_logo"] = espn.logo(lu[side]["team_id"], lu[side]["logo"], logos_dir)
            except opendata.SourceError:
                pass   # no logo: the colour dot stays
        # The project takes the real day of the match: FotMob's places and the report look for it by date.
        day = espn.match_day(doc)
        if day and not espn.same_day(before.get("match_date") or "", day):
            changes["match_date"] = day
        if not (before.get("competition") or "").strip():
            changes["competition"] = espn.LEAGUES[body.league][1]
        fotmob_retry_after.pop(project_id, None)
        project = store.update_project(project_id, changes)
        return {"project": project, "players": players, "date_changed": "match_date" in changes,
                "formations": {side: lu[side]["formation"] for side in ("home", "away")}}

    @app.post("/api/projects/{project_id}/espn/formations")
    def espn_formations(project_id: str) -> dict[str, Any]:
        """Formations and positions for rosters imported before they were kept: nothing else in the roster changes."""
        project = store.get_project(project_id, with_videos=False)
        if not project.get("espn_event"):
            raise HTTPException(409, "Questa gara non è collegata a una partita ESPN")
        try:
            doc = espn.summary(project["espn_league"], project["espn_event"], opendata_cache)
            lu = espn.lineup(doc)
            home = espn.home_team(doc)
        except (opendata.SourceError, ValueError, KeyError) as exc:
            raise HTTPException(502, f"ESPN non raggiungibile (serve Internet): {exc}") from exc
        if similarity(project["home_name"], home["name"]) < similarity(project["away_name"], home["name"]):
            lu = {"home": lu["away"], "away": lu["home"]}
        for side in ("home", "away"):
            store.fill_positions(project_id, side, {p["name"]: p["pos"] for p in lu[side]["players"] if p["pos"]})
        changes = {f"{side}_formation": lu[side]["formation"] for side in ("home", "away")}
        changes["formation_sources"] = json.dumps({side: {"espn": lu[side]["formation"]} for side in ("home", "away")})
        updated = store.update_project(project_id, changes)
        return {"project": updated, "players": store.list_players(project_id)}

    def _fotmob_doc(project: dict[str, Any]) -> tuple[dict[str, Any], bool]:
        """The saved FotMob match, and whether FotMob lists the teams the other way round from the project."""
        doc = fotmob.details(project["fotmob_event"], opendata_cache)
        lu = fotmob.lineup(doc)
        straight = min(similarity(project["home_name"], lu["home"]["team"]), similarity(project["away_name"], lu["away"]["team"]))
        crossed = min(similarity(project["home_name"], lu["away"]["team"]), similarity(project["away_name"], lu["home"]["team"]))
        return doc, crossed > straight

    @app.post("/api/projects/{project_id}/fotmob/lineup")
    def fotmob_lineup(project_id: str) -> dict[str, Any]:
        """Formations and starters' places from FotMob, once per match: what is found stays in the project."""
        project = store.get_project(project_id, with_videos=False)
        day = project.get("match_date") or ""
        if project.get("fotmob_event") or not day:
            return {"project": store.get_project(project_id), "players": store.list_players(project_id)}
        if time.monotonic() < fotmob_retry_after.get(project_id, 0.0):
            # It did not answer a moment ago: the page asks at every opening of Analisi, FotMob is asked again later.
            return {"project": store.get_project(project_id), "players": store.list_players(project_id), "unavailable": True}
        try:
            match = fotmob.find_match(project["home_name"], project["away_name"], day, opendata_cache)
            if not match:
                # Not on FotMob: do not ask again at every opening.
                return {"project": store.update_project(project_id, {"fotmob_event": "none"}), "players": store.list_players(project_id)}
            project = {**project, "fotmob_event": match["id"]}
            doc, swapped = _fotmob_doc(project)
            lu = fotmob.lineup(doc)
        except (opendata.SourceError, ValueError, KeyError, TypeError) as exc:
            # An optional second source (the match stays on ESPN and the roles): not an error for the page, which
            # would show it in the console at every opening. One line in the log, and no new attempt for a while.
            fotmob_retry_after[project_id] = time.monotonic() + FOTMOB_RETRY_S
            log.warning("FotMob non raggiungibile per la gara %s (riprovo tra %d minuti): %s", project_id, FOTMOB_RETRY_S // 60, exc)
            return {"project": store.get_project(project_id), "players": store.list_players(project_id), "unavailable": True}
        fotmob_retry_after.pop(project_id, None)
        if swapped:
            lu = {"home": lu["away"], "away": lu["home"]}
        players = store.list_players(project_id)
        try:
            sources = json.loads(project.get("formation_sources") or "{}")
        except ValueError:
            sources = {}
        changes: dict[str, Any] = {"fotmob_event": match["id"]}
        for side in ("home", "away"):
            roster = [p for p in players if p["team"] == side]
            places = fotmob.places(roster, lu[side]["starters"])
            store.set_places(project_id, places)
            known = sources.get(side) or ({"espn": project[f"{side}_formation"]} if project.get(f"{side}_formation") else {})
            formation = lu[side]["formation"]
            if formation:
                sources[side] = {**known, "fotmob": formation}
                # FotMob's formation goes with its places; without all eleven the one already there stays.
                if len(places) == sum(1 for p in roster if p["starter"]) or not project.get(f"{side}_formation"):
                    changes[f"{side}_formation"] = formation
            elif known:
                sources[side] = known
        changes["formation_sources"] = json.dumps(sources)
        return {"project": store.update_project(project_id, changes), "players": store.list_players(project_id)}

    @app.get("/api/projects/{project_id}/fotmob/events")
    def fotmob_events(project_id: str) -> dict[str, Any]:
        """Substitutions from FotMob's saved copy, for a match not linked to ESPN."""
        project = store.get_project(project_id, with_videos=False)
        if not project.get("fotmob_event") or project["fotmob_event"] == "none":
            return {"events": []}
        try:
            doc, swapped = _fotmob_doc(project)
        except (opendata.SourceError, ValueError, KeyError, TypeError) as exc:
            raise HTTPException(502, f"FotMob non raggiungibile: {exc}") from exc
        events = fotmob.substitutions(doc)
        if swapped:
            for e in events:
                e["side"] = "away" if e["side"] == "home" else "home"
        return {"events": events}

    @app.get("/api/projects/{project_id}/espn/match-events")
    def espn_match_events(project_id: str) -> dict[str, Any]:
        """The linked ESPN match's goals, cards, substitutions, shots, corners and offsides, by the project's sides."""
        from ...opendata.names import similarity

        project = store.get_project(project_id, with_videos=False)
        if not project.get("espn_event"):
            return {"events": [], "linked": False}
        try:
            doc = espn.summary(project["espn_league"], project["espn_event"], opendata_cache)
            home = espn.home_team(doc)
            events = espn.match_events(doc, home)
        except (opendata.SourceError, ValueError, KeyError, TypeError, AttributeError) as exc:
            raise HTTPException(502, f"Cronaca ESPN non disponibile: {exc}") from exc
        swapped = similarity(project["home_name"], home["name"]) < similarity(project["away_name"], home["name"])
        if swapped:
            for e in events:
                e["side"] = {"home": "away", "away": "home"}.get(e["side"], "")
        return {"events": events, "linked": True}

    @app.get("/api/logos/{name}")
    def team_logo(name: str) -> FileResponse:
        if not re.fullmatch(r"espn-\d+\.png", name) or not (logos_dir / name).is_file():
            raise HTTPException(404, "Logo non trovato")
        return FileResponse(logos_dir / name, media_type="image/png", headers={"Cache-Control": "max-age=604800"})
