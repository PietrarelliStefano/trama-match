"""Reads the analyst's decisions out of a match file (the `.zip` of «Esporta la gara…», F8) for decisions.ts.

    engine/.venv/bin/python scripts/eval/decisions_dump.py <Gara ….zip>

Prints one JSON document on stdout: the match (names, analysed team), its videos and its tags with only what the
quality figures need (type, times, origin, status, what the AI proposed). Notes, players and free labels never
leave the zip. The zip is only read: nothing is written next to it, the database goes to a temporary folder.
Standard library only, so it runs with any Python 3.11.
"""

from __future__ import annotations

import json
import shutil
import sqlite3
import sys
import tempfile
import zipfile
from pathlib import Path
from typing import Any

FORMAT = "trama-match-gara"
MAX_DB = 2 * 1024**3   # a project.db is a few MB: anything near this is not one of ours

NOT_OURS = "Non è il file di una gara di Trama Match (si fa con «Esporta» sulla scheda della gara)."


class DumpError(Exception):
    """A file this tool cannot read; the message is for the analyst."""


def _columns(conn: sqlite3.Connection, table: str) -> set[str]:
    return {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}


def dump(zip_path: Path) -> dict[str, Any]:
    try:
        zf = zipfile.ZipFile(zip_path)
    except (OSError, zipfile.BadZipFile) as exc:
        raise DumpError(f"«{zip_path}» non si apre come archivio zip: {exc}") from exc
    with zf:
        names = set(zf.namelist())
        if "manifest.json" not in names or "project.db" not in names:
            raise DumpError(NOT_OURS)
        try:
            manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
        except (ValueError, UnicodeDecodeError) as exc:
            raise DumpError(NOT_OURS) from exc
        if not isinstance(manifest, dict) or manifest.get("format") != FORMAT:
            raise DumpError(NOT_OURS)
        info = zf.getinfo("project.db")
        if info.file_size > MAX_DB:
            raise DumpError("Il database della gara è troppo grande: non è un file di Trama Match.")
        work = Path(tempfile.mkdtemp(prefix="decisioni-"))
        try:
            db = work / "project.db"
            written = 0
            with zf.open(info) as src, open(db, "wb") as out:
                while chunk := src.read(1024 * 1024):
                    written += len(chunk)
                    if written > info.file_size:
                        raise DumpError("Il database della gara è più grande di quanto dichiara: file rovinato.")
                    out.write(chunk)
            return _read(db, manifest)
        finally:
            shutil.rmtree(work, ignore_errors=True)


def _read(db: Path, manifest: dict[str, Any]) -> dict[str, Any]:
    conn = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    try:
        try:
            project = dict(conn.execute("SELECT * FROM project LIMIT 1").fetchone() or {})
            videos = [dict(r) for r in conn.execute(
                "SELECT id, part, position, duration FROM video ORDER BY position, id")]
            has_original = "ai_original" in _columns(conn, "event")
            rows = conn.execute(
                "SELECT id, video_id, kind, moment, owner, attack_phase, defense_phase, code, t_at, t_start, t_end, "
                f"origin, status{', ai_original' if has_original else ''} FROM event ORDER BY video_id, t_start").fetchall()
        except sqlite3.DatabaseError as exc:
            raise DumpError(f"Il database della gara non si legge: {exc}") from exc
    finally:
        conn.close()
    events = []
    for r in rows:
        original = None
        if has_original and r["ai_original"]:
            try:
                original = json.loads(r["ai_original"])
            except ValueError:
                original = None
        events.append({
            "id": r["id"], "video_id": r["video_id"], "kind": r["kind"], "moment": r["moment"], "owner": r["owner"],
            "attack_phase": r["attack_phase"], "defense_phase": r["defense_phase"], "code": r["code"],
            "at": r["t_at"], "start": r["t_start"], "end": r["t_end"], "origin": r["origin"], "status": r["status"],
            "ai_original": original,
            # Never copied out of the match: what the figures do not need.
            "labels": {}, "players": [], "note": "",
        })
    return {
        "match": {
            "name": project.get("name") or manifest.get("name") or "",
            "home_name": project.get("home_name") or "",
            "away_name": project.get("away_name") or "",
            "analysis_team": project.get("analysis_team") or "",
            "exported_at": manifest.get("exported_at") or "",
        },
        "videos": videos,
        "events": events,
    }


def main(argv: list[str]) -> int:
    if len(argv) != 1:
        print("Uso: python scripts/eval/decisions_dump.py <Gara ….zip>", file=sys.stderr)
        return 1
    try:
        doc = dump(Path(argv[0]))
    except DumpError as exc:
        print(str(exc), file=sys.stderr)
        return 2
    json.dump(doc, sys.stdout, ensure_ascii=False)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
