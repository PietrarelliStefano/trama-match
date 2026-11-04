from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from matchmind.api.app import create_app
from matchmind.config import load_settings
from matchmind.desktop import _page_url


def test_page_is_always_checked_while_hashed_assets_can_be_kept(tmp_path: Path, monkeypatch):
    site = tmp_path / "dist"
    (site / "assets").mkdir(parents=True)
    (site / "index.html").write_text("<!doctype html>")
    (site / "assets" / "index-abc.js").write_text("1")
    monkeypatch.setenv("MATCHMIND_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("MATCHMIND_STATIC_DIR", str(site))
    client = TestClient(create_app(load_settings()))
    assert client.get("/").headers["cache-control"] == "no-cache"
    assert "cache-control" not in client.get("/assets/index-abc.js").headers
    assert _page_url("http://x", site).startswith("http://x/?v=")
    assert _page_url("http://x", None) == "http://x"
    assert _page_url("http://x", tmp_path / "manca") == "http://x"
