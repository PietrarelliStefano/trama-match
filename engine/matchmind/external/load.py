"""Reading provider files with kloppy into an ExtMatch.

Every dataset is loaded in Metrica's normalised coordinates (0..1 from the top
left) and turned so that the home team attacks right in the first half and
changes ends after it, as a video shows the match; then scaled to 105×68 m.
"""

from __future__ import annotations

import math
from pathlib import Path
from typing import Any

from .model import ExtEvent, ExtFrame, ExtMatch, ExtPlayer

LENGTH, WIDTH = 105.0, 68.0
STEP_S = 0.2   # MatchMind analyses 5 samples a second

# Provider → the files it needs (role → label shown in the interface) and whether a role is optional.
PROVIDERS: dict[str, dict[str, Any]] = {
    "metrica_epts": {
        "label": "Metrica Sports (EPTS)",
        "files": {"metadata": "Metadati (XML)", "tracking": "Tracking (TXT)", "events": "Eventi (JSON)"},
        "optional": {"events"},
    },
    "metrica_csv": {
        "label": "Metrica Sports (CSV)",
        "files": {"home": "Tracking casa (CSV)", "away": "Tracking ospiti (CSV)"},
        "optional": set(),
    },
    "skillcorner": {
        "label": "SkillCorner",
        "files": {"match": "Partita (JSON)", "tracking": "Tracking (JSONL)"},
        "optional": set(),
    },
    "statsbomb": {
        "label": "StatsBomb (solo eventi)",
        "files": {"events": "Eventi (JSON)", "lineup": "Formazioni (JSON)", "three_sixty": "360 (JSON)"},
        "optional": {"three_sixty"},
    },
    "sportec": {
        "label": "Sportec / DFL",
        "files": {"metadata": "Metadati (XML)", "tracking": "Posizioni (XML)", "events": "Eventi (XML)"},
        "optional": {"tracking", "events"},
    },
}


class ExternalError(Exception):
    """The files could not be read as the chosen provider's data."""


def _orient(dataset):
    from kloppy.domain import Orientation

    return dataset.transform(to_orientation=Orientation.HOME_AWAY)


def _read(provider: str, files: dict[str, Path]):
    """(tracking dataset | None, event dataset | None), with kloppy."""
    spec = PROVIDERS.get(provider)
    if spec is None:
        raise ExternalError(f"Fornitore non supportato: {provider}")
    missing = [spec["files"][r] for r in spec["files"] if r not in spec["optional"] and r not in files]
    if missing:
        raise ExternalError("Mancano i file: " + ", ".join(missing))
    for p in files.values():
        if not Path(p).is_file():
            raise ExternalError(f"File non trovato: {p}")
    f = {k: str(v) for k, v in files.items()}
    tracking = events = None
    try:
        if provider == "metrica_epts":
            from kloppy import metrica

            tracking = metrica.load_tracking_epts(meta_data=f["metadata"], raw_data=f["tracking"], sample_rate=1 / 5, coordinates="metrica")
            if "events" in f:
                events = metrica.load_event(event_data=f["events"], meta_data=f["metadata"], coordinates="metrica")
        elif provider == "metrica_csv":
            from kloppy import metrica

            tracking = metrica.load_tracking_csv(home_data=f["home"], away_data=f["away"], sample_rate=1 / 5, coordinates="metrica")
        elif provider == "skillcorner":
            from kloppy import skillcorner

            tracking = skillcorner.load(meta_data=f["match"], raw_data=f["tracking"], sample_rate=1 / 2, coordinates="metrica")
        elif provider == "statsbomb":
            from kloppy import statsbomb

            events = statsbomb.load(event_data=f["events"], lineup_data=f["lineup"], three_sixty_data=f.get("three_sixty"), coordinates="metrica")
        elif provider == "sportec":
            from kloppy import sportec

            if "tracking" in f:
                tracking = sportec.load_tracking(meta_data=f["metadata"], raw_data=f["tracking"], sample_rate=1 / 5, coordinates="metrica")
            if "events" in f:
                events = sportec.load_event(event_data=f["events"], meta_data=f["metadata"], coordinates="metrica")
    except ExternalError:
        raise
    except Exception as exc:  # noqa: BLE001 - any parse failure is the file's fault, in words
        raise ExternalError(f"I file non sono leggibili come dati {spec['label']}: {exc}") from exc
    if tracking is None and events is None:
        raise ExternalError("Nessun dato da importare")
    try:
        # Turning the pitch needs the periods and teams the files declare: broken ones fail here too.
        return (_orient(tracking) if tracking is not None else None), (_orient(events) if events is not None else None)
    except Exception as exc:  # noqa: BLE001 - same as reading: the file's fault, in words
        raise ExternalError(f"I dati {spec['label']} non si possono orientare (tempi o squadre mancanti): {exc}") from exc


def _seconds(ts) -> float:
    return ts.total_seconds() if hasattr(ts, "total_seconds") else float(ts)


def _xy(point) -> tuple[float, float] | None:
    """In metres; None when the source has no position (missing, or NaN as some formats write it)."""
    if point is None or point.x is None or point.y is None or math.isnan(point.x) or math.isnan(point.y):
        return None
    return round(point.x * LENGTH, 2), round(point.y * WIDTH, 2)


def _players(metadata) -> tuple[dict[int, ExtPlayer], dict[str, int], str, str]:
    players: dict[int, ExtPlayer] = {}
    ids: dict[str, int] = {}
    names = {"home": "Casa", "away": "Ospiti"}
    for team in metadata.teams:
        side = team.ground.value
        if side not in ("home", "away"):
            continue
        names[side] = team.name or names[side]
        for p in team.players:
            track = len(ids) + 1
            ids[p.player_id] = track
            position = getattr(p, "starting_position", None)
            keeper = bool(position and "goalkeeper" in str(getattr(position, "name", position)).lower())
            players[track] = ExtPlayer(track=track, team=side, name=p.full_name or p.name or f"Giocatore {track}",
                                       number=p.jersey_no, keeper=keeper)
    return players, ids, names["home"], names["away"]


def _frames(tracking, ids: dict[str, int]) -> list[ExtFrame]:
    out: list[ExtFrame] = []
    last: dict[int, float] = {}
    for f in tracking.records:
        period = f.period.id
        t = _seconds(f.timestamp)
        if period in last and t - last[period] < STEP_S - 1e-3:
            continue
        last[period] = t
        players = []
        for p, data in f.players_data.items():
            xy = _xy(data.coordinates)
            if xy and p.player_id in ids:
                players.append((ids[p.player_id], *xy))
        out.append(ExtFrame(period=period, t=round(t, 2), ball=_xy(f.ball_coordinates), players=players))
    return out


SET_PIECES = {"CORNER_KICK": "corner", "FREE_KICK": "punizione", "THROW_IN": "rimessa_laterale",
              "PENALTY": "rigore", "KICK_OFF": "calcio_inizio", "GOAL_KICK": "rinvio"}
SHOT_RESULT = {"GOAL": "in_porta", "SAVED": "in_porta", "OFF_TARGET": "fuori", "BLOCKED": "respinto", "POST": "palo"}


def _events(events, ids: dict[str, int]) -> list[ExtEvent]:
    out: list[ExtEvent] = []
    for ev in events.records:
        kind = ev.event_type.name
        side = ev.team.ground.value if ev.team is not None else None
        if side not in ("home", "away"):
            side = None
        common = {"period": ev.period.id, "t": round(_seconds(ev.timestamp), 2), "team": side,
                  "player": ids.get(ev.player.player_id) if ev.player is not None else None}
        xy = _xy(ev.coordinates) if getattr(ev, "coordinates", None) is not None else None
        if xy:
            common["x"], common["y"] = xy
        quals = getattr(ev, "qualifiers", None) or []
        set_piece = next((SET_PIECES.get(q.value.name) for q in quals if type(q).__name__ == "SetPieceQualifier"), None)
        result = ev.result.name if getattr(ev, "result", None) is not None else ""
        if set_piece:
            out.append(ExtEvent(code=set_piece, **common))
        if kind == "SHOT":
            out.append(ExtEvent(code="tiro", labels={"tiro_esito": SHOT_RESULT[result]} if result in SHOT_RESULT else {}, **common))
            if result == "GOAL":
                out.append(ExtEvent(code="gol", **common))
        elif kind == "PASS":
            if any(type(q).__name__ == "PassQualifier" and q.value.name == "CROSS" for q in quals):
                out.append(ExtEvent(code="cross", labels={"cross_esito": "riuscito" if result == "COMPLETE" else "non_riuscito"}, **common))
        elif kind == "FOUL_COMMITTED":
            out.append(ExtEvent(code="fallo", **common))
        elif kind == "CARD":
            card = getattr(getattr(ev, "card_type", None), "name", "")
            out.append(ExtEvent(code="cartellino", labels={"cartellino_colore": "rosso" if card in ("RED", "SECOND_YELLOW") else "giallo"}, **common))
    return out


def load(provider: str, files: dict[str, Path]) -> ExtMatch:
    tracking, events = _read(provider, files)
    metadata = (tracking or events).metadata
    players, ids, home, away = _players(metadata)
    return ExtMatch(
        source=PROVIDERS[provider]["label"],
        home_name=home,
        away_name=away,
        players=players,
        frames=_frames(tracking, ids) if tracking is not None else [],
        events=_events(events, ids) if events is not None else [],
    )
