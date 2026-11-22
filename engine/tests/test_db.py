import sqlite3

from trama_match import db


def test_upgrades_a_v1_project(tmp_path):
    path = tmp_path / "project.db"
    conn = sqlite3.connect(path)
    conn.executescript(db.MIGRATIONS[0])
    conn.execute("INSERT INTO meta(key, value) VALUES('schema_version', '1')")
    conn.execute("INSERT INTO project(id, name, home_name, away_name, created_at, updated_at) "
                 "VALUES('p1', 'A – B', 'A', 'B', 'x', 'x')")
    conn.commit()
    conn.close()

    with db.opened(path) as upgraded:
        assert db.current_version(upgraded) == db.SCHEMA_VERSION
        row = upgraded.execute("SELECT name, analysis_team FROM project").fetchone()
        assert row["name"] == "A – B" and row["analysis_team"] == ""
        upgraded.execute("SELECT * FROM event").fetchall()


def test_refuses_newer_schema(tmp_path):
    path = tmp_path / "project.db"
    with db.opened(path) as conn:
        conn.execute("UPDATE meta SET value='999' WHERE key='schema_version'")
        conn.commit()
    db.forget_migrated()  # the schema is checked once per database and process
    try:
        db.connect(path)
    except RuntimeError as exc:
        assert "più recente" in str(exc)
    else:
        raise AssertionError("expected RuntimeError")
