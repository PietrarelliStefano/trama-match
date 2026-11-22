#!/usr/bin/env python3
"""Moves the program's folder from ~/Desktop/MatchMind to ~/Desktop/TramaMatch (docs/RINOMINA.md §4).

Projects do not copy videos: every project.db keeps the full path of each file (videos, light copies, export
folders). Renaming the folder therefore means rewriting those paths, and only those under the old folder: a video on
an external disk stays as it is.

    python3 scripts/sposta-cartella.py --prova     what would change; writes nothing
    python3 scripts/sposta-cartella.py             backup, rename, paths rewritten, checked (rolled back on failure)
    python3 scripts/sposta-cartella.py --annulla   back to the old name, databases from the backup

Standard library only, Python 3.9+ (the Mac's own python3 is enough). Messages in Italian: the analyst reads them.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import socket
import sqlite3
import sys
import zipfile
from pathlib import Path
from typing import Dict, List, Optional, Set, Tuple

OLD_NAME = "MatchMind"
NEW_NAME = "TramaMatch"
BACKUP_PREFIX = "Dati-copia-"
MANIFEST = "sposta-cartella.json"


class Stop(Exception):
    """A reason to stop before touching anything (or after rolling back)."""


# ---------------------------------------------------------------- what is there


def project_dbs(root: Path) -> List[Path]:
    return sorted((root / "Dati" / "progetti").glob("*/project.db"))


def small_files(root: Path) -> List[Path]:
    """What the backup keeps besides the databases: the settings in Dati and the reports (never videos or caches)."""
    data = root / "Dati"
    out = sorted(p for p in data.glob("*.json") if p.is_file())
    out += sorted(p for p in (data / "report").rglob("*") if p.is_file()) if (data / "report").is_dir() else []
    out += sorted(p for p in (data / "models").glob("*.json") if p.is_file()) if (data / "models").is_dir() else []
    return out


def prefixes(root: Path) -> List[str]:
    """The old folder as the databases may have it: as typed and with links resolved (/Users/… vs /private/…)."""
    forms = {str(root.absolute()), str(root.resolve())}
    return sorted(forms, key=len, reverse=True)


def text_columns(conn: sqlite3.Connection) -> List[Tuple[str, str]]:
    out = []
    for (table,) in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"):
        for row in conn.execute(f'PRAGMA table_info("{table}")'):
            if "TEXT" in (row[2] or "").upper():
                out.append((table, row[1]))
    return out


def video_paths(db: Path) -> List[str]:
    conn = sqlite3.connect(db)
    try:
        rows = conn.execute("SELECT path, proxy_path FROM video").fetchall()
    except sqlite3.Error:
        rows = []
    finally:
        conn.close()
    return [p for row in rows for p in row if p]


def count_paths(db: Path, olds: List[str]) -> int:
    """Values that contain the old folder (a path, or a path inside a JSON list such as `outputs`)."""
    conn = sqlite3.connect(db)
    try:
        n = 0
        for table, col in text_columns(conn):
            for old in olds:
                n += conn.execute(
                    f'SELECT COUNT(*) FROM "{table}" WHERE "{col}" = ? OR instr("{col}", ?) > 0', (old, old + "/")
                ).fetchone()[0]
        return n
    finally:
        conn.close()


# ---------------------------------------------------------------- the steps


def engine_running(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.3)
        return s.connect_ex(("127.0.0.1", port)) == 0


def checkpoint(db: Path) -> None:
    """Folds the write-ahead log into the database file, so the file alone is the whole database."""
    conn = sqlite3.connect(db)
    try:
        conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    finally:
        conn.close()


def backup(root: Path, target: Path, today: dt.date) -> Path:
    zpath = root.parent / f"{BACKUP_PREFIX}{today.isoformat()}.zip"
    n = 1
    while zpath.exists():
        n += 1
        zpath = root.parent / f"{BACKUP_PREFIX}{today.isoformat()}-{n}.zip"
    with zipfile.ZipFile(zpath, "w", zipfile.ZIP_DEFLATED) as z:
        for db in project_dbs(root):
            checkpoint(db)
            z.write(db, db.relative_to(root).as_posix())
        for f in small_files(root):
            z.write(f, f.relative_to(root).as_posix())
        z.writestr(MANIFEST, json.dumps({"da": str(root), "a": str(target), "creata": today.isoformat()}))
    return zpath


def rewrite(db: Path, olds: List[str], new: str) -> int:
    """Every value that is, or contains, a path under the old folder points under the new one. One transaction."""
    conn = sqlite3.connect(db)
    try:
        n = 0
        conn.execute("BEGIN")
        for table, col in text_columns(conn):
            for old in olds:
                cur = conn.execute(f'UPDATE "{table}" SET "{col}" = ? WHERE "{col}" = ?', (new, old))
                n += cur.rowcount
                cur = conn.execute(
                    f'UPDATE "{table}" SET "{col}" = replace("{col}", ?, ?) WHERE instr("{col}", ?) > 0',
                    (old + "/", new + "/", old + "/"),
                )
                n += cur.rowcount
        conn.execute("COMMIT")
        return n
    except BaseException:
        conn.rollback()
        raise
    finally:
        conn.close()


def rewrite_json(path: Path, olds: List[str], new: str) -> bool:
    """Paths inside a JSON settings file. Anything else (the PDFs and pictures of the reports) is left alone."""
    if path.suffix.lower() != ".json":
        return False
    try:
        text = path.read_text(encoding="utf-8")
    except (UnicodeDecodeError, OSError):
        return False
    out = text
    for old in olds:
        out = out.replace(json.dumps(old)[1:-1] + "/", json.dumps(new)[1:-1] + "/")
        out = out.replace(json.dumps(old), json.dumps(new))
    if out == text:
        return False
    path.write_text(out, encoding="utf-8")
    return True


def restore(zpath: Path, root: Path) -> None:
    """Databases and settings back from the backup, into `root`."""
    with zipfile.ZipFile(zpath) as z:
        for name in z.namelist():
            if name == MANIFEST:
                continue
            dest = root / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(z.read(name))
            if dest.name == "project.db":
                for side in ("-wal", "-shm"):
                    Path(str(dest) + side).unlink(missing_ok=True)


def under(path: str, olds: List[str]) -> Optional[str]:
    for old in olds:
        if path == old or path.startswith(old + "/"):
            return old
    return None


# ---------------------------------------------------------------- commands


def plan(root: Path) -> Dict[str, object]:
    olds = prefixes(root)
    dbs = project_dbs(root)
    videos = [(db, p) for db in dbs for p in video_paths(db)]
    return {
        "gare": len(dbs),
        "percorsi": sum(count_paths(db, olds) for db in dbs),
        "dentro": sum(1 for _, p in videos if under(p, olds)),
        "fuori": sum(1 for _, p in videos if not under(p, olds)),
        "mancanti": sorted({p for _, p in videos if not Path(p).exists()}),
    }


def move(root: Path, target: Path, today: dt.date, port: Optional[int] = None, say=print) -> Path:
    if not root.exists() and target.exists():
        raise Stop(f"La cartella è già {target}: niente da fare.")
    if not (root / "Dati").is_dir():
        raise Stop(f"Non trovo la cartella Dati in {root}.")
    if target.exists():
        raise Stop(f"Esiste già {target}: spostala o rinominala prima.")
    if port is not None and engine_running(port):
        raise Stop("Trama Match è aperto: chiudilo (⌘Q, o Ctrl+C nel Terminale) e riprova.")
    if root.stat().st_dev != root.parent.stat().st_dev:
        raise Stop("La cartella non è sullo stesso disco della sua cartella madre: spostala a mano.")

    olds = prefixes(root)
    new = str(target.absolute())
    # Which videos open today: the same ones must open afterwards (a missing one stays a problem from before).
    before: Dict[Path, Set[str]] = {db: {p for p in video_paths(db) if Path(p).exists()} for db in project_dbs(root)}

    zpath = backup(root, target, today)
    say(f"Copia di sicurezza: {zpath}")
    os.rename(root, target)
    try:
        n = 0
        for db in project_dbs(target):
            n += rewrite(db, olds, new)
        for f in small_files(target):
            rewrite_json(f, olds, new)
        lost = []
        for db_old, paths in before.items():
            db = target / db_old.relative_to(root)
            for p in paths:
                old = under(p, olds)
                moved = new + p[len(old):] if old else p
                if moved not in set(video_paths(db)) or not Path(moved).exists():
                    lost.append(moved)
        if lost:
            raise Stop("Dopo lo spostamento non si aprono: " + ", ".join(lost[:5]))
        # The engine's environment holds the old folder's path: it is made again at the next start.
        (target / "Programma" / "engine" / ".venv" / ".installed").unlink(missing_ok=True)
    except BaseException as e:
        os.rename(target, root)
        restore(zpath, root)
        if isinstance(e, Stop):
            raise Stop(f"{e}. Ho rimesso tutto com'era.") from e
        if isinstance(e, Exception):
            raise Stop(f"Errore imprevisto ({type(e).__name__}: {e}). Ho rimesso tutto com'era.") from e
        raise
    say(f"Fatto: {target} ({n} percorsi aggiornati).")
    return zpath


def undo(root: Path, target: Path, zpath: Optional[Path] = None) -> Path:
    zips = sorted(root.parent.glob(f"{BACKUP_PREFIX}*.zip"), key=lambda p: p.stat().st_mtime)
    zpath = zpath or (zips[-1] if zips else None)
    if not zpath:
        raise Stop(f"Non trovo una copia di sicurezza ({BACKUP_PREFIX}….zip) in {root.parent}.")
    with zipfile.ZipFile(zpath) as z:
        info = json.loads(z.read(MANIFEST))
    old, new = Path(info["da"]), Path(info["a"])
    if new.exists() and not old.exists():
        os.rename(new, old)
    elif not old.exists():
        raise Stop(f"Non trovo né {old} né {new}.")
    restore(zpath, old)
    return old


def locate(here: Path) -> Tuple[Path, Path]:
    """The folder that holds Programma, Dati and Video, and its new name beside it."""
    program = here.resolve().parents[1]
    root = program.parent
    name = root.name
    if name == NEW_NAME:
        return root.with_name(OLD_NAME), root
    return root, root.with_name(NEW_NAME)


def main(argv: Optional[List[str]] = None) -> int:
    ap = argparse.ArgumentParser(description="Sposta la cartella di MatchMind in TramaMatch (docs/RINOMINA.md).")
    ap.add_argument("--prova", action="store_true", help="dice cosa cambierebbe, senza scrivere nulla")
    ap.add_argument("--annulla", action="store_true", help="rimette la cartella col nome di prima")
    ap.add_argument("--cartella", type=Path, help="la cartella da spostare (di base quella che contiene Programma)")
    a = ap.parse_args(argv)
    root, target = (a.cartella, a.cartella.with_name(NEW_NAME)) if a.cartella else locate(Path(__file__))
    port = int(os.environ.get("TRAMA_MATCH_PORT") or os.environ.get("MATCHMIND_PORT") or 8765)
    try:
        if a.annulla:
            back = undo(root, target)
            print(f"Rimessa com'era: {back}. Rifai l'app con scripts/make-mac-app.sh dalla cartella Programma.")
            return 0
        if a.prova:
            if not (root / "Dati").is_dir():
                raise Stop(f"Non trovo la cartella Dati in {root}.")
            p = plan(root)
            print(f"Da {root}\na  {target}")
            print(f"Gare: {p['gare']} · valori con il percorso da aggiornare: {p['percorsi']}")
            print(f"Video dentro la cartella: {p['dentro']} · fuori (restano come sono): {p['fuori']}")
            missing = p["mancanti"]
            print(f"Video già mancanti oggi: {len(missing)}" + "".join(f"\n  {m}" for m in missing[:20]))  # type: ignore[index]
            if engine_running(port):
                print("Attenzione: Trama Match è aperto; va chiuso prima dello spostamento.")
            print("Non ho scritto nulla.")
            return 0
        move(root, target, dt.date.today(), port)
        for var in ("MATCHMIND_HOME", "TRAMA_MATCH_HOME"):
            if str(root) in os.environ.get(var, ""):
                print(f"Attenzione: la variabile {var} indica ancora {root}: aggiornala (per esempio in ~/.zshrc).")
        print("Ora: cd " + str(target / "Programma") + " && ./scripts/make-mac-app.sh")
        return 0
    except Stop as e:
        print(str(e), file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
