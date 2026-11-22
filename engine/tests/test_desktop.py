"""The Mac app: engine in a thread, native window on it, engine stopped when the window closes."""

import json
import socket
import sys
import types
import urllib.request


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def test_window_opens_on_the_engine_and_closing_it_stops_the_engine(tmp_path, monkeypatch):
    port = _free_port()
    monkeypatch.setenv("TRAMA_MATCH_HOME", str(tmp_path))
    monkeypatch.setenv("TRAMA_MATCH_PORT", str(port))
    seen = {}

    fake = types.ModuleType("webview")
    fake.settings = {"ALLOW_DOWNLOADS": False}
    # The menu bar of the Mac app (menus.py) takes its classes from webview.menu: the fake has them too.
    menu = types.ModuleType("webview.menu")
    for name in ("Menu", "MenuAction", "MenuSeparator"):
        setattr(menu, name, type(name, (), {"__init__": lambda self, *a, **k: None}))
    fake.menu = menu
    monkeypatch.setitem(sys.modules, "webview.menu", menu)

    def create_window(title, url=None, html=None, **kw):
        seen["window"] = (title, url, html)

    def start(**kw):
        seen["start"] = kw
        with urllib.request.urlopen(f"{seen['window'][1].split('/?')[0]}/api/health") as r:
            seen["health"] = json.load(r)["ok"]

    fake.create_window = create_window
    fake.start = start
    monkeypatch.setitem(sys.modules, "webview", fake)

    from trama_match import desktop

    desktop.run()
    assert seen["window"][0] == "Trama Match"
    assert seen["window"][1].split("/?")[0] == f"http://127.0.0.1:{port}"
    assert seen["health"] is True
    assert fake.settings["ALLOW_DOWNLOADS"] is True
    assert seen["start"]["private_mode"] is False
    assert not desktop._up(f"http://127.0.0.1:{port}")   # the engine stopped with the window
