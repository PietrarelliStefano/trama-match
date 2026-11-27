from __future__ import annotations

import subprocess
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from trama_match import claude
from trama_match.api.app import create_app
from trama_match.config import Settings


@pytest.fixture(autouse=True)
def _no_real_keychain(monkeypatch):
    """Tests never touch the Keychain of the Mac they run on: the Claude key goes to the file unless a test hands a store."""
    monkeypatch.setattr(claude, "_keychain", lambda: None)


def _make_video(path: Path, *extra: str, seconds: int = 2) -> Path:
    subprocess.run(
        ["ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
         "-f", "lavfi", "-i", f"testsrc2=size=320x180:rate=25:duration={seconds}",
         "-f", "lavfi", "-i", f"sine=frequency=440:duration={seconds}",
         *extra, str(path)],
        check=True,
    )
    return path


@pytest.fixture(scope="session")
def media_dir(tmp_path_factory: pytest.TempPathFactory) -> Path:
    folder = tmp_path_factory.mktemp("media")
    _make_video(folder / "partita.mp4", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac")
    _make_video(folder / "remux.mkv", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac")
    _make_video(folder / "vecchio.avi", "-c:v", "mpeg4", "-c:a", "mp3")
    (folder / "note.txt").write_text("non è un video")
    return folder


@pytest.fixture()
def client(tmp_path: Path):
    settings = Settings(home=tmp_path / "home", host="127.0.0.1", port=0, static_dir=None)
    with TestClient(create_app(settings)) as test_client:
        yield test_client


def wait_for(fn, timeout: float = 30.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = fn()
        if value:
            return value
        time.sleep(0.2)
    raise AssertionError("condizione non raggiunta in tempo")
