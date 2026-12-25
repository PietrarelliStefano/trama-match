"""Project storage: one folder per match, holding `project.db` and a cache.

The original video files are referenced by path and never copied or
modified; deleting a project only removes Trama Match's own folder.
"""

from __future__ import annotations

import json
import shutil
import sqlite3
import unicodedata
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from . import db
from .media import ProbeResult

PROJECT_FIELDS = ("name", "competition", "match_date", "venue",
                  "home_name", "away_name", "home_color", "away_color", "analysis_team",
                  "espn_league", "espn_event", "home_logo", "away_logo", "home_formation", "away_formation",
                  "fotmob_event", "formation_sources", "rules_profile", "rules_overrides")
EVENT_COLUMNS = {
    # API name -> column
    "id": "id", "video_id": "video_id", "kind": "kind", "moment": "moment", "owner": "owner",
    "attack_phase": "attack_phase", "defense_phase": "defense_phase", "code": "code",
    "at": "t_at", "start": "t_start", "end": "t_end", "labels": "labels", "players": "players",
    "note": "note", "origin": "origin", "status": "status",
    "ai_score": "ai_score", "ai_reason": "ai_reason", "ai_original": "ai_original",
    "principles": "principles", "outcome": "outcome",
}
VIDEO_FIELDS = ("part", "position", "kickoff_offset", "second_half")
PARTS = ("1T", "2T", "1TS", "2TS", "RIG", "ALTRO", "CLIP")
# A video that is not part of the match: only the editor's montage can use it.
EXTERNAL_PART = "CLIP"
# The picture on the match's card (poster.py), in the match's cache folder.
POSTER_FILE = "poster.jpg"


class NotFound(Exception):
    pass


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _new_id() -> str:
    return uuid.uuid4().hex[:12]


def default_name(home: str, away: str) -> str:
    return f"{home} – {away}"


# One statement per project for the cards of the match list: what has been done so far.
_WORK_SQL = """
SELECT
  (SELECT COUNT(*) FROM event WHERE status = 'confirmed') AS tags,
  (SELECT COUNT(*) FROM event WHERE status = 'proposed') AS proposals,
  (SELECT COUNT(*) FROM sequence) AS sequences,
  (SELECT COUNT(*) FROM export_job WHERE status = 'done') AS exports,
  (SELECT COUNT(*) FROM video WHERE part != 'CLIP') AS videos,
  (SELECT COUNT(*) FROM video WHERE part != 'CLIP' AND kickoff_offset IS NOT NULL) AS kickoffs,
  (SELECT COUNT(*) FROM player) AS players,
  (SELECT COUNT(*) FROM analysis a JOIN video v ON v.id = a.video_id
    WHERE v.part != 'CLIP' AND a.status = 'done') AS analysed,
  (SELECT COUNT(*) FROM analysis a JOIN video v ON v.id = a.video_id
    WHERE v.part != 'CLIP' AND a.status IN ('pending', 'running')) AS analysing,
  (SELECT COALESCE(SUM(a.progress), 0) FROM analysis a JOIN video v ON v.id = a.video_id
    WHERE v.part != 'CLIP' AND a.status IN ('pending', 'running')) AS analysing_progress,
  (SELECT COUNT(*) FROM analysis a JOIN video v ON v.id = a.video_id
    WHERE v.part != 'CLIP' AND a.status = 'error') AS analysis_errors
"""
EMPTY_WORK = {"tags": 0, "proposals": 0, "sequences": 0, "exports": 0, "reports": 0,
              "analysis": "none", "analysis_progress": 0.0, "analysed": 0, "videos": 0, "kickoffs": 0, "players": 0}


def _work_summary(conn: sqlite3.Connection) -> dict[str, Any]:
    """Work done on a project, for the match list. A database that lacks a table gives the empty summary."""
    try:
        row = dict(conn.execute(_WORK_SQL).fetchone())
    except sqlite3.OperationalError:
        return dict(EMPTY_WORK)
    videos, done, running = row["videos"], row["analysed"], row["analysing"]
    if running:
        state = "running"
    elif videos and done >= videos:
        state = "done"
    elif done:
        state = "partial"
    elif row["analysis_errors"]:
        state = "error"
    else:
        state = "none"
    # Share of the match videos analysed so far, counting the ones in progress for what they have done.
    progress = (done + min(max(row["analysing_progress"], 0.0), running)) / videos if videos else 0.0
    return {"tags": row["tags"], "proposals": row["proposals"], "sequences": row["sequences"],
            "exports": row["exports"], "reports": 0, "analysis": state,
            "analysis_progress": round(min(progress, 1.0), 3), "analysed": done, "videos": videos,
            # For the «next step» of the match: videos with the kickoff set, players in the rosters.
            "kickoffs": row["kickoffs"], "players": row["players"]}


def _plain(name: str) -> str:
    text = unicodedata.normalize("NFKD", name)
    return " ".join("".join(c for c in text if not unicodedata.combining(c)).lower().replace(".", " ").split())


def _keep_ids(players: list[dict[str, Any]], before: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Gives the players without an id the one they had in the roster before: same name, else same surname (when
    only one has it on both sides and the shirt numbers do not disagree)."""
    taken = {p["id"] for p in players if p.get("id")}
    free = [b for b in before if b["id"] not in taken]
    out = [dict(p) for p in players]

    def surname(p: dict[str, Any]) -> str:
        return (_plain(p["name"]).split() or [""])[-1]

    for p in out:
        same = next((b for b in free if not p.get("id") and _plain(b["name"]) == _plain(p["name"])), None)
        if same:
            p["id"] = same["id"]
            free.remove(same)
    lacking = [p for p in out if not p.get("id")]
    for p in lacking:
        same_name = [b for b in free if surname(b) == surname(p)]
        if len(same_name) != 1 or sum(surname(q) == surname(p) for q in lacking) != 1:
            continue
        b = same_name[0]
        if p.get("number") is not None and b["number"] is not None and p["number"] != b["number"]:
            continue
        p["id"] = b["id"]
        free.remove(b)
    return out


class ProjectStore:
    def __init__(self, projects_dir: Path):
        self.root = projects_dir
        self.root.mkdir(parents=True, exist_ok=True)
        # report.json path -> (mtime_ns, size, project ids of its linked matches)
        self._report_links: dict[Path, tuple[int, int, frozenset[str]]] = {}

    # -- paths -----------------------------------------------------------
    def project_dir(self, project_id: str) -> Path:
        if not project_id.isalnum():
            raise NotFound(project_id)
        return self.root / project_id

    def cache_dir(self, project_id: str) -> Path:
        return self.project_dir(project_id) / "cache"

    def _db_path(self, project_id: str) -> Path:
        path = self.project_dir(project_id) / "project.db"
        if not path.is_file():
            raise NotFound(project_id)
        return path

    # -- projects --------------------------------------------------------
    def create_project(self, data: dict[str, Any]) -> dict[str, Any]:
        project_id = _new_id()
        folder = self.project_dir(project_id)
        (folder / "cache").mkdir(parents=True)
        now = _now()
        row = {field: data.get(field) or "" for field in PROJECT_FIELDS}
        row["home_name"] = row["home_name"].strip() or "Casa"
        row["away_name"] = row["away_name"].strip() or "Ospite"
        row["name"] = row["name"].strip() or default_name(row["home_name"], row["away_name"])
        row["home_color"] = row["home_color"] or "#2F6FDB"  # team A of the Trama suite (vendor/trama/tokens.ts)
        row["away_color"] = row["away_color"] or "#E4572E"  # team B of the Trama suite
        with db.opened(folder / "project.db") as conn, conn:
            conn.execute(
                f"INSERT INTO project(id, {', '.join(PROJECT_FIELDS)}, created_at, updated_at) "
                f"VALUES(?, {', '.join('?' for _ in PROJECT_FIELDS)}, ?, ?)",
                (project_id, *(row[f] for f in PROJECT_FIELDS), now, now),
            )
        return self.get_project(project_id)

    def list_projects(self) -> list[dict[str, Any]]:
        projects = []
        for folder in self.root.iterdir():
            if not (folder / "project.db").is_file():
                continue
            try:
                projects.append(self.get_project(folder.name, with_videos=False, with_work=True))
            except (NotFound, sqlite3.DatabaseError, RuntimeError):
                continue  # unreadable folder: skip rather than break the list
        reports = self._reports_by_project()
        for project in projects:
            project["work"]["reports"] = reports.get(project["id"], 0)
        projects.sort(key=lambda p: p["updated_at"], reverse=True)
        return projects

    def project_work(self, project_id: str) -> dict[str, Any]:
        """The work summary of one project, as in the list (for the header of the open match)."""
        with self._closing(project_id) as conn:
            work = _work_summary(conn)
        work["reports"] = self._reports_by_project().get(project_id, 0)
        return work

    def _reports_by_project(self) -> dict[str, int]:
        """How many reports use each project as one of their matches (`matches[].project_id`).

        Reports live next to the projects folder, one JSON each; a file is read again only when it changes.
        """
        seen: dict[Path, tuple[int, int, frozenset[str]]] = {}
        counts: dict[str, int] = {}
        try:
            files = list((self.root.parent / "report").glob("*/report.json"))
        except OSError:
            files = []
        for file in files:
            try:
                stat = file.stat()
                known = self._report_links.get(file)
                if known and known[:2] == (stat.st_mtime_ns, stat.st_size):
                    ids = known[2]
                else:
                    doc = json.loads(file.read_text(encoding="utf-8"))
                    matches = doc.get("matches") if isinstance(doc, dict) else None
                    ids = frozenset(m["project_id"] for m in matches or []
                                    if isinstance(m, dict) and isinstance(m.get("project_id"), str) and m["project_id"])
            except (OSError, ValueError):
                continue
            seen[file] = (stat.st_mtime_ns, stat.st_size, ids)
            for project_id in ids:
                counts[project_id] = counts.get(project_id, 0) + 1
        self._report_links = seen
        return counts

    def get_project(self, project_id: str, with_videos: bool = True, with_work: bool = False) -> dict[str, Any]:
        with self._closing(project_id) as conn:
            row = conn.execute("SELECT * FROM project").fetchone()
            if row is None:
                raise NotFound(project_id)
            project = dict(row)
            everything = [self._video_out(dict(v)) for v in conn.execute(
                "SELECT * FROM video ORDER BY position, created_at")]
            work = _work_summary(conn) if with_work else None
        if work is not None:
            project["work"] = work
        videos = [v for v in everything if v["part"] != EXTERNAL_PART]
        project["video_count"] = len(videos)
        project["duration"] = round(sum(v["duration"] for v in videos), 3)
        project["poster"] = self.poster_stamp(project_id)
        if with_videos:
            project["videos"] = videos
            project["clips"] = [v for v in everything if v["part"] == EXTERNAL_PART]
        return project

    def poster_stamp(self, project_id: str) -> int | None:
        """Changes when the card's picture changes (the interface puts it in the address); None without one."""
        try:
            return (self.cache_dir(project_id) / POSTER_FILE).stat().st_mtime_ns
        except OSError:
            return None

    def update_project(self, project_id: str, data: dict[str, Any]) -> dict[str, Any]:
        changes = {k: v for k, v in data.items() if k in PROJECT_FIELDS and v is not None}
        if isinstance(changes.get("rules_overrides"), dict):
            # The values changed for this match only, as JSON text (empty object = none: back to the profile).
            changes["rules_overrides"] = json.dumps(changes["rules_overrides"], ensure_ascii=False) if changes["rules_overrides"] else ""
        if changes:
            with self._closing(project_id) as conn, conn:
                sets = ", ".join(f"{k}=?" for k in changes)
                conn.execute(f"UPDATE project SET {sets}, updated_at=?",
                             (*changes.values(), _now()))
        return self.get_project(project_id)

    def delete_project(self, project_id: str) -> None:
        self._db_path(project_id)  # raises NotFound
        shutil.rmtree(self.project_dir(project_id))

    def touch(self, conn: sqlite3.Connection) -> None:
        conn.execute("UPDATE project SET updated_at=?", (_now(),))

    # -- videos ----------------------------------------------------------
    def add_video(self, project_id: str, path: Path, part: str, info: ProbeResult) -> dict[str, Any]:
        video_id = _new_id()
        with self._closing(project_id) as conn, conn:
            position = conn.execute("SELECT COALESCE(MAX(position) + 1, 0) FROM video").fetchone()[0]
            conn.execute(
                "INSERT INTO video(id, path, part, position, duration, fps, width, height, "
                "video_codec, audio_codec, container, size_bytes, playable, proxy_status, created_at) "
                "VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (video_id, str(path), part, position, info.duration, info.fps, info.width,
                 info.height, info.video_codec, info.audio_codec, info.container,
                 info.size_bytes, int(info.playable),
                 "none" if info.playable else "pending", _now()),
            )
            self.touch(conn)
        return self.get_video(project_id, video_id)

    def get_video(self, project_id: str, video_id: str) -> dict[str, Any]:
        with self._closing(project_id) as conn:
            row = conn.execute("SELECT * FROM video WHERE id=?", (video_id,)).fetchone()
        if row is None:
            raise NotFound(video_id)
        return self._video_out(dict(row))

    def update_video(self, project_id: str, video_id: str, data: dict[str, Any]) -> dict[str, Any]:
        changes = {k: v for k, v in data.items() if k in VIDEO_FIELDS}
        self.get_video(project_id, video_id)
        if changes:
            with self._closing(project_id) as conn, conn:
                sets = ", ".join(f"{k}=?" for k in changes)
                conn.execute(f"UPDATE video SET {sets} WHERE id=?", (*changes.values(), video_id))
                self.touch(conn)
        return self.get_video(project_id, video_id)

    def relink_video(self, project_id: str, video_id: str, path: Path, info: ProbeResult) -> dict[str, Any]:
        """Points a video at its file in a new place (moved folder, match imported from another computer). The id stays,
        so tags, kickoff and pre-analysis stay attached; the technical fields come from the file found. The caller
        checks it is the same video (`media.same_video`)."""
        video = self.get_video(project_id, video_id)
        proxy_ok = video["proxy_status"] == "done" and bool(video["proxy_path"]) and Path(video["proxy_path"]).is_file()
        if info.playable:
            proxy = (video["proxy_status"], video["proxy_path"], video["proxy_error"]) if proxy_ok else ("none", "", "")
        else:
            proxy = ("done", video["proxy_path"], "") if proxy_ok else ("pending", "", "")
        with self._closing(project_id) as conn, conn:
            conn.execute(
                "UPDATE video SET path=?, duration=?, fps=?, width=?, height=?, video_codec=?, audio_codec=?, "
                "container=?, size_bytes=?, playable=?, proxy_status=?, proxy_path=?, proxy_error=?, proxy_progress=0 "
                "WHERE id=?",
                (str(path), info.duration, info.fps, info.width, info.height, info.video_codec, info.audio_codec,
                 info.container, info.size_bytes, int(info.playable), *proxy, video_id),
            )
            self.touch(conn)
        return self.get_video(project_id, video_id)

    def set_proxy_state(self, project_id: str, video_id: str, *, status: str,
                        progress: float | None = None, path: str | None = None,
                        error: str = "") -> None:
        with self._closing(project_id) as conn, conn:
            conn.execute(
                "UPDATE video SET proxy_status=?, proxy_progress=COALESCE(?, proxy_progress), "
                "proxy_path=COALESCE(?, proxy_path), proxy_error=? WHERE id=?",
                (status, progress, path, error, video_id),
            )

    def delete_video(self, project_id: str, video_id: str) -> None:
        video = self.get_video(project_id, video_id)
        with self._closing(project_id) as conn, conn:
            conn.execute("DELETE FROM video WHERE id=?", (video_id,))
            self.touch(conn)
        if video["proxy_path"]:
            Path(video["proxy_path"]).unlink(missing_ok=True)
        # Trama Match's own files about the video (never the video itself).
        self.analysis_path(project_id, video_id).unlink(missing_ok=True)

    def pending_proxies(self) -> list[tuple[str, str]]:
        """Proxies interrupted by a shutdown, to resume at startup."""
        todo = []
        for project in self.list_projects():
            with self._closing(project["id"]) as conn:
                for row in conn.execute(
                        "SELECT id FROM video WHERE proxy_status IN ('pending', 'running')"):
                    todo.append((project["id"], row["id"]))
        return todo

    # -- players ---------------------------------------------------------
    def list_players(self, project_id: str) -> list[dict[str, Any]]:
        with self._closing(project_id) as conn:
            rows = conn.execute("SELECT * FROM player ORDER BY team, position").fetchall()
        return [{**dict(r), "starter": bool(r["starter"])} for r in rows]

    def replace_players(self, project_id: str, team: str, players: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """The roster of one team is saved as a whole (it is edited as a list). A roster read again (ESPN, a list
        pasted) comes without ids: who was already there keeps theirs, or the tags would lose their players."""
        with self._closing(project_id) as conn, conn:
            before = [dict(r) for r in conn.execute("SELECT id, number, name FROM player WHERE team=?", (team,))]
            players = _keep_ids(players, before)
            conn.execute("DELETE FROM player WHERE team=?", (team,))
            for index, p in enumerate(players):
                conn.execute(
                    "INSERT INTO player(id, team, number, name, role, starter, position, minutes, sub_in, sub_out, pos, slot_x, slot_y) "
                    "VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (p.get("id") or _new_id(), team, p.get("number"), p["name"].strip(),
                     p.get("role", ""), int(bool(p.get("starter"))), index,
                     p.get("minutes"), p.get("sub_in"), p.get("sub_out"), p.get("pos") or "", p.get("slot_x"), p.get("slot_y")),
                )
            self.touch(conn)
        return self.list_players(project_id)

    def fill_positions(self, project_id: str, team: str, positions: dict[str, str]) -> None:
        """Adds the ESPN position by player name, only where the roster has none (the analyst's edits stay)."""
        with self._closing(project_id) as conn, conn:
            for name, pos in positions.items():
                conn.execute("UPDATE player SET pos=? WHERE team=? AND name=? AND pos=''", (pos, team, name))

    def set_places(self, project_id: str, places: dict[str, tuple[float, float]]) -> None:
        """Each starter's place on the pitch, by player id."""
        with self._closing(project_id) as conn, conn:
            for player_id, (x, y) in places.items():
                conn.execute("UPDATE player SET slot_x=?, slot_y=? WHERE id=?", (x, y, player_id))

    # -- events ----------------------------------------------------------
    def list_events(self, project_id: str, video_id: str | None = None) -> list[dict[str, Any]]:
        sql = "SELECT * FROM event"
        args: tuple[Any, ...] = ()
        if video_id:
            sql += " WHERE video_id=?"
            args = (video_id,)
        with self._closing(project_id) as conn:
            rows = conn.execute(sql + " ORDER BY t_start, created_at", args).fetchall()
        return [self._event_out(dict(r)) for r in rows]

    def apply_events(self, project_id: str, upsert: list[dict[str, Any]], delete: list[str]) -> None:
        """Insert/replace and delete events in one transaction (one user action or undo step)."""
        now = _now()
        with self._closing(project_id) as conn, conn:
            video_ids = {r["id"] for r in conn.execute("SELECT id FROM video")}
            for event in upsert:
                if event["video_id"] not in video_ids:
                    raise NotFound(event["video_id"])
                row = {col: event.get(key) for key, col in EVENT_COLUMNS.items()}
                row["labels"] = json.dumps(event.get("labels") or {}, ensure_ascii=False)
                row["players"] = json.dumps(event.get("players") or [])
                row["ai_original"] = json.dumps(event["ai_original"]) if event.get("ai_original") else None
                row["principles"] = json.dumps(event.get("principles") or [])
                for key in ("moment", "owner", "attack_phase", "defense_phase", "code", "note", "ai_reason", "outcome"):
                    row[key] = row[key] or ""
                row["origin"] = row["origin"] or "manual"
                row["status"] = row["status"] or "confirmed"
                cols = list(row)
                conn.execute(
                    f"INSERT INTO event({', '.join(cols)}, created_at, updated_at) "
                    f"VALUES({', '.join('?' for _ in cols)}, ?, ?) "
                    f"ON CONFLICT(id) DO UPDATE SET "
                    + ", ".join(f"{c}=excluded.{c}" for c in cols if c != "id")
                    + ", updated_at=excluded.updated_at",
                    (*row.values(), now, now),
                )
            if delete:
                conn.executemany("DELETE FROM event WHERE id=?", [(i,) for i in delete])
            if upsert or delete:
                self.touch(conn)

    @staticmethod
    def _event_out(row: dict[str, Any]) -> dict[str, Any]:
        out = {key: row[col] for key, col in EVENT_COLUMNS.items()}
        out["labels"] = json.loads(row["labels"] or "{}")
        out["players"] = json.loads(row["players"] or "[]")
        out["ai_original"] = json.loads(row["ai_original"]) if row.get("ai_original") else None
        out["principles"] = json.loads(row.get("principles") or "[]")
        out["outcome"] = row.get("outcome") or ""
        out["created_at"] = row["created_at"]
        out["updated_at"] = row["updated_at"]
        return out

    # -- sequences (editor) ---------------------------------------------
    def list_sequences(self, project_id: str) -> list[dict[str, Any]]:
        with self._closing(project_id) as conn:
            rows = conn.execute("SELECT * FROM sequence ORDER BY position, created_at").fetchall()
        return [self._sequence_out(dict(r)) for r in rows]

    def get_sequence(self, project_id: str, sequence_id: str) -> dict[str, Any]:
        with self._closing(project_id) as conn:
            row = conn.execute("SELECT * FROM sequence WHERE id=?", (sequence_id,)).fetchone()
        if row is None:
            raise NotFound(sequence_id)
        return self._sequence_out(dict(row))

    def create_sequence(self, project_id: str, name: str, doc: dict[str, Any] | None = None) -> dict[str, Any]:
        sequence_id = _new_id()
        now = _now()
        with self._closing(project_id) as conn, conn:
            position = conn.execute("SELECT COALESCE(MAX(position) + 1, 0) FROM sequence").fetchone()[0]
            conn.execute(
                "INSERT INTO sequence(id, name, doc, position, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?)",
                (sequence_id, name, json.dumps(doc or {"version": 1, "items": []}, ensure_ascii=False), position, now, now),
            )
            self.touch(conn)
        return self.get_sequence(project_id, sequence_id)

    def update_sequence(self, project_id: str, sequence_id: str, name: str | None, doc: dict[str, Any] | None) -> dict[str, Any]:
        self.get_sequence(project_id, sequence_id)
        with self._closing(project_id) as conn, conn:
            if name is not None:
                conn.execute("UPDATE sequence SET name=?, updated_at=? WHERE id=?", (name, _now(), sequence_id))
            if doc is not None:
                conn.execute("UPDATE sequence SET doc=?, updated_at=? WHERE id=?",
                             (json.dumps(doc, ensure_ascii=False), _now(), sequence_id))
            self.touch(conn)
        return self.get_sequence(project_id, sequence_id)

    def delete_sequence(self, project_id: str, sequence_id: str) -> None:
        self.get_sequence(project_id, sequence_id)
        with self._closing(project_id) as conn, conn:
            conn.execute("DELETE FROM sequence WHERE id=?", (sequence_id,))
            self.touch(conn)

    @staticmethod
    def _sequence_out(row: dict[str, Any]) -> dict[str, Any]:
        row["doc"] = json.loads(row["doc"] or "{}")
        return row

    # -- export jobs -----------------------------------------------------
    def create_export(self, project_id: str, name: str, mode: str, folder: str, plan: dict[str, Any]) -> dict[str, Any]:
        export_id = _new_id()
        with self._closing(project_id) as conn, conn:
            conn.execute(
                "INSERT INTO export_job(id, name, mode, folder, plan, created_at) VALUES(?, ?, ?, ?, ?, ?)",
                (export_id, name, mode, folder, json.dumps(plan, ensure_ascii=False), _now()),
            )
        return self.get_export(project_id, export_id)

    def get_export(self, project_id: str, export_id: str, with_plan: bool = False) -> dict[str, Any]:
        with self._closing(project_id) as conn:
            row = conn.execute("SELECT * FROM export_job WHERE id=?", (export_id,)).fetchone()
        if row is None:
            raise NotFound(export_id)
        return self._export_out(dict(row), with_plan)

    def list_exports(self, project_id: str) -> list[dict[str, Any]]:
        with self._closing(project_id) as conn:
            rows = conn.execute("SELECT * FROM export_job ORDER BY created_at DESC").fetchall()
        return [self._export_out(dict(r), False) for r in rows]

    def set_export_state(self, project_id: str, export_id: str, *, status: str, progress: float | None = None,
                         outputs: list[str] | None = None, error: str = "") -> None:
        finished = _now() if status in ("done", "error", "cancelled") else None
        with self._closing(project_id) as conn, conn:
            conn.execute(
                "UPDATE export_job SET status=?, progress=COALESCE(?, progress), "
                "outputs=COALESCE(?, outputs), error=?, finished_at=COALESCE(?, finished_at) WHERE id=?",
                (status, progress, json.dumps(outputs) if outputs is not None else None, error, finished, export_id),
            )

    def delete_export(self, project_id: str, export_id: str) -> None:
        self.get_export(project_id, export_id)
        with self._closing(project_id) as conn, conn:
            conn.execute("DELETE FROM export_job WHERE id=?", (export_id,))

    def recent_exports(self, recent_s: float) -> list[dict[str, Any]]:
        """The exports of every match that are not over, and those over in the last `recent_s` seconds, newest first,
        each with its match (`project_id`, `project_name`): the job centre shows them from any match (A1).
        An unreadable match is skipped, as in `list_projects`."""
        cutoff = datetime.fromtimestamp(datetime.now(timezone.utc).timestamp() - recent_s, timezone.utc)
        since = cutoff.isoformat(timespec="seconds")
        out: list[dict[str, Any]] = []
        for folder in self.root.iterdir():
            if not (folder / "project.db").is_file():
                continue
            try:
                with self._closing(folder.name) as conn:
                    project = conn.execute("SELECT name FROM project").fetchone()
                    rows = conn.execute(
                        "SELECT * FROM export_job WHERE status IN ('queued', 'pending', 'running') "
                        "OR (finished_at IS NOT NULL AND finished_at >= ?)",
                        (since,),
                    ).fetchall()
            except (NotFound, sqlite3.DatabaseError, RuntimeError):
                continue
            if project is None:
                continue
            for r in rows:
                out.append({**self._export_out(dict(r), False), "project_id": folder.name, "project_name": project["name"]})
        out.sort(key=lambda e: e.get("created_at") or "", reverse=True)
        return out

    def interrupted_exports(self) -> list[tuple[str, str]]:
        found = []
        for project in self.list_projects():
            with self._closing(project["id"]) as conn:
                for row in conn.execute("SELECT id FROM export_job WHERE status IN ('pending', 'running')"):
                    found.append((project["id"], row["id"]))
        return found

    @staticmethod
    def _export_out(row: dict[str, Any], with_plan: bool) -> dict[str, Any]:
        row["outputs"] = json.loads(row["outputs"] or "[]")
        plan = json.loads(row.pop("plan") or "{}")
        if with_plan:
            row["plan"] = plan
        return row

    # -- AI analysis -----------------------------------------------------
    def analysis_path(self, project_id: str, video_id: str) -> Path:
        return self.cache_dir(project_id) / "analysis" / f"{video_id}.json.gz"

    def get_analysis(self, project_id: str, video_id: str) -> dict[str, Any] | None:
        self.get_video(project_id, video_id)
        with self._closing(project_id) as conn:
            row = conn.execute("SELECT * FROM analysis WHERE video_id=?", (video_id,)).fetchone()
        if row is None:
            return None
        out = dict(row)
        out["stats"] = json.loads(out["stats"] or "{}")
        out["team_map"] = json.loads(out["team_map"] or "{}")
        out["has_data"] = self.analysis_path(project_id, video_id).is_file()
        return out

    def start_analysis(self, project_id: str, video_id: str) -> None:
        self.get_video(project_id, video_id)
        with self._closing(project_id) as conn, conn:
            conn.execute(
                "INSERT INTO analysis(video_id, status, progress, error, created_at) VALUES(?, 'pending', 0, '', ?) "
                "ON CONFLICT(video_id) DO UPDATE SET status='pending', progress=0, error='', finished_at=NULL",
                (video_id, _now()),
            )

    def set_analysis_state(self, project_id: str, video_id: str, *, status: str, progress: float | None = None,
                           error: str = "", stats: dict[str, Any] | None = None,
                           team_map: dict[str, str] | None = None) -> None:
        finished = _now() if status in ("done", "error") else None
        with self._closing(project_id) as conn, conn:
            conn.execute(
                "UPDATE analysis SET status=?, progress=COALESCE(?, progress), error=?, "
                "stats=COALESCE(?, stats), team_map=COALESCE(?, team_map), finished_at=COALESCE(?, finished_at) "
                "WHERE video_id=?",
                (status, progress, error, json.dumps(stats) if stats is not None else None,
                 json.dumps(team_map) if team_map is not None else None, finished, video_id),
            )

    def set_team_map(self, project_id: str, video_id: str, team_map: dict[str, str]) -> None:
        with self._closing(project_id) as conn, conn:
            conn.execute("UPDATE analysis SET team_map=? WHERE video_id=?", (json.dumps(team_map), video_id))

    def interrupted_analyses(self) -> list[tuple[str, str]]:
        found = []
        for project in self.list_projects():
            with self._closing(project["id"]) as conn:
                for row in conn.execute("SELECT video_id FROM analysis WHERE status IN ('pending', 'running')"):
                    found.append((project["id"], row["video_id"]))
        return found

    # -- helpers ---------------------------------------------------------
    def _closing(self, project_id: str):
        return db.opened(self._db_path(project_id))

    @staticmethod
    def _video_out(row: dict[str, Any]) -> dict[str, Any]:
        row["playable"] = bool(row["playable"])
        row["missing"] = not Path(row["path"]).is_file()
        row["file_name"] = Path(row["path"]).name
        proxy_ok = row["proxy_status"] == "done" and Path(row["proxy_path"]).is_file()
        row["ready"] = (row["playable"] and not row["missing"]) or proxy_ok
        return row
