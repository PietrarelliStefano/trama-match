"""Trama Match as a Mac app: the engine plus a native window (WKWebView, Safari's engine) instead of the browser.

Started by Trama Match.app (scripts/make-mac-app.sh) with `python -m trama_match.desktop`.
Closing the window, or ⌘Q, stops the engine too. If an engine is already running
(e.g. ./start.sh in a Terminal), the window just opens on it.
"""

from __future__ import annotations

import contextlib
import faulthandler
import logging
import os
import sys
import threading
import time
import urllib.request
from pathlib import Path

import uvicorn

from .api.app import create_app
from .config import env, load_settings

log = logging.getLogger("trama_match.desktop")

# How long the window's closing waits for the engine (and the job in progress) to stop.
ENGINE_STOP_S = 10.0

ERROR_PAGE = """<!doctype html><meta charset="utf-8"><body style="background:#16191d;color:#e5e8ec;
font:15px -apple-system,sans-serif;padding:40px"><h2>Trama Match non è partito</h2>
<p>Il motore non risponde. I dettagli sono in <code>{log}</code>.</p>
<p>Prova a chiudere questa finestra e a riaprire l'app; se succede ancora, avvia <code>./start.sh</code>
dal Terminale per vedere il messaggio d'errore.</p></body>"""


def _up(url: str) -> bool:
    try:
        with urllib.request.urlopen(f"{url}/api/health", timeout=1) as r:
            return r.status == 200
    except OSError:
        return False


def _page_url(url: str, static_dir: Path | None) -> str:
    """An address that changes with each build: a copy of the page cached by an older version is never used."""
    try:
        return f"{url}/?v={int((static_dir / 'index.html').stat().st_mtime)}" if static_dir else url
    except OSError:
        return url


def _brand(icon: Path | None) -> None:
    """Name in the menu bar and icon in the Dock: the process is Python's, the app is Trama Match."""
    if sys.platform != "darwin":
        return
    try:
        from AppKit import NSApplication, NSImage
        from Foundation import NSBundle

        info = NSBundle.mainBundle().infoDictionary()
        if info is not None:
            info["CFBundleName"] = "Trama Match"
        if icon and icon.is_file():
            NSApplication.sharedApplication().setApplicationIconImage_(NSImage.alloc().initWithContentsOfFile_(str(icon)))
    except Exception:  # noqa: BLE001 - cosmetic only
        log.exception("Nome e icona dell'app non impostati")


def run() -> None:
    settings = load_settings()
    logs = settings.home / "log"
    logs.mkdir(parents=True, exist_ok=True)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s",
                        filename=logs / "trama_match.log")
    # A crash in a library (ONNX, OpenCV) ends the process without a Python error: at least where it was, in the log.
    with contextlib.suppress(OSError, ValueError, AttributeError, RuntimeError):   # no real stderr (tests)
        faulthandler.enable()
    url = f"http://{settings.host}:{settings.port}"

    server: uvicorn.Server | None = None
    thread: threading.Thread | None = None
    if _up(url):
        log.info("Motore già in esecuzione su %s: apro solo la finestra", url)
    else:
        server = uvicorn.Server(uvicorn.Config(create_app(settings), host=settings.host, port=settings.port,
                                               log_level="info", log_config=None))
        thread = threading.Thread(target=server.run, name="engine", daemon=True)
        thread.start()
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline and not _up(url) and thread.is_alive():
            time.sleep(0.25)

    import webview  # pywebview: installed with the engine's "desktop" extra

    webview.settings["ALLOW_DOWNLOADS"] = True   # PDF del report, file esportati dal browser
    icon = env("ICON")
    _brand(Path(icon) if icon else None)
    menu: list = []
    if _up(url):
        window = webview.create_window("Trama Match", _page_url(url, settings.static_dir), width=1440, height=900, min_size=(1100, 680),
                                       background_color="#16191d", text_select=True)
        from . import menus

        menus.install_shortcuts()
        menus.install_file_drop(window, window.run_js if window is not None else (lambda _js: None))
        menu = menus.build_menu(lambda command: window.run_js(menus.command_js(command)), settings.home, logs / "trama_match.log")
    else:
        log.error("Il motore non risponde su %s", url)
        webview.create_window("Trama Match", html=ERROR_PAGE.format(log=logs / "trama_match.log"), width=640, height=360)
    # Not private: the interface keeps small preferences (last folder opened) between launches.
    from .menus import LOCALIZATION

    webview.start(private_mode=False, storage_path=str(settings.home / "finestra"), menu=menu, localization=LOCALIZATION)

    if server is not None and thread is not None:
        # The engine's shutdown stops the job in progress (JobRunner.shutdown); give it a bounded time.
        server.should_exit = True
        thread.join(timeout=ENGINE_STOP_S)
        if thread.is_alive():
            log.warning("Il motore non si è fermato entro %s s: chiusura forzata", ENGINE_STOP_S)


def main() -> None:
    """Runs the app, then ends the process for good: a job thread still busy (ffmpeg, the AI) must not keep an
    invisible Trama Match alive, which the next launch would find and run a second engine beside."""
    code = 0
    try:
        run()
    except BaseException:  # noqa: BLE001 - logged, then the process ends anyway
        log.exception("Trama Match si è chiuso con un errore")
        code = 1
    finally:
        logging.shutdown()
        os._exit(code)


if __name__ == "__main__":
    main()
