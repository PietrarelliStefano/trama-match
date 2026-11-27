"""Fixes from docs/CONSOLIDAMENTO.md: blocked ffmpeg, closing during a job, wide pixels, atomic migrations,
dissolve drift, failed exports, apostrophes in paths, Host check, small API errors."""

from __future__ import annotations

import json
import os
import sqlite3
import stat
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

from conftest import wait_for
from trama_match import claude, db, jobs, media, render
from trama_match.store import ProjectStore
from trama_match.vision import frames

SMALL = render.Output(width=320, height=180, fps=25, quality="media")

# Writes far more than a pipe holds (64 KB) to stderr before doing anything else.
NOISY = """
import sys
for i in range(20000):
    sys.stderr.write(f"[h264 @ 0x1] error while decoding MB {i}\\n")
sys.stderr.write("ultima riga\\n")
sys.stderr.flush()
"""


def fake_ffmpeg(folder: Path, body: str) -> Path:
    """An `ffmpeg` on PATH that runs `body` (Python) whatever its arguments."""
    folder.mkdir(parents=True, exist_ok=True)
    script = folder / "ffmpeg"
    script.write_text(f"#!{sys.executable}\n{body}\n", encoding="utf-8")
    script.chmod(0o755)
    return folder


def with_path(monkeypatch, folder: Path) -> None:
    monkeypatch.setenv("PATH", f"{folder}{os.pathsep}{os.environ['PATH']}")


# -- A1: stderr drained ----------------------------------------------------------


def test_noisy_command_does_not_block_and_keeps_the_last_line():
    started = time.monotonic()
    code, tail = media.run_streaming([sys.executable, "-c", NOISY + "print('out_time_us=1')\nsys.exit(3)"])
    assert time.monotonic() - started < 20
    assert code == 3 and tail[-1] == "ultima riga"


def test_proxy_of_a_noisy_video_fails_cleanly(tmp_path: Path, monkeypatch, media_dir: Path):
    info = media.probe(media_dir / "vecchio.avi")
    monkeypatch.setattr(media, "proxy_command",
                        lambda src, dst, info: [sys.executable, "-c", f"open({str(dst)!r}, 'w').write('x')\n" + NOISY + "sys.exit(1)"])
    dst = tmp_path / "proxy" / "v.mp4"
    with pytest.raises(media.MediaError, match="ultima riga"):
        media.make_proxy(media_dir / "vecchio.avi", dst, info)
    assert list(dst.parent.iterdir()) == []   # no .part left


def test_render_run_and_read_frames_survive_a_noisy_ffmpeg(tmp_path: Path, monkeypatch):
    frame = 4 * 2 * 3
    body = NOISY + f"sys.stdout.buffer.write(b'\\x07' * {frame * 3})\nsys.stdout.flush()\nsys.exit(1)"
    with_path(monkeypatch, fake_ffmpeg(tmp_path / "bin", body))
    with pytest.raises(media.MediaError, match="ultima riga"):
        render._run(["ffmpeg", "-i", "x"], 1, None)
    got = list(frames.read_frames(tmp_path / "x.mp4", 5, 4, 2))
    assert len(got) == 3


# -- A2: closing stops the job in progress ------------------------------------------


def test_cancel_token_stops_a_running_command():
    token = media.CancelToken()
    result: dict = {}

    def run() -> None:
        with media.cancel_scope(token):
            try:
                media.run_streaming([sys.executable, "-c", "import time\nwhile True:\n    print('x', flush=True)\n    time.sleep(0.05)"])
            except media.Cancelled as exc:
                result["error"] = exc

    thread = threading.Thread(target=run)
    thread.start()
    time.sleep(0.5)
    token.cancel()
    thread.join(timeout=10)
    assert not thread.is_alive() and isinstance(result.get("error"), media.Cancelled)


def test_shutdown_terminates_the_proxy_in_progress_and_leaves_it_to_resume(tmp_path: Path, monkeypatch, media_dir: Path):
    store = ProjectStore(tmp_path / "progetti")
    project = store.create_project({"home_name": "A", "away_name": "B"})
    # H.264 in MKV: rewrapped, so the only ffmpeg run is the proxy's own.
    video = store.add_video(project["id"], media_dir / "remux.mkv", "1T", media.probe(media_dir / "remux.mkv"))
    # An ffmpeg that would take a minute, reporting progress as it goes.
    slow = "import time, sys\nfor i in range(600):\n    print(f'out_time_us={i * 1000}', flush=True)\n    time.sleep(0.1)"
    with_path(monkeypatch, fake_ffmpeg(tmp_path / "bin", slow))
    runner = jobs.JobRunner(store, tmp_path)
    runner.enqueue_proxy(project["id"], video["id"])
    wait_for(lambda: store.get_video(project["id"], video["id"])["proxy_status"] == "running", 20)
    started = time.monotonic()
    runner.shutdown()
    assert time.monotonic() - started < 5
    state = store.get_video(project["id"], video["id"])
    assert state["proxy_status"] == "running" and state["proxy_error"] == ""   # resumed at the next launch
    assert (project["id"], video["id"]) in store.pending_proxies()


def test_analysis_started_twice_is_queued_once(tmp_path: Path, monkeypatch, media_dir: Path):
    store = ProjectStore(tmp_path / "progetti")
    project = store.create_project({"home_name": "A", "away_name": "B"})
    video = store.add_video(project["id"], media_dir / "partita.mp4", "1T", media.probe(media_dir / "partita.mp4"))
    runner = jobs.JobRunner(store, tmp_path)
    submitted = []
    monkeypatch.setattr(runner, "_submit", lambda fn, *args: submitted.append(args))
    assert runner.enqueue_analysis(project["id"], video["id"]) is True
    assert runner.enqueue_analysis(project["id"], video["id"]) is False
    assert len(submitted) == 1


# -- A3: wide pixels ----------------------------------------------------------------


@pytest.fixture(scope="module")
def anamorphic(tmp_path_factory) -> Path:
    """SD TV: 720×576 with pixels 64:45, shown 1024×576 (16:9)."""
    path = tmp_path_factory.mktemp("sar") / "sd.mp4"
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
                    "testsrc2=size=720x576:rate=25:duration=1", "-vf", "setsar=64/45",
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", str(path)], check=True)
    return path


def test_probe_gives_the_display_size(anamorphic: Path):
    info = media.probe(anamorphic)
    assert (info.width, info.height) == (1024, 576)
    assert media.display_size({"width": 1920, "height": 1080, "sample_aspect_ratio": "1:1",
                               "side_data_list": [{"rotation": -90}]}) == (1080, 1920)
    assert media.display_size({"width": 1440, "height": 1080, "sample_aspect_ratio": "4:3"}) == (1920, 1080)
    assert media.display_size({"width": 640, "height": 480, "sample_aspect_ratio": "0:1"}) == (640, 480)


def test_wide_pixels_fill_the_16_9_export(tmp_path: Path, anamorphic: Path):
    item = render.Item(kind="clip", source=anamorphic, has_audio=False, src_in=0, src_out=0.5)
    assert render._video_fit(item, SMALL) == pytest.approx((0, 0, 320, 180))
    [out] = render.run_export("SD", "clips", [item], SMALL, tmp_path / "out", tmp_path / "work")
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(out), "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "gray", "-"],
                         capture_output=True, check=True).stdout
    # No black bars on the sides (testsrc2 has no black columns at its edges).
    column = lambda x: max(raw[y * 320 + x] for y in range(180))  # noqa: E731
    assert column(2) > 40 and column(317) > 40


# -- A5: atomic migrations ----------------------------------------------------------


def test_a_failed_migration_leaves_the_database_as_it_was(tmp_path: Path, monkeypatch):
    path = tmp_path / "project.db"
    with db.opened(path):
        pass
    db.forget_migrated()
    good = len(db.MIGRATIONS)
    broken = "ALTER TABLE project ADD COLUMN extra TEXT NOT NULL DEFAULT '';\nSELECT * FROM non_esiste;"
    monkeypatch.setattr(db, "MIGRATIONS", [*db.MIGRATIONS, broken])
    with pytest.raises(sqlite3.OperationalError):
        db.connect(path)
    conn = sqlite3.connect(path)
    assert conn.execute("SELECT value FROM meta WHERE key='schema_version'").fetchone()[0] == str(good)
    assert "extra" not in [r[1] for r in conn.execute("PRAGMA table_info(project)")]
    conn.close()
    # Fixed, it applies at the next opening.
    monkeypatch.setattr(db, "MIGRATIONS", [*db.MIGRATIONS[:-1], "ALTER TABLE project ADD COLUMN extra TEXT NOT NULL DEFAULT '';"])
    with db.opened(path) as conn:
        assert db.current_version(conn) == good + 1
    db.forget_migrated()


# -- A7: no drift with dissolves ------------------------------------------------------


def _stream_durations(path: Path) -> dict[str, float]:
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type,duration", "-of", "json", str(path)],
                         capture_output=True, text=True, check=True).stdout
    return {s["codec_type"]: float(s["duration"]) for s in json.loads(out)["streams"]}


def test_many_dissolves_keep_sound_and_picture_together(tmp_path: Path, media_dir: Path):
    source = media_dir / "partita.mp4"
    items = [render.Item(kind="clip", source=source, has_audio=True, src_in=0.1 * k, src_out=0.1 * k + 0.37,
                         transition="dissolve" if k else "cut", transition_duration=0.13) for k in range(8)]
    [out] = render.run_export("Dissolvenze", "sequence", items, SMALL, tmp_path / "out", tmp_path / "work")
    durations = _stream_durations(out)
    expected = render.sequence_length(items, SMALL.fps)
    assert durations["video"] == pytest.approx(expected, abs=0.045)
    assert durations["audio"] == pytest.approx(durations["video"], abs=0.05)


def test_overlap_is_clamped_like_the_editor_layout(media_dir: Path):
    source = media_dir / "partita.mp4"
    items = [
        render.Item(kind="clip", source=source, has_audio=True, src_in=0, src_out=1),
        render.Item(kind="freeze", source=source, has_audio=True, at=1, duration=0.5, transition="dissolve", transition_duration=0.4),
        render.Item(kind="clip", source=source, has_audio=True, src_in=1, src_out=2, transition="dissolve", transition_duration=0.4),
    ]
    # The freeze is 13 frames (12.5 rounded up) and already spends 10 in its own dissolve: 0.08 s are left.
    assert render.overlap_frames(items, 25) == [0, 10, 2]
    assert render.sequence_length(items, 25) == pytest.approx((25 + 13 + 25 - 10 - 2) / 25)


# -- A8 and B: exports ---------------------------------------------------------------


def test_cut_only_sequence_in_a_folder_with_an_apostrophe(tmp_path: Path, media_dir: Path):
    source = media_dir / "partita.mp4"
    base = tmp_path / "Analisi dell'U17"
    items = [render.Item(kind="clip", source=source, has_audio=True, src_in=0, src_out=0.5),
             render.Item(kind="clip", source=source, has_audio=True, src_in=1, src_out=1.5)]
    [out] = render.run_export("Tagli", "sequence", items, SMALL, base / "out", base / "work")
    assert out.is_file() and out.name == "Tagli.mp4"
    assert not (base / "work").exists()
    assert [p.name for p in out.parent.iterdir()] == ["Tagli.mp4"]


def test_failed_export_removes_its_work_folder(tmp_path: Path):
    broken = tmp_path / "rotto.mp4"
    broken.write_bytes(b"not a video")
    items = [render.Item(kind="clip", source=broken, has_audio=False, src_in=0, src_out=1)]
    with pytest.raises(media.MediaError):
        render.run_export("Rotto", "sequence", items, SMALL, tmp_path / "out", tmp_path / "work")
    assert not (tmp_path / "work").exists()
    assert list((tmp_path / "out").iterdir()) == []


def test_freeze_on_the_last_instant_of_the_video(tmp_path: Path, media_dir: Path):
    source = media_dir / "partita.mp4"
    items = [render.Item(kind="freeze", source=source, has_audio=True, at=2.0, duration=0.4)]
    [out] = render.run_export("Fine", "clips", items, SMALL, tmp_path / "out", tmp_path / "work")
    assert out.is_file()


def _project_with_video(client, media_dir: Path):
    project = client.post("/api/projects", json={"home_name": "Casa", "away_name": "Ospite"}).json()
    video = client.post(f"/api/projects/{project['id']}/videos", json={"path": str(media_dir / "partita.mp4")}).json()
    return project, video


def test_refused_export_leaves_no_job(client, media_dir: Path, tmp_path: Path):
    project, video = _project_with_video(client, media_dir)
    base = f"/api/projects/{project['id']}/exports"
    body = {"name": "x", "mode": "clips", "folder": str(tmp_path / "out"),
            "items": [{"kind": "clip", "video_id": video["id"], "src_in": 0, "src_out": 1,
                       "overlays": [{"start": 0, "end": 1, "file": "g.png"}]}],
            "files": {"g.png": "non è base64!"}}
    assert client.post(base, json=body).status_code == 422
    assert client.post(base, json={**body, "files": {"g.png": "AA==", "../x.png": "AA=="}}).status_code == 422
    assert client.get(base).json() == []
    assert not (Path(client.get("/api/health").json()["home"]) / "progetti" / project["id"] / "cache" / "export").exists()


# -- B: Host check ---------------------------------------------------------------------


def test_only_local_host_names_are_answered(client):
    assert client.get("/api/health").status_code == 200   # the test client's "testserver"
    assert client.get("/api/health", headers={"host": "127.0.0.1:8765"}).status_code == 200
    assert client.get("/api/health", headers={"host": "localhost:5173"}).status_code == 200
    refused = client.get("/api/projects", headers={"host": "attacker.example:8765"})
    assert refused.status_code == 400 and "non consentito" in refused.json()["detail"]


def test_requests_from_other_sites_are_refused(client):
    """CM5: a page of another site in the same browser reaches 127.0.0.1 with the right Host, but its Origin tells."""
    for origin in ("https://attacker.example", "http://evil.test:8765", "null", "http://127.0.0.1.evil.test"):
        refused = client.post("/api/projects", json={"home_name": "A", "away_name": "B"}, headers={"origin": origin})
        assert refused.status_code == 403, origin
        assert "altra pagina" in refused.json()["detail"]
        assert client.get("/api/projects", headers={"origin": origin}).status_code == 403
    assert client.get("/api/projects").json() == []   # nothing was created


def test_the_app_window_and_the_browser_keep_working(client):
    """The Mac window and ./start.sh (same origin), the Vite dev server (localhost:5173) and requests without Origin."""
    for origin in ("http://127.0.0.1:8765", "http://localhost:5173", "http://[::1]:8765", "http://testserver"):
        made = client.post("/api/projects", json={"home_name": "A", "away_name": "B"}, headers={"origin": origin})
        assert made.status_code == 201, origin
    assert client.get("/api/health").status_code == 200
    assert len(client.get("/api/projects").json()) == 4


def test_extra_allowed_hosts_count_for_the_origin_too(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient

    from trama_match.api.app import create_app
    from trama_match.config import Settings

    monkeypatch.setenv("TRAMA_MATCH_ALLOWED_HOSTS", "studio.local")
    settings = Settings(home=tmp_path / "home", host="127.0.0.1", port=0, static_dir=None)
    with TestClient(create_app(settings)) as c:
        assert c.get("/api/health", headers={"origin": "http://studio.local:8765"}).status_code == 200
        assert c.get("/api/health", headers={"origin": "http://other.local"}).status_code == 403


# -- C: small API errors -----------------------------------------------------------------


def test_invalid_colours_and_null_position_are_refused(client, media_dir: Path):
    project, video = _project_with_video(client, media_dir)
    assert client.patch(f"/api/projects/{project['id']}", json={"home_color": "rosso"}).status_code == 422
    assert client.patch(f"/api/projects/{project['id']}", json={"home_color": "#aa0011"}).status_code == 200
    url = f"/api/projects/{project['id']}/videos/{video['id']}"
    assert client.patch(url, json={"position": None}).status_code == 422
    assert client.patch(url, json={"kickoff_offset": None}).status_code == 200


def test_guess_team_map_with_bad_colours():
    assert jobs.guess_team_map([[0, 0, 255], [255, 0, 0]], "rosso", "#0000ff") == {"0": "home", "1": "away"}
    assert jobs.guess_team_map([[0, 0, 255]], "#ff0000", "#0000ff") == {"0": "home", "1": "away"}
    assert jobs.guess_team_map([[255, 0, 0], [0, 0, 255]], "#ff0000", "#0000ff") == {"0": "away", "1": "home"}


def test_unknown_sample_is_404(client):
    assert client.post("/api/external/samples/non-esiste").status_code == 404


def test_deleting_a_video_removes_its_analysis(client, media_dir: Path):
    project, video = _project_with_video(client, media_dir)
    analysis = Path(client.get("/api/health").json()["home"]) / "progetti" / project["id"] / "cache" / "analysis" / f"{video['id']}.json.gz"
    analysis.parent.mkdir(parents=True)
    analysis.write_bytes(b"x")
    assert client.delete(f"/api/projects/{project['id']}/videos/{video['id']}").status_code == 204
    assert not analysis.exists()
    assert (media_dir / "partita.mp4").is_file()


def test_claude_key_file_is_private_even_with_an_old_tmp(tmp_path: Path):
    old = tmp_path / "segreti.tmp"
    old.write_text("{}")
    old.chmod(0o644)
    claude.set_key(tmp_path, "sk-ant-abcdefghijklmnopqrstuvwxyz")
    assert stat.S_IMODE((tmp_path / "segreti.json").stat().st_mode) == 0o600
    assert claude.get_key(tmp_path) == "sk-ant-abcdefghijklmnopqrstuvwxyz"
    (tmp_path / "segreti.json").write_text("[1, 2]")
    assert claude.get_key(tmp_path) is None
    claude.set_key(tmp_path, None)
    assert claude.get_key(tmp_path) is None


def test_schema_is_checked_once_per_database(tmp_path: Path, monkeypatch):
    path = tmp_path / "project.db"
    db.forget_migrated()
    calls = []
    original = db.migrate
    monkeypatch.setattr(db, "migrate", lambda conn: (calls.append(1), original(conn)))
    for _ in range(3):
        with db.opened(path):
            pass
    assert len(calls) == 1


# -- B: the mask of the frame before only touches the colour rule ----------------------------------


def test_steadying_applies_to_the_colour_rule_alone():
    import numpy as np

    from trama_match.vision import frontmask

    frame = np.full((90, 160, 3), (40, 140, 40), np.uint8)
    frame[30:60, 70:80] = (20, 20, 200)   # someone in a red shirt
    boxes = [[70 / 160, 30 / 90, 80 / 160, 60 / 90]]
    seen = []

    def steady(colour):
        seen.append(colour.copy())
        return colour * 0.5

    mask, colour = frontmask.front_mask(frame, boxes, (0, 0, 160, 90), steady=steady, with_colour=True)
    assert len(seen) == 1 and seen[0].max() > 0.9
    assert colour.max() == pytest.approx(seen[0].max() * 0.5)
    assert mask.shape == colour.shape and (mask >= colour - 1e-6).all()
    plain = frontmask.front_mask(frame, boxes, (0, 0, 160, 90))
    assert isinstance(plain, np.ndarray) and plain.max() > 0.9


def test_pdf_over_the_page_limit_says_so_and_bad_blocks_are_422(client):
    from urllib.parse import unquote

    rid = client.post("/api/reports", json={"title": "R"}).json()["id"]
    para = "Il blocco medio si alza dopo il recupero palla e la squadra accorcia in avanti. " * 8
    long = [{"type": "title", "text": "Report"}, *({"type": "paragraph", "text": para} for _ in range(40))]
    res = client.post(f"/api/reports/{rid}/pdf", json={"blocks": long, "max_pages": 1})
    assert res.status_code == 200 and res.content.startswith(b"%PDF")
    assert "pagine" in unquote(res.headers["x-trama-warning"])
    bad = client.post(f"/api/reports/{rid}/pdf", json={"blocks": [{"type": "image", "src": "data:image/png;base64,AAAA"}]})
    assert bad.status_code == 422 and bad.json()["detail"]


# -- CM6: the Claude key in the Keychain ---------------------------------------------------


def test_claude_key_moves_from_the_file_to_the_keychain(tmp_path: Path, monkeypatch):
    from trama_match.trama_link.store import MemoryStore

    secrets = tmp_path / "segreti.json"
    secrets.write_text('{"anthropic_api_key": "sk-ant-dal-file-1234"}')
    chain = MemoryStore()
    monkeypatch.setattr(claude, "_keychain", lambda: chain)
    status = claude.key_status(tmp_path)
    assert status == {"configured": True, "hint": "…1234", "model": claude.MODEL, "storage": "keychain", "warning": ""}
    assert chain.get() == "sk-ant-dal-file-1234"
    assert not secrets.exists()   # the file had nothing else: it goes away
    claude.set_key(tmp_path, "  sk-ant-nuova-5678 ")
    assert chain.get() == "sk-ant-nuova-5678" and not secrets.exists()
    claude.set_key(tmp_path, None)
    assert chain.get() is None and claude.key_status(tmp_path)["configured"] is False


def test_other_secrets_stay_in_the_file(tmp_path: Path, monkeypatch):
    from trama_match.trama_link.store import MemoryStore

    secrets = tmp_path / "segreti.json"
    secrets.write_text('{"anthropic_api_key": "sk-ant-x-0000", "altro": "resta"}')
    chain = MemoryStore()
    monkeypatch.setattr(claude, "_keychain", lambda: chain)
    assert claude.get_key(tmp_path) == "sk-ant-x-0000"
    assert json.loads(secrets.read_text()) == {"altro": "resta"}
    assert stat.S_IMODE(secrets.stat().st_mode) == 0o600


def test_without_keychain_the_key_stays_in_the_file_with_a_warning(tmp_path: Path, client):
    claude.set_key(tmp_path, "sk-ant-solo-file-9999")
    status = claude.key_status(tmp_path)
    assert status["storage"] == "file" and "Portachiavi" in status["warning"] and status["hint"] == "…9999"
    assert stat.S_IMODE((tmp_path / "segreti.json").stat().st_mode) == 0o600
    answer = client.put("/api/settings/claude", json={"api_key": "sk-ant-abcdefghijklmnopqrstuvwxyz"}).json()
    assert answer["storage"] == "file" and answer["warning"]
    assert "abcdefghij" not in json.dumps(answer)   # the key itself never comes back


def test_a_keychain_that_fails_keeps_the_key_in_the_file(tmp_path: Path, monkeypatch):
    class Broken:
        def get(self):
            return None

        def set(self, token):
            raise RuntimeError("Portachiavi bloccato")

    (tmp_path / "segreti.json").write_text('{"anthropic_api_key": "sk-ant-resta-4321"}')
    monkeypatch.setattr(claude, "_keychain", lambda: Broken())
    assert claude.key_status(tmp_path)["storage"] == "file"
    assert claude.get_key(tmp_path) == "sk-ant-resta-4321"   # nothing lost
    claude.set_key(tmp_path, "sk-ant-nuova-1111")
    assert json.loads((tmp_path / "segreti.json").read_text())["anthropic_api_key"] == "sk-ant-nuova-1111"
