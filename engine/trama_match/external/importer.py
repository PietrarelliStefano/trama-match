"""Importing an outside match into a project: tracking as the videos' analysis, roster, events as tags."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any, Callable, Literal

from ..store import ProjectStore as Store
from . import convert
from .load import load
from .model import ExtMatch

EventMode = Literal["proposed", "confirmed", "none"]
# (step, share of that step done). The steps before "save" may raise to stop the import: nothing is written yet.
Report = Callable[[str, float], None]


def _quiet(step: str, value: float) -> None:
    pass


def import_match(store: Store, project_id: str, provider: str, files: dict[str, Path], *,
                 tracking: bool = True, events: EventMode = "proposed", roster: bool = True,
                 match: ExtMatch | None = None, report: Report | None = None, seed: str | None = None) -> dict[str, Any]:
    """Steps: "read" (kloppy), "write" (analysis documents to temporary files), "save" (files moved into place,
    analysis state, roster, tags). `seed` (the job id) makes the tag ids repeatable, so that running the same
    import again rewrites what it wrote."""
    report = report or _quiet
    project = store.get_project(project_id)
    match = match or load(provider, files, progress=lambda value: report("read", value))
    periods = {f.period for f in match.frames} | {e.period for e in match.events}
    starts = convert.period_starts(project["videos"], periods)
    summary: dict[str, Any] = {"source": match.source, "home": match.home_name, "away": match.away_name,
                               "videos": 0, "samples": 0, "tags": 0, "players": 0}

    written: dict[str, dict[str, Any]] = {}
    if tracking and match.frames:
        def temporary(video_id: str) -> Path:
            final = store.analysis_path(project_id, video_id)
            return final.with_name(final.name + ".import.tmp")

        written = convert.write_analysis(match, starts, temporary, progress=lambda value: report("write", value))

    # From here on everything is written in a few quick steps, never stopped half way.
    report("save", 0.0)
    try:
        for video_id, info in written.items():
            os.replace(info["path"], store.analysis_path(project_id, video_id))
            store.start_analysis(project_id, video_id)
            store.set_analysis_state(project_id, video_id, status="done", progress=1,
                                     stats=info["stats"] | {"source": match.source}, team_map=convert.team_map(match))
            summary["videos"] += 1
            summary["samples"] += info["samples"]
    finally:
        for info in written.values():
            Path(info["path"]).unlink(missing_ok=True)
    report("save", 0.4)

    players = store.list_players(project_id)
    if roster:
        formations = {}
        for side in ("home", "away"):
            if not any(p["team"] == side for p in players):   # never overwrite a roster the analyst made
                players = store.replace_players(project_id, side, convert.roster(match, side))
                summary["players"] += sum(1 for p in players if p["team"] == side)
                if match.formations.get(side) and not project.get(f"{side}_formation"):
                    formations[f"{side}_formation"] = match.formations[side]
        if formations:
            store.update_project(project_id, formations)
    # Imported players → roster ids, by team and shirt number.
    by_number = {(p["team"], p["number"]): p["id"] for p in players if p["number"] is not None}
    player_ids = {t: by_number[(p.team, p.number)] for t, p in match.players.items() if (p.team, p.number) in by_number}
    report("save", 0.6)

    if events != "none" and match.events:
        new = convert.tags(match, starts, events, player_ids, seed=seed)
        videos = {v for v, _ in starts.values()}
        new_ids = {t["id"] for t in new}
        # A new import replaces the previous one's items still to be reviewed.
        old = [e["id"] for e in store.list_events(project_id)
               if e["origin"] == "import" and e["status"] == "proposed" and e["video_id"] in videos and e["id"] not in new_ids]
        store.apply_events(project_id, new, old)
        summary["tags"] = len(new)
    report("save", 1.0)
    return summary
