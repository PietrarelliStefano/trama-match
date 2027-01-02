"""Export and import of a whole match as one file (F8, `docs/PROGETTAZIONE.md` §3.0b).

The file is a zip with `manifest.json`, a consistent copy of `project.db` (SQLite's backup, safe while the match is
open), the pre-analyses, the reports that use the match and its ESPN logos. Never the videos, proxies, the card's
picture or the exports: they are made again or stay where they are.

Importing always makes a new match with a new id, so a backup never overwrites the work in progress. The archive is
checked before anything is written where the analyst would see it: only the expected names, size limits against zip
bombs, a format and a schema not newer than this program, an intact database. It is unpacked in a temporary folder
next to `progetti/` and moved in only at the end: never a match or a file left halfway.
"""

from __future__ import annotations

import gzip
import json
import os
import re
import shutil
import sqlite3
import stat
import tempfile
import zipfile
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Any

from . import __version__, db
from .reports import ReportStore
from .store import NotFound, ProjectStore, _new_id, _now

FORMAT = "trama-match-gara"
VERSION = 1

MAX_TOTAL = 4 * 1024 ** 3      # bytes, once unpacked
MAX_FILES = 400              # the key moments of the reports bring two pictures each (F10b)
MAX_RATIO = 100                # unpacked / packed, for the entries big enough to matter
RATIO_FROM = 1024 * 1024       # tiny files (an almost empty database) can compress more than that honestly
MAX_LOGOS = 20
MAX_REPORT_PICTURE = 4 * 1024 * 1024

NEWER = "Questo file viene da una versione più recente di Trama Match: aggiorna il programma."
NOT_OURS = "Questo file non è una gara esportata da Trama Match."

_ANALYSIS = re.compile(r"cache/analysis/([A-Za-z0-9]{1,64})\.json\.gz")
_REPORT = re.compile(r"report/(\d{1,3})/report\.json")
# The pictures of a report's key moments (F10b), next to its report.json.
_REPORT_FILE = re.compile(r"report/(\d{1,3})/(moment-[a-z0-9]{1,24}-(?:fermo|campo)\.jpg|clip-[0-9a-f]{12}\.jpg)")
_LOGO = re.compile(r"loghi/(espn-\d{1,12}\.png)")
_LOGO_NAME = re.compile(r"espn-\d{1,12}\.png")
_PNG = b"\x89PNG\r\n\x1a\n"
_JPEG = b"\xff\xd8\xff"


class TransferError(Exception):
    """Why the match cannot be exported or imported, in Italian for the analyst."""


# -- names ------------------------------------------------------------------------------------------


def _date_part(match_date: str) -> str:
    """gg-mm-aaaa from the stored date (aaaa-mm-gg); empty when there is none."""
    found = re.fullmatch(r"(\d{4})-(\d{2})-(\d{2})", (match_date or "").strip())
    return f"{found[3]}-{found[2]}-{found[1]}" if found else ""


def archive_name(project: dict[str, Any]) -> str:
    """`Gara <Casa>–<Ospite> <gg-mm-aaaa>.zip`, without the characters the Finder or other systems refuse."""
    title = f"Gara {project.get('home_name') or 'Casa'}–{project.get('away_name') or 'Ospite'}"
    date = _date_part(project.get("match_date") or "")
    name = f"{title} {date}" if date else title
    name = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', " ", name)
    return re.sub(r"\s+", " ", name).strip() + ".zip"


def _free_path(folder: Path, name: str) -> Path:
    """`name` in `folder`, or `name (2)`, `name (3)`… when a file with that name is already there."""
    target = folder / name
    stem, suffix = target.stem, target.suffix
    n = 2
    while target.exists() or target.with_name(target.stem + ".part" + suffix).exists():
        target = folder / f"{stem} ({n}){suffix}"
        n += 1
    return target


# -- export -----------------------------------------------------------------------------------------


def _backup(src: Path, dst: Path) -> None:
    """A consistent copy of the database, also while the match is open and being written."""
    source = sqlite3.connect(src, timeout=10)
    try:
        target = sqlite3.connect(dst)
        try:
            source.backup(target)
            target.execute("PRAGMA journal_mode=DELETE")   # one file, no -wal next to it
        finally:
            target.close()
    finally:
        source.close()


def _reports_of(reports: ReportStore, project_id: str) -> list[tuple[Path, dict[str, Any]]]:
    out = []
    if not reports.root.is_dir():
        return out
    for file in sorted(reports.root.glob("*/report.json")):
        try:
            doc = json.loads(file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if not isinstance(doc, dict):
            continue
        # The matches of the report, or a montage of this match explained in it (R2).
        linked = [*(doc.get("matches") or []), *(doc.get("clip_links") or [])]
        if any(isinstance(m, dict) and m.get("project_id") == project_id for m in linked):
            out.append((file.parent, doc))
    return out


def export_project(store: ProjectStore, reports: ReportStore, logos_dir: Path, project_id: str, folder: Path) -> Path:
    """Writes the match's file in `folder` and returns its path. The folder must exist or be creatable (checked by the route)."""
    project = store.get_project(project_id)
    folder.mkdir(parents=True, exist_ok=True)
    target = _free_path(folder, archive_name(project))
    part = target.with_name(target.stem + ".part.zip")
    work = Path(tempfile.mkdtemp(prefix=".esporta-", dir=store.root.parent))
    try:
        copy = work / "project.db"
        _backup(store.project_dir(project_id) / "project.db", copy)
        conn = sqlite3.connect(copy)
        conn.row_factory = sqlite3.Row
        try:
            schema = db.current_version(conn)
            done = [r[0] for r in conn.execute("SELECT video_id FROM analysis WHERE status = 'done'")]
        finally:
            conn.close()
        analyses = [(v, store.analysis_path(project_id, v)) for v in done]
        analyses = [(v, p) for v, p in analyses if p.is_file()]
        docs = _reports_of(reports, project_id)
        logos = {name for name in (project.get("home_logo"), project.get("away_logo")) if name and _LOGO_NAME.fullmatch(name)}
        for _, doc in docs:
            logos.update(_LOGO_NAME.findall(json.dumps(doc, ensure_ascii=False)))
        logos = sorted(name for name in logos if (logos_dir / name).is_file())[:MAX_LOGOS]
        manifest = {
            "format": FORMAT, "version": VERSION, "schema_version": schema, "app_version": __version__,
            "exported_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "project_id": project_id, "name": project["name"],
            "analyses": len(analyses), "reports": len(docs), "logos": len(logos),
        }
        with zipfile.ZipFile(part, "w") as zf:
            zf.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=1), zipfile.ZIP_DEFLATED)
            zf.write(copy, "project.db", zipfile.ZIP_DEFLATED)
            for video_id, path in analyses:   # already gzip: stored as they are
                zf.write(path, f"cache/analysis/{video_id}.json.gz", zipfile.ZIP_STORED)
            for n, (report_dir, doc) in enumerate(docs, 1):
                zf.writestr(f"report/{n}/report.json", json.dumps(doc, ensure_ascii=False, indent=1), zipfile.ZIP_DEFLATED)
                for name in _moment_files(doc):
                    if (report_dir / name).is_file():   # JPEG already: stored as they are
                        zf.write(report_dir / name, f"report/{n}/{name}", zipfile.ZIP_STORED)
            for name in logos:
                zf.write(logos_dir / name, f"loghi/{name}", zipfile.ZIP_STORED)
        part.replace(target)
        return target
    except OSError as exc:
        raise TransferError(f"Il file della gara non si è potuto scrivere in «{folder}»: {_why(exc)}") from exc
    finally:
        part.unlink(missing_ok=True)
        shutil.rmtree(work, ignore_errors=True)


def _why(exc: OSError) -> str:
    if exc.errno == 28:
        return "il disco è pieno."
    if isinstance(exc, PermissionError):
        return "qui non si può scrivere."
    return exc.strerror or str(exc)


# -- import -----------------------------------------------------------------------------------------


def _moment_files(doc: dict[str, Any]) -> list[str]:
    """The pictures a report's key moments and clips name (checked as the report store checks them)."""
    out = []
    for m in doc.get("moments") or []:
        for key in ("still", "field"):
            name = m.get(key) if isinstance(m, dict) else None
            if isinstance(name, str) and _REPORT_FILE.fullmatch(f"report/1/{name}"):
                out.append(name)
    images = doc.get("clip_images") if isinstance(doc.get("clip_images"), dict) else {}
    out += [n for n in images.values() if isinstance(n, str) and _REPORT_FILE.fullmatch(f"report/1/{n}")]
    return out


def _check_entries(zf: zipfile.ZipFile) -> list[zipfile.ZipInfo]:
    infos = zf.infolist()
    if len(infos) > MAX_FILES:
        raise TransferError(f"L'archivio contiene troppi file ({len(infos)}): non è una gara di Trama Match.")
    seen: set[str] = set()
    total = 0
    for info in infos:
        name = info.filename
        path = PurePosixPath(name)
        if "\\" in name or path.is_absolute() or re.match(r"[A-Za-z]:", name) or ".." in path.parts:
            raise TransferError(f"L'archivio contiene un percorso non ammesso («{name}»): importazione annullata.")
        if stat.S_ISLNK(info.external_attr >> 16):
            raise TransferError(f"L'archivio contiene un collegamento («{name}»): importazione annullata.")
        allowed = name in ("manifest.json", "project.db") or any(p.fullmatch(name) for p in (_ANALYSIS, _REPORT, _REPORT_FILE, _LOGO))
        if not allowed or name in seen:
            raise TransferError(f"L'archivio contiene un file inatteso («{name}»): non è una gara di Trama Match.")
        seen.add(name)
        total += info.file_size
        if info.file_size >= RATIO_FROM and info.file_size > MAX_RATIO * max(info.compress_size, 1):
            raise TransferError("L'archivio è compresso in modo sospetto: importazione annullata.")
    if total > MAX_TOTAL:
        raise TransferError("L'archivio è troppo grande una volta decompresso (oltre 4 GB): importazione annullata.")
    if "manifest.json" not in seen or "project.db" not in seen:
        raise TransferError(NOT_OURS)
    return infos


def _extract(zf: zipfile.ZipFile, info: zipfile.ZipInfo, dst: Path, budget: list[int]) -> None:
    """Unpacks one entry, never more than it declares (the declared sizes can lie) nor than the total budget."""
    dst.parent.mkdir(parents=True, exist_ok=True)
    written = 0
    with zf.open(info) as src, open(dst, "wb") as out:
        while chunk := src.read(1024 * 1024):
            written += len(chunk)
            budget[0] -= len(chunk)
            if written > info.file_size or budget[0] < 0:
                raise TransferError("L'archivio è troppo grande una volta decompresso: importazione annullata.")
            out.write(chunk)


def _read_manifest(zf: zipfile.ZipFile) -> dict[str, Any]:
    try:
        manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
    except (ValueError, UnicodeDecodeError) as exc:
        raise TransferError(NOT_OURS) from exc
    if not isinstance(manifest, dict) or manifest.get("format") != FORMAT:
        raise TransferError(NOT_OURS)
    version, schema = manifest.get("version"), manifest.get("schema_version")
    if not isinstance(version, int) or not isinstance(schema, int):
        raise TransferError(NOT_OURS)
    if version > VERSION or schema > len(db.MIGRATIONS):
        raise TransferError(NEWER)
    return manifest


def _copy_name(store: ProjectStore, name: str) -> str:
    taken = set()
    for folder in store.root.iterdir():
        if (folder / "project.db").is_file() and folder.name.isalnum():
            try:
                taken.add(store.get_project(folder.name, with_videos=False)["name"])
            except (NotFound, sqlite3.DatabaseError, RuntimeError):
                continue
    if name not in taken:
        return name
    candidate, n = f"{name} (copia)", 2
    while candidate in taken:
        candidate = f"{name} (copia {n})"
        n += 1
    return candidate


def _prepare_database(path: Path, store: ProjectStore, new_id: str) -> tuple[str, set[str]]:
    """Checks the unpacked database, brings it to the current schema and makes it a new match.
    Returns the old project id and the ids of the videos whose pre-analysis is done."""
    try:
        conn = sqlite3.connect(path)
        conn.row_factory = sqlite3.Row
    except sqlite3.DatabaseError as exc:
        raise TransferError("Il database della gara nell'archivio è rovinato: importazione annullata.") from exc
    try:
        try:
            ok = conn.execute("PRAGMA integrity_check").fetchone()
            if not ok or ok[0] != "ok":
                raise TransferError("Il database della gara nell'archivio è rovinato: importazione annullata.")
            if db.current_version(conn) > len(db.MIGRATIONS):
                raise TransferError(NEWER)
            db.migrate(conn)
            rows = conn.execute("SELECT id, name FROM project").fetchall()
        except sqlite3.DatabaseError as exc:
            raise TransferError("Il database della gara nell'archivio è rovinato: importazione annullata.") from exc
        if len(rows) != 1:
            raise TransferError("Il database della gara nell'archivio è rovinato: importazione annullata.")
        old_id, name = rows[0]
        with conn:
            conn.execute("UPDATE project SET id=?, name=?, updated_at=?", (new_id, _copy_name(store, name), _now()))
            # The proxies were on the other computer: made again once the video is found (videos route).
            conn.execute("UPDATE video SET proxy_path='', proxy_progress=0, "
                         "proxy_status=CASE WHEN playable THEN 'none' ELSE 'error' END, "
                         "proxy_error=CASE WHEN playable THEN '' ELSE 'Si prepara quando il video è ricollegato.' END")
            # Work halfway when the match was exported: its files did not come along.
            conn.execute("DELETE FROM analysis WHERE status != 'done'")
            conn.execute("UPDATE export_job SET status='error', error='Interrotto: la gara è stata esportata durante l''export.' "
                         "WHERE status IN ('pending', 'running')")
            conn.execute("UPDATE import_job SET status='error', error='Interrotto: la gara è stata esportata durante l''importazione.' "
                         "WHERE status IN ('pending', 'running')")
        done = {r[0] for r in conn.execute("SELECT video_id FROM analysis")}
        conn.execute("PRAGMA journal_mode=WAL")
        return old_id, done
    finally:
        conn.close()


def _check_analysis(path: Path) -> bool:
    try:
        with gzip.open(path, "rt", encoding="utf-8") as fh:
            return isinstance(json.load(fh), dict)
    except (OSError, ValueError, EOFError):
        return False


def import_project(store: ProjectStore, reports: ReportStore, logos_dir: Path, zip_path: Path) -> dict[str, Any]:
    """Makes a new match from the file. Returns {"project", "reports", "missing_videos"}."""
    if not zip_path.is_file():
        raise TransferError(f"File non trovato: {zip_path}")
    if not zipfile.is_zipfile(zip_path):
        raise TransferError(NOT_OURS)
    new_id = _new_id()
    work = Path(tempfile.mkdtemp(prefix=".importa-", dir=store.root.parent))
    moved = False
    saved: list[str] = []
    try:
        with zipfile.ZipFile(zip_path) as zf:
            infos = _check_entries(zf)
            manifest = _read_manifest(zf)
            budget = [MAX_TOTAL]
            folder = work / new_id
            (folder / "cache" / "analysis").mkdir(parents=True)
            report_docs: list[tuple[str, dict[str, Any]]] = []
            report_pictures: dict[str, dict[str, bytes]] = {}
            logos: list[tuple[str, Path]] = []
            for info in infos:
                name = info.filename
                if name == "manifest.json":
                    continue
                if name == "project.db":
                    dst = folder / "project.db"
                elif m := _ANALYSIS.fullmatch(name):
                    dst = folder / "cache" / "analysis" / f"{m[1]}.json.gz"
                elif _REPORT.fullmatch(name) or _REPORT_FILE.fullmatch(name):
                    dst = work / "report" / name
                else:
                    dst = work / "loghi" / _LOGO.fullmatch(name)[1]
                _extract(zf, info, dst, budget)
                if _REPORT.fullmatch(name):
                    try:
                        doc = json.loads(dst.read_text(encoding="utf-8"))
                    except (ValueError, UnicodeDecodeError) as exc:
                        raise TransferError(f"Un report nell'archivio è rovinato («{name}»): importazione annullata.") from exc
                    if not isinstance(doc, dict):
                        raise TransferError(f"Un report nell'archivio è rovinato («{name}»): importazione annullata.")
                    report_docs.append((_REPORT.fullmatch(name)[1], doc))
                elif m := _REPORT_FILE.fullmatch(name):
                    data = dst.read_bytes()
                    if not data.startswith(_JPEG) or len(data) > MAX_REPORT_PICTURE:
                        raise TransferError(f"Un'immagine di un report nell'archivio non è valida («{name}»): importazione annullata.")
                    report_pictures.setdefault(m[1], {})[m[2]] = data
                elif _LOGO.fullmatch(name):
                    if dst.read_bytes()[:8] != _PNG:
                        raise TransferError(f"Un logo nell'archivio non è un'immagine PNG («{name}»): importazione annullata.")
                    logos.append((dst.name, dst))
        old_id, done = _prepare_database(folder / "project.db", store, new_id)
        old_id = old_id or manifest.get("project_id")
        for path in (folder / "cache" / "analysis").glob("*.json.gz"):
            video_id = path.name.removesuffix(".json.gz")
            if video_id not in done or not _check_analysis(path):
                raise TransferError("Una pre-analisi nell'archivio è rovinata: importazione annullata.")
        # Everything checked: the match goes in, then the reports and the logos it needs.
        os.replace(folder, store.root / new_id)
        moved = True
        for n, doc in report_docs:
            for match in [*(doc.get("matches") or []), *(doc.get("moments") or []), *(doc.get("clip_links") or [])]:
                if isinstance(match, dict) and match.get("project_id") == old_id:
                    match["project_id"] = new_id
            doc.pop("id", None)
            saved.append(reports.save(None, doc, files=report_pictures.get(n, {}))["id"])
        logos_dir.mkdir(parents=True, exist_ok=True)
        for name, path in logos:
            if not (logos_dir / name).exists():
                shutil.copyfile(path, logos_dir / name)
        project = store.get_project(new_id)
        moved = False   # done: nothing to undo
        return {"project": project, "reports": len(report_docs),
                "missing_videos": sum(1 for v in project["videos"] + project["clips"] if v["missing"])}
    except (zipfile.BadZipFile, zipfile.LargeZipFile, NotImplementedError, RuntimeError) as exc:
        # RuntimeError: an encrypted entry, or a schema refused by the migrations.
        raise TransferError(NOT_OURS) from exc
    except OSError as exc:
        raise TransferError(f"La gara non si è potuta importare: {_why(exc)}") from exc
    finally:
        if moved:   # failed after the match went in (reports, logos): take it out again, with its reports
            shutil.rmtree(store.root / new_id, ignore_errors=True)
            for report_id in saved:
                try:
                    reports.delete(report_id)
                except (KeyError, OSError):
                    pass
        shutil.rmtree(work, ignore_errors=True)
