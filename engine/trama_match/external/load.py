"""Reading provider files with kloppy into an ExtMatch.

Every dataset is loaded in Metrica's normalised coordinates (0..1 from the top
left) and turned so that the home team attacks right in the first half and
changes ends after it, as a video shows the match; then scaled to 105×68 m.
"""

from __future__ import annotations

import math
from pathlib import Path
from typing import Any, Callable

from .model import ExtEvent, ExtFrame, ExtMatch, ExtPlayer

Progress = Callable[[float], None]   # share of the reading done (0..1); may raise to stop the import

LENGTH, WIDTH = 105.0, 68.0
STEP_S = 0.2   # Trama Match analyses 5 samples a second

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


def check_files(provider: str, files: dict[str, Path]) -> dict[str, Any]:
    """The provider's spec, once the files it needs are there (before a job is even queued)."""
    spec = PROVIDERS.get(provider)
    if spec is None:
        raise ExternalError(f"Fornitore non supportato: {provider}")
    missing = [spec["files"][r] for r in spec["files"] if r not in spec["optional"] and r not in files]
    if missing:
        raise ExternalError("Mancano i file: " + ", ".join(missing))
    for p in files.values():
        if not Path(p).is_file():
            raise ExternalError(f"File non trovato: {p}")
    return spec


def _read(provider: str, files: dict[str, Path], stream: bool = False):
    """(tracking dataset | None, event dataset | None), with kloppy. With `stream`, Metrica EPTS tracking is
    left out (None) and read later line by line by `_stream_epts`."""
    spec = check_files(provider, files)
    f = {k: str(v) for k, v in files.items()}
    tracking = events = None
    try:
        if provider == "metrica_epts":
            from kloppy import metrica

            if not stream:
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
    if tracking is None and events is None and not stream:
        raise ExternalError("Nessun dato da importare")
    try:
        # Turning the pitch needs the periods and teams the files declare: broken ones fail here too.
        # Tracking with a fixed orientation is turned frame by frame while converting (`_flips`): kloppy's
        # transform copies the whole dataset, twice the memory at 25 frames a second.
        if tracking is not None and _flips(tracking.metadata) is None:
            tracking = _orient(tracking)
        return tracking, (_orient(events) if events is not None else None)
    except Exception as exc:  # noqa: BLE001 - same as reading: the file's fault, in words
        raise ExternalError(f"I dati {spec['label']} non si possono orientare (tempi o squadre mancanti): {exc}") from exc


def _seconds(ts) -> float:
    return ts.total_seconds() if hasattr(ts, "total_seconds") else float(ts)


def _xy(point) -> tuple[float, float] | None:
    """In metres; None when the source has no position (missing, or NaN as some formats write it)."""
    if point is None or point.x is None or point.y is None or math.isnan(point.x) or math.isnan(point.y):
        return None
    return round(point.x * LENGTH, 2), round(point.y * WIDTH, 2)


def _flips(metadata) -> Callable[[int], bool] | None:
    """Whether a period's positions must be turned round (180°) to have the home team attacking right in the
    first half; None when the source's orientation is not fixed by period (kloppy turns those)."""
    from kloppy.domain import Orientation

    o = metadata.orientation
    rule = {
        Orientation.HOME_AWAY: lambda p: False,
        Orientation.AWAY_HOME: lambda p: True,
        Orientation.STATIC_HOME_AWAY: lambda p: p % 2 == 0,
        Orientation.STATIC_AWAY_HOME: lambda p: p % 2 == 1,
    }.get(o)
    if rule is None:
        return None
    return lambda period: period != 5 and rule(period)   # penalty shoot-out: left as it is


# kloppy's starting positions (StatsBomb, some others) → position as ESPN writes it and role letter, which the
# lineup graphic and the roster use.
POSITIONS: dict[str, tuple[str, str]] = {
    "Goalkeeper": ("G", "P"),
    "LeftBack": ("LB", "D"), "RightBack": ("RB", "D"), "CenterBack": ("CD", "D"), "LeftCenterBack": ("CD-L", "D"),
    "RightCenterBack": ("CD-R", "D"), "LeftWingBack": ("LWB", "D"), "RightWingBack": ("RWB", "D"),
    "FullBack": ("D", "D"), "Defender": ("D", "D"),
    "DefensiveMidfield": ("DM", "C"), "CenterDefensiveMidfield": ("DM", "C"), "LeftDefensiveMidfield": ("DM-L", "C"),
    "RightDefensiveMidfield": ("DM-R", "C"), "Midfielder": ("CM", "C"), "CentralMidfield": ("CM", "C"),
    "CenterMidfield": ("CM", "C"), "LeftCentralMidfield": ("CM-L", "C"), "RightCentralMidfield": ("CM-R", "C"),
    "AttackingMidfield": ("AM", "C"), "CenterAttackingMidfield": ("AM", "C"), "LeftAttackingMidfield": ("AM-L", "C"),
    "RightAttackingMidfield": ("AM-R", "C"), "WideMidfield": ("M", "C"), "LeftMidfield": ("LM", "C"), "RightMidfield": ("RM", "C"),
    "LeftWing": ("LW", "A"), "RightWing": ("RW", "A"), "LeftForward": ("CF-L", "A"), "RightForward": ("CF-R", "A"),
    "Striker": ("ST", "A"), "Attacker": ("F", "A"),
}


def _formations(metadata) -> dict[str, str]:
    out = {}
    for team in metadata.teams:
        side = team.ground.value
        value = getattr(getattr(team, "starting_formation", None), "value", None)
        if side in ("home", "away") and isinstance(value, str) and value.replace("-", "").isdigit():
            out[side] = value
    return out


def _statsbomb_nicknames(lineup: Path) -> dict[str, str]:
    """StatsBomb's lineups name players in full ("Álvaro Borja Morata Martín") and as they are known ("Álvaro
    Morata"); kloppy keeps only the first."""
    import json

    try:
        teams = json.loads(Path(lineup).read_text(encoding="utf-8"))
        return {str(p["player_id"]): p["player_nickname"] for t in teams for p in t.get("lineup", []) if p.get("player_nickname")}
    except (OSError, ValueError, TypeError, KeyError, AttributeError):
        return {}


def _players(metadata, nicknames: dict[str, str] | None = None) -> tuple[dict[int, ExtPlayer], dict[str, int], str, str]:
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
            pos, role = POSITIONS.get(str(getattr(position, "name", "") or ""), ("", ""))
            name = (nicknames or {}).get(str(p.player_id)) or p.full_name or p.name or f"Giocatore {track}"
            players[track] = ExtPlayer(track=track, team=side, name=name,
                                       number=p.jersey_no, keeper=keeper, starter=bool(getattr(p, "starting", False)),
                                       pos=pos, role=role)
    for side in ("home", "away"):
        team = [p for p in players.values() if p.team == side]
        if sum(p.starter for p in team) > 11:   # some sources mark everyone as starting: not known, then
            for p in team:
                p.starter = False
    return players, ids, names["home"], names["away"]


def _turned(xy: tuple[float, float] | None) -> tuple[float, float] | None:
    return (round(LENGTH - xy[0], 2), round(WIDTH - xy[1], 2)) if xy else None


def _frames(tracking, ids: dict[str, int], progress: Progress | None = None) -> list[ExtFrame]:
    """Kloppy frames → ExtFrames, 5 a second; each kloppy frame is let go once converted, so that the two
    copies of the match are never in memory together."""
    out: list[ExtFrame] = []
    last: dict[int, float] = {}
    flips = _flips(tracking.metadata) or (lambda period: False)
    records = tracking.records
    total = len(records) or 1
    for i in range(len(records)):
        f = records[i]
        records[i] = None
        if progress is not None and i % 2000 == 0:
            progress(i / total)
        if f is None or f.period is None:
            continue
        period = f.period.id
        t = _seconds(f.timestamp)
        if period in last and t - last[period] < STEP_S - 1e-3:
            continue
        last[period] = t
        turn = flips(period)
        players = []
        for p, data in f.players_data.items():
            xy = _xy(data.coordinates)
            if xy and p.player_id in ids:
                players.append((ids[p.player_id], *(_turned(xy) if turn else xy)))
        ball = _xy(f.ball_coordinates)
        out.append(ExtFrame(period=period, t=round(t, 2), ball=_turned(ball) if turn else ball, players=tuple(players)))
    return out


def _stream_epts(meta_path: Path, raw_path: Path, progress: Progress | None = None):
    """Metrica EPTS tracking read line by line (kloppy's reader, 1 line in 5), straight into ExtFrames:
    kloppy's loader keeps every frame as objects (about 370 MB for a match even at 5 a second).
    Returns (metadata, frames builder) or None when this kloppy has no such reader (the caller then loads it whole)."""
    try:
        from kloppy.infra.serializers.tracking.metrica_epts.metadata import load_metadata
        from kloppy.infra.serializers.tracking.metrica_epts.reader import read_raw_data
    except ImportError:
        return None
    with open(meta_path, "rb") as fh:
        metadata = load_metadata(fh)

    def frames(ids: dict[str, int]) -> list[ExtFrame]:
        flips = _flips(metadata)
        if flips is None:
            raise ExternalError("Nei metadati Metrica manca la direzione d'attacco delle squadre")
        columns = [(ids[p.player_id], f"player_{p.player_id}_x", f"player_{p.player_id}_y")
                   for team in metadata.teams for p in team.players if p.player_id in ids]
        size = raw_path.stat().st_size or 1
        out: list[ExtFrame] = []
        last: dict[int, float] = {}
        with open(raw_path, "rb") as fh:
            rows = read_raw_data(raw_data=fh, metadata=metadata, sensor_ids=[s.sensor_id for s in metadata.sensors],
                                 sample_rate=1 / 5)
            for n, row in enumerate(rows):
                if progress is not None and n % 1000 == 0:
                    progress(fh.tell() / size)
                period = row.get("period_id")
                if not period:
                    continue
                t = _seconds(row["timestamp"])
                if period in last and t - last[period] < STEP_S - 1e-3:
                    continue
                last[period] = t
                turn = flips(period)
                players = []
                for track, cx, cy in columns:
                    x, y = row.get(cx), row.get(cy)
                    if x is None or y is None or math.isnan(x) or math.isnan(y):
                        continue
                    xy = (round(x * LENGTH, 2), round(y * WIDTH, 2))
                    players.append((track, *(_turned(xy) if turn else xy)))
                bx, by = row.get("ball_x"), row.get("ball_y")
                ball = None if bx is None or by is None or math.isnan(bx) or math.isnan(by) else (round(bx * LENGTH, 2), round(by * WIDTH, 2))
                out.append(ExtFrame(period=period, t=round(t, 2), ball=_turned(ball) if turn and ball else ball, players=tuple(players)))
        return out

    return metadata, frames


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


def _period_lengths(metadata, frames: list[ExtFrame], events: list[ExtEvent]) -> dict[int, float]:
    out: dict[int, float] = {}
    for p in getattr(metadata, "periods", None) or []:
        if p.start_timestamp is not None and p.end_timestamp is not None:
            out[p.id] = round(_seconds(p.end_timestamp) - _seconds(p.start_timestamp), 2)
    for item in [*frames, *events]:   # as far as the data goes, when the source declares less
        out[item.period] = max(out.get(item.period, 0.0), item.t)
    return out


def load(provider: str, files: dict[str, Path], progress: Progress | None = None) -> ExtMatch:  # noqa: C901
    """The match in `files`. `progress` gets the share of the reading done; it may raise to stop it (that
    exception comes out as it is, never turned into a reading error)."""
    stopped: list[BaseException] = []
    if progress is not None:
        outer = progress

        def progress(value: float) -> None:
            try:
                outer(value)
            except BaseException as exc:
                stopped.append(exc)
                raise

    try:
        return _load(provider, files, progress)
    except ExternalError:
        if stopped:
            raise stopped[0] from None
        raise


def _load(provider: str, files: dict[str, Path], progress: Progress | None) -> ExtMatch:
    streamed = None
    if provider == "metrica_epts":
        check_files(provider, files)
        try:
            streamed = _stream_epts(Path(files["metadata"]), Path(files["tracking"]), progress)
        except ExternalError:
            raise
        except Exception as exc:  # noqa: BLE001 - the file's fault, in words
            raise ExternalError(f"I file non sono leggibili come dati {PROVIDERS[provider]['label']}: {exc}") from exc
    tracking, events = _read(provider, files, stream=streamed is not None)
    if streamed is not None:
        metadata = streamed[0] if events is None else events.metadata
    else:
        metadata = (tracking or events).metadata
    nicknames = _statsbomb_nicknames(files["lineup"]) if provider == "statsbomb" else None
    players, ids, home, away = _players(metadata, nicknames)
    if streamed is not None:
        try:
            frames = streamed[1](ids)
        except ExternalError:
            raise
        except Exception as exc:  # noqa: BLE001 - the file's fault, in words
            raise ExternalError(f"I file non sono leggibili come dati {PROVIDERS[provider]['label']}: {exc}") from exc
    else:
        frames = _frames(tracking, ids, progress) if tracking is not None else []
    del tracking
    ext_events = _events(events, ids) if events is not None else []
    if progress is not None:
        progress(1.0)
    return ExtMatch(
        source=PROVIDERS[provider]["label"],
        home_name=home,
        away_name=away,
        players=players,
        frames=frames,
        events=ext_events,
        period_lengths=_period_lengths(streamed[0] if streamed is not None else metadata, frames, ext_events),
        formations=_formations(metadata),
    )
