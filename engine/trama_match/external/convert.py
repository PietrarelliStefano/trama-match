"""An ExtMatch into Trama Match's forms: analysis documents per video, roster and tags."""

from __future__ import annotations

import gzip
import hashlib
import json
import uuid
from pathlib import Path
from typing import Any, Callable

from .model import ExtEvent, ExtFrame, ExtMatch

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


def _header(match: ExtMatch) -> dict[str, Any]:
    return {
        "version": 1, "fps": 5.0, "pitch": [105.0, 68.0], "teams": {"colors_bgr": None}, "samples": [],
        "elapsed": 0, "source": match.source,
        "players": {str(p.track): {"name": p.name, "number": p.number, "team": p.team} for p in match.players.values()},
    }


def _sample(match: ExtMatch, f: ExtFrame, base: float, cut: bool) -> dict[str, Any]:
    objs = []
    for track, x, y in f.players:
        p = match.players[track]
        objs.append([track, 1 if p.keeper else 0, 0 if p.team == "home" else 1, 0, 0, 0, 0, [x, y]])
    return {
        "t": round(base + f.t, 3), "shot": "campo_largo", "cut": cut, "q": 1.0,
        "H": IDENTITY_H, "objs": objs, "ball": [0.5, 0.5, 1.0, list(f.ball)] if f.ball else None,
    }


def _by_video(match: ExtMatch, starts: dict[int, tuple[str, float]]) -> dict[str, list[int]]:
    """Video → indexes of its frames in time order."""
    out: dict[str, list[int]] = {}
    for i, f in enumerate(match.frames):
        if f.period in starts:
            out.setdefault(starts[f.period][0], []).append(i)
    for video, idx in out.items():
        idx.sort(key=lambda i: starts[match.frames[i].period][1] + match.frames[i].t)
    return out


def analysis_documents(match: ExtMatch, starts: dict[int, tuple[str, float]]) -> dict[str, dict[str, Any]]:
    """One analysis document per video, in the AI pre-analysis format (see vision/pipeline)."""
    docs: dict[str, dict[str, Any]] = {}
    for video, idx in _by_video(match, starts).items():
        doc = docs[video] = _header(match)
        previous = None
        for i in idx:
            f = match.frames[i]
            doc["samples"].append(_sample(match, f, starts[f.period][1], previous != f.period))
            previous = f.period
    return docs


def write_analysis(match: ExtMatch, starts: dict[int, tuple[str, float]], path_for: Callable[[str], Path],
                   progress: Callable[[float], None] | None = None) -> dict[str, dict[str, Any]]:
    """The documents of `analysis_documents` written one sample at a time to gzip JSON (`path_for(video)`), never
    whole in memory. Returns video → {"path", "samples", "stats"}, stats as `vision.pipeline.summary` gives them.
    A failure (or a stop asked through `progress`) leaves no file behind."""
    from ..vision import shots

    groups = _by_video(match, starts)
    total = sum(len(v) for v in groups.values()) or 1
    done = 0
    out: dict[str, dict[str, Any]] = {}
    try:
        for video, idx in groups.items():
            path = path_for(video)
            path.parent.mkdir(parents=True, exist_ok=True)
            out[video] = {"path": path}
            header = json.dumps(_header(match), separators=(",", ":"))
            head, tail = header.split('"samples":[]', 1)
            with_ball = positions = 0
            tracks: set[int] = set()
            with gzip.open(path, "wt", encoding="utf-8", compresslevel=6) as fh:
                fh.write(head + '"samples":[')
                previous = None
                for n, i in enumerate(idx):
                    f = match.frames[i]
                    sample = _sample(match, f, starts[f.period][1], previous != f.period)
                    previous = f.period
                    fh.write(("," if n else "") + json.dumps(sample, separators=(",", ":")))
                    with_ball += sample["ball"] is not None
                    positions += len(sample["objs"])
                    tracks.update(o[0] for o in sample["objs"] if o[0])
                    done += 1
                    if progress is not None and done % 500 == 0:
                        progress(done / total)
                fh.write("]" + tail)
            n = len(idx)
            out[video]["samples"] = n
            out[video]["stats"] = {
                "samples": n, "fps": 5.0, "analysable": n, "calibrated": n, "with_ball": with_ball, "spare_balls": 0,
                "positions": positions, "detections": positions, "tracks": len(tracks),
                "shots": {k: (n if k == shots.WIDE else 0) for k in (shots.WIDE, shots.MEDIUM, shots.CLOSE, shots.OTHER, shots.REPLAY)},
                "elapsed": 0,
            }
    except BaseException:
        for info in out.values():
            info["path"].unlink(missing_ok=True)
        raise
    if progress is not None:
        progress(1.0)
    return out


def team_map(match: ExtMatch) -> dict[str, str]:
    return {"0": "home", "1": "away", "home_attacks": match.home_attacks_first}


def roster(match: ExtMatch, side: str) -> list[dict[str, Any]]:
    players = sorted((p for p in match.players.values() if p.team == side), key=lambda p: (not p.starter, not p.keeper, p.number or 999))
    return [{"number": p.number, "name": p.name, "role": "P" if p.keeper else p.role, "starter": p.starter,
             "pos": p.pos if p.starter else ""} for p in players]


def _tag(e: ExtEvent, video: str, at: float, status: str, player_ids: dict[int, str], tag_id: str) -> dict[str, Any]:
    owner = e.team or ""
    tag: dict[str, Any] = {
        "id": tag_id, "video_id": video, "owner": owner, "labels": dict(e.labels),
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


def tags(match: ExtMatch, starts: dict[int, tuple[str, float]], status: str, player_ids: dict[int, str],
         seed: str | None = None) -> list[dict[str, Any]]:
    """Imported events as tags; set-piece moments are cut where the next one starts, as moments never overlap.
    With `seed` (the import job) the ids are always the same, so an import resumed after closing Trama Match
    rewrites its tags instead of adding them twice."""
    out = []
    for e in sorted(match.events, key=lambda e: (e.period, e.t)):
        if e.period not in starts or (e.code not in EVENT_CLIP and e.code not in MOMENT_CLIP):
            continue
        video, base = starts[e.period]
        tag_id = hashlib.sha1(f"{seed}:{len(out)}".encode()).hexdigest()[:12] if seed else uuid.uuid4().hex[:12]
        out.append(_tag(e, video, base + e.t, status, player_ids, tag_id))
    moments = [t for t in out if t["kind"] == "moment"]
    for a, b in zip(moments, moments[1:]):
        if a["video_id"] == b["video_id"] and a["end"] > b["start"]:
            a["end"] = max(a["start"] + 0.5, b["start"])
    return out
