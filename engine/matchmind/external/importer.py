"""Importing an outside match into a project: tracking as the videos' analysis, roster, events as tags."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Literal

from ..store import ProjectStore as Store
from ..vision import pipeline
from . import convert
from .load import load
from .model import ExtMatch

EventMode = Literal["proposed", "confirmed", "none"]


def import_match(store: Store, project_id: str, provider: str, files: dict[str, Path], *,
                 tracking: bool = True, events: EventMode = "proposed", roster: bool = True,
                 match: ExtMatch | None = None) -> dict[str, Any]:
    project = store.get_project(project_id)
    match = match or load(provider, files)
    periods = {f.period for f in match.frames} | {e.period for e in match.events}
    starts = convert.period_starts(project["videos"], periods)
    summary: dict[str, Any] = {"source": match.source, "home": match.home_name, "away": match.away_name,
                               "videos": 0, "samples": 0, "tags": 0, "players": 0}

    if tracking and match.frames:
        for video_id, doc in convert.analysis_documents(match, starts).items():
            pipeline.save(doc, store.analysis_path(project_id, video_id))
            store.start_analysis(project_id, video_id)
            stats = pipeline.summary(doc) | {"source": match.source}
            store.set_analysis_state(project_id, video_id, status="done", progress=1, stats=stats, team_map=convert.team_map(match))
            summary["videos"] += 1
            summary["samples"] += len(doc["samples"])

    players = store.list_players(project_id)
    if roster:
        for side in ("home", "away"):
            if not any(p["team"] == side for p in players):   # never overwrite a roster the analyst made
                players = store.replace_players(project_id, side, convert.roster(match, side))
                summary["players"] += sum(1 for p in players if p["team"] == side)
    # Imported players → roster ids, by team and shirt number.
    by_number = {(p["team"], p["number"]): p["id"] for p in players if p["number"] is not None}
    player_ids = {t: by_number[(p.team, p.number)] for t, p in match.players.items() if (p.team, p.number) in by_number}

    if events != "none" and match.events:
        new = convert.tags(match, starts, events, player_ids)
        videos = {v for v, _ in starts.values()}
        # A new import replaces the previous one's items still to be reviewed.
        old = [e["id"] for e in store.list_events(project_id) if e["origin"] == "import" and e["status"] == "proposed" and e["video_id"] in videos]
        store.apply_events(project_id, new, old)
        summary["tags"] = len(new)
    return summary
