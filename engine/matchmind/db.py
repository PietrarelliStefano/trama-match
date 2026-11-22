"""SQLite access for a single project database, with ordered migrations.

Each project is a self-contained folder with its own `project.db`, so a
match can be copied or archived by moving one directory.
"""

from __future__ import annotations

import os
import sqlite3
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

# Append-only: each entry upgrades the schema by one version.
MIGRATIONS: list[str] = [
    """
    CREATE TABLE meta (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );
    CREATE TABLE project (
        id           TEXT PRIMARY KEY,
        name         TEXT NOT NULL,
        competition  TEXT NOT NULL DEFAULT '',
        match_date   TEXT NOT NULL DEFAULT '',
        venue        TEXT NOT NULL DEFAULT '',
        home_name    TEXT NOT NULL,
        away_name    TEXT NOT NULL,
        home_color   TEXT NOT NULL DEFAULT '#3b82f6',
        away_color   TEXT NOT NULL DEFAULT '#f97316',
        created_at   TEXT NOT NULL,
        updated_at   TEXT NOT NULL
    );
    CREATE TABLE video (
        id             TEXT PRIMARY KEY,
        path           TEXT NOT NULL,
        part           TEXT NOT NULL DEFAULT '1T',
        position       INTEGER NOT NULL DEFAULT 0,
        duration       REAL NOT NULL DEFAULT 0,
        fps            REAL NOT NULL DEFAULT 0,
        width          INTEGER NOT NULL DEFAULT 0,
        height         INTEGER NOT NULL DEFAULT 0,
        video_codec    TEXT NOT NULL DEFAULT '',
        audio_codec    TEXT NOT NULL DEFAULT '',
        container      TEXT NOT NULL DEFAULT '',
        size_bytes     INTEGER NOT NULL DEFAULT 0,
        playable       INTEGER NOT NULL DEFAULT 0,
        proxy_path     TEXT NOT NULL DEFAULT '',
        proxy_status   TEXT NOT NULL DEFAULT 'none',
        proxy_progress REAL NOT NULL DEFAULT 0,
        proxy_error    TEXT NOT NULL DEFAULT '',
        kickoff_offset REAL,
        created_at     TEXT NOT NULL
    );
    """,
    # v2: tagging (phase 1)
    """
    ALTER TABLE project ADD COLUMN analysis_team TEXT NOT NULL DEFAULT '';
    CREATE TABLE player (
        id        TEXT PRIMARY KEY,
        team      TEXT NOT NULL CHECK (team IN ('home', 'away')),
        number    INTEGER,
        name      TEXT NOT NULL,
        role      TEXT NOT NULL DEFAULT '',
        starter   INTEGER NOT NULL DEFAULT 0,
        position  INTEGER NOT NULL DEFAULT 0
    );
    -- Events are stored in neutral form: `owner` is the team performing the
    -- action (in possession, regaining, executing); names are derived from
    -- the analysed team's perspective in the interface.
    CREATE TABLE event (
        id            TEXT PRIMARY KEY,
        video_id      TEXT NOT NULL REFERENCES video(id) ON DELETE CASCADE,
        kind          TEXT NOT NULL CHECK (kind IN ('moment', 'event', 'marker')),
        moment        TEXT NOT NULL DEFAULT '',
        owner         TEXT NOT NULL DEFAULT '' CHECK (owner IN ('', 'home', 'away')),
        attack_phase  TEXT NOT NULL DEFAULT '',
        defense_phase TEXT NOT NULL DEFAULT '',
        code          TEXT NOT NULL DEFAULT '',
        t_at          REAL,
        t_start       REAL NOT NULL,
        t_end         REAL NOT NULL,
        labels        TEXT NOT NULL DEFAULT '{}',
        players       TEXT NOT NULL DEFAULT '[]',
        note          TEXT NOT NULL DEFAULT '',
        origin        TEXT NOT NULL DEFAULT 'manual',
        status        TEXT NOT NULL DEFAULT 'confirmed',
        created_at    TEXT NOT NULL,
        updated_at    TEXT NOT NULL
    );
    CREATE INDEX event_video ON event(video_id, t_start);
    """,
    # v3: editor and export (phase 2)
    """
    -- A sequence is edited as one JSON document (clips, freezes, graphics).
    CREATE TABLE sequence (
        id          TEXT PRIMARY KEY,
        name        TEXT NOT NULL,
        doc         TEXT NOT NULL DEFAULT '{"version": 1, "items": []}',
        position    INTEGER NOT NULL DEFAULT 0,
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
    );
    CREATE TABLE export_job (
        id           TEXT PRIMARY KEY,
        name         TEXT NOT NULL,
        mode         TEXT NOT NULL,
        status       TEXT NOT NULL DEFAULT 'pending',
        progress     REAL NOT NULL DEFAULT 0,
        folder       TEXT NOT NULL,
        outputs      TEXT NOT NULL DEFAULT '[]',
        error        TEXT NOT NULL DEFAULT '',
        plan         TEXT NOT NULL,
        created_at   TEXT NOT NULL,
        finished_at  TEXT
    );
    """,
    # v4: AI pre-analysis (phase 3)
    """
    CREATE TABLE analysis (
        video_id     TEXT PRIMARY KEY REFERENCES video(id) ON DELETE CASCADE,
        status       TEXT NOT NULL DEFAULT 'pending',
        progress     REAL NOT NULL DEFAULT 0,
        error        TEXT NOT NULL DEFAULT '',
        stats        TEXT NOT NULL DEFAULT '{}',
        team_map     TEXT NOT NULL DEFAULT '{}',
        created_at   TEXT NOT NULL,
        finished_at  TEXT
    );
    """,
    # v5: AI tag proposals (phase 4): how reliable, and why
    """
    ALTER TABLE event ADD COLUMN ai_score REAL;
    ALTER TABLE event ADD COLUMN ai_reason TEXT NOT NULL DEFAULT '';
    """,
    # v6: a video holding the whole match: where the second half kicks off (teams change ends)
    """
    ALTER TABLE video ADD COLUMN second_half REAL;
    """,
    # v7: what the AI proposed in the first place, to measure its quality after the analyst's edits
    """
    ALTER TABLE event ADD COLUMN ai_original TEXT;
    """,
    # v8: ESPN: the match it was matched with, team logos, minutes played and substitutions
    """
    ALTER TABLE project ADD COLUMN espn_league TEXT NOT NULL DEFAULT '';
    ALTER TABLE project ADD COLUMN espn_event TEXT NOT NULL DEFAULT '';
    ALTER TABLE project ADD COLUMN home_logo TEXT NOT NULL DEFAULT '';
    ALTER TABLE project ADD COLUMN away_logo TEXT NOT NULL DEFAULT '';
    ALTER TABLE player ADD COLUMN minutes INTEGER;
    ALTER TABLE player ADD COLUMN sub_in INTEGER;
    ALTER TABLE player ADD COLUMN sub_out INTEGER;
    """,
    # v9: the ESPN position (CD-L, CM, AM, CF-R…), to draw the lineup on the pitch
    """
    ALTER TABLE player ADD COLUMN pos TEXT NOT NULL DEFAULT '';
    """,
    # v10: the formation of each side as ESPN gives it ("4-2-3-1"), for the lineup graphic
    """
    ALTER TABLE project ADD COLUMN home_formation TEXT NOT NULL DEFAULT '';
    ALTER TABLE project ADD COLUMN away_formation TEXT NOT NULL DEFAULT '';
    """,
    # v11: FotMob: the match ("none" = looked for, not there), each source's formation, each starter's place on the pitch
    """
    ALTER TABLE project ADD COLUMN fotmob_event TEXT NOT NULL DEFAULT '';
    ALTER TABLE project ADD COLUMN formation_sources TEXT NOT NULL DEFAULT '';
    ALTER TABLE player ADD COLUMN slot_x REAL;
    ALTER TABLE player ADD COLUMN slot_y REAL;
    """,
    # v12: the rules of the AI's proposals for this match: a profile of Dati/fasi.json ("" = the installation's
    # default) and the values changed for this match only (JSON object, "" = none)
    """
    ALTER TABLE project ADD COLUMN rules_profile TEXT NOT NULL DEFAULT '';
    ALTER TABLE project ADD COLUMN rules_overrides TEXT NOT NULL DEFAULT '';
    """,
    # v13: imports of outside data (provider files or a sample match) as background jobs (external/imports.py)
    """
    CREATE TABLE import_job (
        id           TEXT PRIMARY KEY,
        kind         TEXT NOT NULL,
        label        TEXT NOT NULL DEFAULT '',
        request      TEXT NOT NULL DEFAULT '{}',
        status       TEXT NOT NULL DEFAULT 'pending',
        step         TEXT NOT NULL DEFAULT '',
        progress     REAL NOT NULL DEFAULT 0,
        error        TEXT NOT NULL DEFAULT '',
        summary      TEXT,
        created_at   TEXT NOT NULL,
        finished_at  TEXT
    );
    """,
    # v14: principles of the Trama suite's game model and the outcome on a single clip (mind/docs/MATCH_TRAIN_COLLEGAMENTO.md
    # R2): they win over the tag → principle mapping when the summary is made. Ids only, never names.
    """
    ALTER TABLE event ADD COLUMN principles TEXT NOT NULL DEFAULT '[]';
    ALTER TABLE event ADD COLUMN outcome TEXT NOT NULL DEFAULT '' CHECK (outcome IN ('', 'positive', 'negative', 'neutral'));
    """,
]

SCHEMA_VERSION = len(MIGRATIONS)

# Databases already brought up to date by this process (path, inode): opening a connection then costs
# nothing more than the connection itself.
_migrated: set[tuple[str, int]] = set()
_migrated_lock = threading.Lock()


def _identity(path: Path) -> tuple[str, int] | None:
    try:
        return str(Path(path).resolve()), os.stat(path).st_ino
    except OSError:
        return None


def forget_migrated() -> None:
    """Checks every schema again at the next connection (tests, or a database replaced by hand)."""
    with _migrated_lock:
        _migrated.clear()


def connect(path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(path, timeout=10, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    identity = _identity(path)
    if identity is not None and identity in _migrated:
        return conn
    try:
        conn.execute("PRAGMA journal_mode=WAL")
        migrate(conn)
    except BaseException:
        conn.close()
        raise
    identity = identity or _identity(path)
    if identity is not None:
        with _migrated_lock:
            _migrated.add(identity)
    return conn


def current_version(conn: sqlite3.Connection) -> int:
    has_meta = conn.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='meta'"
    ).fetchone()
    if not has_meta:
        return 0
    row = conn.execute("SELECT value FROM meta WHERE key='schema_version'").fetchone()
    return int(row["value"]) if row else 0


def migrate(conn: sqlite3.Connection) -> None:
    target = len(MIGRATIONS)
    version = current_version(conn)
    if version > target:
        raise RuntimeError(
            f"Il progetto usa lo schema v{version}, più recente di questa versione di Trama Match (v{target})."
        )
    for index in range(version, target):
        # One transaction for the migration and its version number: `executescript` commits by itself
        # statement by statement, so a migration stopped halfway left a column added with the old version.
        script = (
            "BEGIN;\n" + MIGRATIONS[index] + "\n;\n"
            "INSERT INTO meta(key, value) VALUES('schema_version', '" + str(index + 1) + "') "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value;\n"
            "COMMIT;"
        )
        try:
            conn.executescript(script)
        except BaseException:
            if conn.in_transaction:
                conn.rollback()
            raise


@contextmanager
def opened(path: Path) -> Iterator[sqlite3.Connection]:
    conn = connect(path)
    try:
        yield conn
    finally:
        conn.close()
