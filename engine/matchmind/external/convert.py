"""An ExtMatch into MatchMind's forms: analysis documents per video, roster and tags."""

from __future__ import annotations

import uuid
from typing import Any

from .model import ExtEvent, ExtMatch

# Clip around each imported event (lead, lag), as the codebook's buttons.
EVENT_CLIP = {"tiro": (8, 3), "gol": (15, 8), "cross": (5, 3), "fallo": (4, 3), "cartellino": (6, 3)}
# Set pieces are one-touch moments (codebook defaults); a goal kick starts the build-up.
MOMENT_CLIP = {"corner": (2, 12), "punizione": (3, 10), "rimessa_laterale": (1, 6), "rigore": (3, 8),
               "calcio_inizio": (1, 8), "rinvio": (1, 6)}
IDENTITY_H = [1, 0, 0, 0, 1, 0, 0, 0, 1]   # positions are given in metres: no camera to calibrate

# Which video part holds each period, for matches split across videos.
PERIOD_PARTS = {1: "1T", 2: "2T", 3: "1TS", 4: "2TS"}


class SyncError(Exception):
    """The kickoff marks needed to place the data on the videos are missing."""


def period_starts(videos: list[dict[str, Any]], periods: set[int]) -> dict[int, tuple[str, float]]:
    """Period → (video id, video time of its kickoff), from the marks set in the Gara page."""
    by_part = {v["part"]: v for v in videos}
    out: dict[int, tuple[str, float]] = {}
    whole = [v for v in videos if v["part"] == "ALTRO"]
    for period in sorted(periods):
        v = by_part.get(PERIOD_PARTS.get(period, ""))
        if v is not None and v.get("kickoff_offset") is not None:
            out[period] = (v["id"], float(v["kickoff_offset"]))
        elif len(whole) == 1 and period in (1, 2):
            w = whole[0]
            mark = w.get("kickoff_offset") if period == 1 else w.get("second_half")
            if mark is not None:
                out[period] = (w["id"], float(mark))
    missing = sorted(periods - set(out))
    if missing:
        what = " e ".join("del calcio d'inizio" if p == 1 else f"dell'inizio del {p}° tempo" for p in missing)
        raise SyncError(f"Nella pagina Gara manca il segno {what}: servono per mettere i dati al punto giusto del video.")
    return out


def analysis_documents(match: ExtMatch, starts: dict[int, tuple[str, float]]) -> dict[str, dict[str, Any]]:
    """One analysis document per video, in the AI pre-analysis format (see vision/pipeline)."""
    docs: dict[str, dict[str, Any]] = {}
    previous: dict[str, int] = {}
    for f in match.frames:
        if f.period not in starts:
            continue
        video, base = starts[f.period]
        doc = docs.setdefault(video, {
            "version": 1, "fps": 5.0, "pitch": [105.0, 68.0], "teams": {"colors_bgr": None}, "samples": [],
            "elapsed": 0, "source": match.source,
            "players": {str(p.track): {"name": p.name, "number": p.number, "team": p.team} for p in match.players.values()},
        })
        objs = []
        for track, x, y in f.players:
            p = match.players[track]
            objs.append([track, 1 if p.keeper else 0, 0 if p.team == "home" else 1, 0, 0, 0, 0, [x, y]])
        doc["samples"].append({
            "t": round(base + f.t, 3), "shot": "campo_largo", "cut": previous.get(video) != f.period, "q": 1.0,
            "H": IDENTITY_H, "objs": objs, "ball": [0.5, 0.5, 1.0, list(f.ball)] if f.ball else None,
        })
        previous[video] = f.period
    for doc in docs.values():
        doc["samples"].sort(key=lambda s: s["t"])
    return docs


def team_map(match: ExtMatch) -> dict[str, str]:
    return {"0": "home", "1": "away", "home_attacks": match.home_attacks_first}


def roster(match: ExtMatch, side: str) -> list[dict[str, Any]]:
    players = sorted((p for p in match.players.values() if p.team == side), key=lambda p: (not p.keeper, p.number or 999))
    return [{"number": p.number, "name": p.name, "role": "P" if p.keeper else "", "starter": False} for p in players]


def _tag(e: ExtEvent, video: str, at: float, status: str, player_ids: dict[int, str]) -> dict[str, Any]:
    owner = e.team or ""
    tag: dict[str, Any] = {
        "id": uuid.uuid4().hex[:12], "video_id": video, "owner": owner, "labels": dict(e.labels),
        "players": [player_ids[e.player]] if e.player in player_ids else [], "note": "",
        "origin": "import", "status": status, "ai_score": None, "ai_reason": "", "ai_original": None,
    }
    if e.code in EVENT_CLIP:
        lead, lag = EVENT_CLIP[e.code]
        tag.update(kind="event", moment="", attack_phase="", defense_phase="", code=e.code, at=round(at, 3),
                   start=round(max(0.0, at - lead), 3), end=round(at + lag, 3))
    else:
        lead, lag = MOMENT_CLIP[e.code]
        tag.update(kind="moment", moment="possesso" if e.code == "rinvio" else "palla_inattiva",
                   attack_phase=e.code, defense_phase="", code="", at=None,
                   start=round(max(0.0, at - lead), 3), end=round(at + lag, 3))
    return tag


def tags(match: ExtMatch, starts: dict[int, tuple[str, float]], status: str, player_ids: dict[int, str]) -> list[dict[str, Any]]:
    """Imported events as tags; set-piece moments are cut where the next one starts, as moments never overlap."""
    out = []
    for e in sorted(match.events, key=lambda e: (e.period, e.t)):
        if e.period not in starts or (e.code not in EVENT_CLIP and e.code not in MOMENT_CLIP):
            continue
        video, base = starts[e.period]
        out.append(_tag(e, video, base + e.t, status, player_ids))
    moments = [t for t in out if t["kind"] == "moment"]
    for a, b in zip(moments, moments[1:]):
        if a["video_id"] == b["video_id"] and a["end"] > b["start"]:
            a["end"] = max(a["start"] + 0.5, b["start"])
    return out
