"""Export and import of a whole match (F8): one zip without the videos.

The archive holds the match database (`project.db`, a consistent copy made with SQLite's backup), the
pre-analyses (`cache/analysis/*.json.gz`) and the reports that use the match (`report/<id>.json`), plus a
manifest (`trama-gara.json`). Videos, proxies, the card picture and export leftovers never go in: an
imported match finds its videos at the saved path, or shows them missing until they are linked again.

Importing creates a new match with a new id; nothing of an existing match is touched. The archive comes
from outside, so every name must be one of the few the export writes (no paths that leave the folder),
the sizes are capped while reading (the headers are not trusted), the database must be a plain Trama
Match database (no triggers or views) and its schema is brought forward by the migrations; an archive or
a schema newer than this program is refused with a clear message.
"""

from __future__ import annotations

import json
import re
import shutil
import sqlite3
import tempfile
import uuid
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from . import db
from .reports import ReportStore
from .store import ProjectStore

FORMAT = "trama-match-gara"
VERSION = 1
MANIFEST = "trama-gara.json"
SUFFIX = ".zip"

# Caps on what an archive may hold. A match's pre-analyses are a few hundred MB at most.
MAX_ARCHIVE_BYTES = 4 * 1024**3
MAX_UNPACKED_BYTES = 8 * 1024**3
MAX_MEMBERS = 2000
MAX_MANIFEST_BYTES = 1024**2
MAX_REPORT_BYTES = 50 * 1024**2

_ANALYSIS = re.compile(r"cache/analysis/([A-Za-z0-9]{1,64})\.json\.gz")
_REPORT = re.compile(r"report/([A-Za-z0-9]{1,64})\.json")
_ALLOWED_SQL = {"table", "index"}
_CHUNK = 1024 * 1024


class ArchiveError(Exception):
    """The archive cannot be read or imported; the message is for the analyst."""


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _safe_name(text: str) -> str:
    """A file name from the match name: no separators or characters the Finder dislikes."""
    cleaned = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', " ", text).strip(" .")
    return re.sub(r"\s+", " ", cleaned)[:80] or "Gara"


def _free_path(folder: Path, stem: str) -> Path:
    candidate = folder / f"{stem}{SUFFIX}"
    n = 2
    while candidate.exists():
        candidate = folder / f"{stem} ({n}){SUFFIX}"
        n += 1
    return candidate


def _reports_of(reports: ReportStore, project_id: str) -> list[tuple[str, Path]]:
    """The reports that use the match among their matches (`matches[].project_id`)."""
    found = []
    if not reports.root.is_dir():
        return found
    for file in sorted(reports.root.glob("*/report.json")):
        try:
            doc = json.loads(file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        matches = doc.get("matches") if isinstance(doc, dict) else None
        if any(isinstance(m, dict) and m.get("project_id") == project_id for m in matches or []):
            found.append((file.parent.name, file))
    return found


def export_project(store: ProjectStore, reports: ReportStore, project_id: str, folder: Path) -> dict[str, Any]:
    """Writes the match's archive into `folder` and returns its path and what it holds.

    The zip is written next to its final name and renamed at the end, so a failure leaves no half file.
    """
    folder = Path(folder).expanduser()
    if not folder.is_dir():
        raise ArchiveError(f"La cartella non esiste: {folder}")
    project = store.get_project(project_id, with_videos=True)
    source = store.project_dir(project_id)
    analyses = sorted((source / "cache" / "analysis").glob("*.json.gz"))
    analyses = [a for a in analyses if _ANALYSIS.fullmatch(f"cache/analysis/{a.name}")]
    linked = _reports_of(reports, project_id)
    target = _free_path(folder, f"Gara - {_safe_name(project['name'])}")
    part = target.with_name(target.name + ".part")
    with tempfile.TemporaryDirectory(prefix="trama-gara-") as tmp:
        copy = Path(tmp) / "project.db"
        # A consistent copy even while the interface is saving tags: SQLite's online backup.
        with db.opened(source / "project.db") as src:
            dst = sqlite3.connect(copy)
            try:
                src.backup(dst)
                dst.execute("PRAGMA journal_mode=DELETE")
                schema = int(dst.execute("SELECT value FROM meta WHERE key='schema_version'").fetchone()[0])
            finally:
                dst.close()
        manifest = {
            "format": FORMAT, "version": VERSION, "schema_version": schema, "created_at": _now(),
            "project": {"id": project_id, "name": project["name"], "home_name": project["home_name"],
                        "away_name": project["away_name"], "match_date": project["match_date"]},
            # The videos stay out: listed only so the analyst knows what to link again.
            "videos": [{"file_name": v["file_name"], "part": v["part"]} for v in project["videos"] + project["clips"]],
            "analyses": len(analyses), "reports": [rid for rid, _ in linked],
        }
        try:
            with zipfile.ZipFile(part, "w", compression=zipfile.ZIP_DEFLATED, allowZip64=True) as zf:
                zf.writestr(MANIFEST, json.dumps(manifest, ensure_ascii=False, indent=1))
                zf.write(copy, "project.db")
                for file in analyses:
                    # Already gzip: storing it again compressed would only cost time.
                    zf.write(file, f"cache/analysis/{file.name}", compress_type=zipfile.ZIP_STORED)
                for report_id, file in linked:
                    zf.write(file, f"report/{report_id}.json")
            part.replace(target)
        except BaseException:
            part.unlink(missing_ok=True)
            raise
    return {"path": str(target), "size": target.stat().st_size, "analyses": len(analyses),
            "reports": len(linked), "videos": len(manifest["videos"])}


# -- import -----------------------------------------------------------------

def _check_members(zf: zipfile.ZipFile) -> list[zipfile.ZipInfo]:
    infos = zf.infolist()
    if len(infos) > MAX_MEMBERS:
        raise ArchiveError("Archivio non valido: contiene troppi file.")
    names = set()
    total = 0
    for info in infos:
        name = info.filename
        if info.is_dir():
            if name.rstrip("/") in ("cache", "cache/analysis", "report"):
                continue
            raise ArchiveError(f"Archivio non valido: contiene la cartella «{name}».")
        if name in names:
            raise ArchiveError(f"Archivio non valido: «{name}» compare due volte.")
        names.add(name)
        if not (name in (MANIFEST, "project.db") or _ANALYSIS.fullmatch(name) or _REPORT.fullmatch(name)):
            raise ArchiveError(f"Archivio non valido: contiene «{name}», che una gara esportata non ha.")
        total += info.file_size
    if total > MAX_UNPACKED_BYTES:
        raise ArchiveError("Archivio troppo grande per una gara.")
    for needed in (MANIFEST, "project.db"):
        if needed not in names:
            raise ArchiveError(f"Archivio non valido: manca «{needed}». È una gara esportata da Trama Match?")
    return [i for i in infos if not i.is_dir()]


def _extract(zf: zipfile.ZipFile, info: zipfile.ZipInfo, dest: Path, budget: list[int], limit: int | None = None) -> None:
    """Copies one member counting the bytes really read (a header can lie about the size)."""
    dest.parent.mkdir(parents=True, exist_ok=True)
    written = 0
    with zf.open(info) as src, open(dest, "wb") as out:
        while chunk := src.read(_CHUNK):
            written += len(chunk)
            budget[0] -= len(chunk)
            if budget[0] < 0 or (limit is not None and written > limit):
                raise ArchiveError("Archivio troppo grande per una gara.")
            out.write(chunk)


def _read_manifest(zf: zipfile.ZipFile) -> dict[str, Any]:
    with zf.open(MANIFEST) as f:
        raw = f.read(MAX_MANIFEST_BYTES + 1)
    if len(raw) > MAX_MANIFEST_BYTES:
        raise ArchiveError("Archivio non valido: descrizione troppo grande.")
    try:
        manifest = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as exc:
        raise ArchiveError("Archivio non valido: descrizione illeggibile.") from exc
    if not isinstance(manifest, dict) or manifest.get("format") != FORMAT:
        raise ArchiveError("Questo file non è una gara esportata da Trama Match.")
    version, schema = manifest.get("version"), manifest.get("schema_version")
    if not isinstance(version, int) or not isinstance(schema, int):
        raise ArchiveError("Archivio non valido: versione mancante.")
    if version > VERSION or schema > db.SCHEMA_VERSION:
        raise ArchiveError("La gara è stata esportata da una versione più nuova di Trama Match: "
                           "aggiorna il programma e riprova.")
    return manifest


def _prepare_database(path: Path, new_id: str) -> str:
    """Checks the copied database, brings it forward and gives it the new id. Returns the old id."""
    try:
        conn = sqlite3.connect(path)
    except sqlite3.Error as exc:
        raise ArchiveError("Archivio non valido: il database della gara non si apre.") from exc
    try:
        conn.execute("PRAGMA trusted_schema=OFF")
        try:
            ok = conn.execute("PRAGMA quick_check").fetchone()[0]
            kinds = {r[0] for r in conn.execute("SELECT type FROM sqlite_master")}
        except sqlite3.DatabaseError as exc:
            raise ArchiveError("Archivio non valido: il database della gara è danneggiato.") from exc
        if ok != "ok":
            raise ArchiveError("Archivio non valido: il database della gara è danneggiato.")
        if kinds - _ALLOWED_SQL:
            raise ArchiveError("Archivio non valido: il database contiene oggetti che Trama Match non crea.")
        conn.execute("PRAGMA journal_mode=DELETE")
    finally:
        conn.close()
    try:
        with db.opened(path) as conn, conn:   # runs the migrations still missing
            rows = conn.execute("SELECT id FROM project").fetchall()
            if len(rows) != 1:
                raise ArchiveError("Archivio non valido: il database non contiene una gara.")
            old_id = rows[0]["id"]
            conn.execute("UPDATE project SET id=?, updated_at=?", (new_id, _now()))
            # Proxies and running work belong to the computer the match came from.
            conn.execute("UPDATE video SET proxy_path='', proxy_progress=0, proxy_error='', "
                         "proxy_status=CASE WHEN playable=1 THEN 'none' ELSE 'pending' END")
            stopped = "Interrotta: la gara è stata importata da un archivio. Avviala di nuovo."
            conn.execute("UPDATE analysis SET status='error', error=?, finished_at=? "
                         "WHERE status IN ('pending', 'running')", (stopped, _now()))
            conn.execute("UPDATE export_job SET status='error', error=?, finished_at=? "
                         "WHERE status IN ('pending', 'running')", (stopped, _now()))
            conn.execute("UPDATE import_job SET status='error', error=?, finished_at=? "
                         "WHERE status IN ('pending', 'running')", (stopped, _now()))
        with db.opened(path) as conn:
            conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
            conn.execute("PRAGMA journal_mode=DELETE")
    except ArchiveError:
        raise
    except (sqlite3.DatabaseError, RuntimeError) as exc:
        raise ArchiveError(f"Archivio non valido: il database della gara non si aggiorna ({exc}).") from exc
    finally:
        db.forget_migrated()
    return str(old_id)


def import_project(store: ProjectStore, reports: ReportStore, archive: Path) -> dict[str, Any]:
    """Creates a new match from an archive written by `export_project`. Returns the match and a summary."""
    archive = Path(archive).expanduser()
    if not archive.is_file():
        raise ArchiveError(f"File non trovato: {archive}")
    if archive.stat().st_size > MAX_ARCHIVE_BYTES:
        raise ArchiveError("Archivio troppo grande per una gara.")
    new_id = uuid.uuid4().hex[:12]
    work = store.root / f".import-{new_id}"
    work.mkdir(parents=True)
    report_docs: list[dict[str, Any]] = []
    try:
        try:
            zf = zipfile.ZipFile(archive)
        except (zipfile.BadZipFile, OSError) as exc:
            raise ArchiveError("Il file non è un archivio zip leggibile.") from exc
        with zf:
            members = _check_members(zf)
            manifest = _read_manifest(zf)
            budget = [MAX_UNPACKED_BYTES]
            analyses = 0
            try:
                for info in members:
                    name = info.filename
                    if name == MANIFEST:
                        continue
                    if name == "project.db":
                        _extract(zf, info, work / "project.db", budget)
                    elif _ANALYSIS.fullmatch(name):
                        _extract(zf, info, work / name, budget)
                        analyses += 1
                    else:
                        with zf.open(info) as f:
                            raw = f.read(MAX_REPORT_BYTES + 1)
                        if len(raw) > MAX_REPORT_BYTES:
                            raise ArchiveError("Archivio non valido: un report è troppo grande.")
                        try:
                            doc = json.loads(raw.decode("utf-8"))
                        except (UnicodeDecodeError, ValueError) as exc:
                            raise ArchiveError("Archivio non valido: un report è illeggibile.") from exc
                        if isinstance(doc, dict):
                            report_docs.append(doc)
            except (zipfile.BadZipFile, OSError, EOFError) as exc:
                if isinstance(exc, OSError) and getattr(exc, "errno", None) == 28:
                    raise ArchiveError("Disco pieno: libera spazio e riprova.") from exc
                raise ArchiveError("Archivio danneggiato: non si legge fino in fondo.") from exc
        (work / "cache").mkdir(exist_ok=True)
        old_id = _prepare_database(work / "project.db", new_id)
        work.rename(store.project_dir(new_id))
    except BaseException:
        shutil.rmtree(work, ignore_errors=True)
        raise
    # The reports get new ids too; their link to this match follows the new id (other matches stay as they were).
    for doc in report_docs:
        matches = doc.get("matches")
        if isinstance(matches, list):
            for m in matches:
                if isinstance(m, dict) and m.get("project_id") == old_id:
                    m["project_id"] = new_id
        doc.pop("id", None)
        reports.save(None, doc)
    project = store.get_project(new_id)
    for video in project["videos"] + project["clips"]:
        if video["missing"] and video["proxy_status"] == "pending":
            # Nothing to convert until the file is linked again (the relink route starts the proxy).
            store.set_proxy_state(new_id, video["id"], status="none", progress=0)
    project = store.get_project(new_id)
    missing = sum(1 for v in project["videos"] + project["clips"] if v["missing"])
    return {"project": project, "analyses": analyses, "reports": len(report_docs), "missing_videos": missing,
            "exported_at": manifest.get("created_at")}
