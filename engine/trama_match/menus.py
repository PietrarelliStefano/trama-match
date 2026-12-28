"""The menu bar of the Mac app window (File, Vai, Analisi, Montaggio, Report, Aiuto), in Italian.

The menu is native: macOS draws it, outside the page. Choosing an item makes the page run a command
(`window.tramaMatch.command("<id>")`, app/src/lib/commands.ts); a few items are the engine's own (open the data
folder). pywebview draws the app, View and Edit menus itself and has no keyboard shortcuts for custom items:
`install_shortcuts` adds them, and without it (another pywebview, another system) the menu still works, just
without the hints.

Every command id used here must be in `COMMANDS`, which mirrors the list in commands.ts: a test compares them.
"""

from __future__ import annotations

import json
import logging
import subprocess
from collections.abc import Callable
from pathlib import Path

log = logging.getLogger("trama_match.menus")

COMMANDS = (
    "projects:new", "projects:list", "projects:import", "projects:export",
    "go:gara", "go:analisi", "go:editor", "go:report",
    "analisi:propose", "analisi:rules", "analisi:team", "analisi:codebook", "analisi:export",
    "analisi:mode", "analisi:ai",
    "editor:new", "editor:export", "editor:still", "editor:to-report",
    "report:new", "report:pdf",
    "app:palette",
    "help:shortcuts", "help:sample",
)

# Titles of the menus pywebview draws itself ({app name} is added after "about", "hide" and "quit").
LOCALIZATION = {
    "cocoa.menu.about": "Informazioni su",
    "cocoa.menu.services": "Servizi",
    "cocoa.menu.view": "Vista",
    "cocoa.menu.edit": "Modifica",
    "cocoa.menu.hide": "Nascondi",
    "cocoa.menu.hideOthers": "Nascondi altre",
    "cocoa.menu.showAll": "Mostra tutte",
    "cocoa.menu.quit": "Esci da",
    "cocoa.menu.fullscreen": "Attiva schermo intero",
    "cocoa.menu.cut": "Taglia",
    "cocoa.menu.copy": "Copia",
    "cocoa.menu.paste": "Incolla",
    "cocoa.menu.selectAll": "Seleziona tutto",
}


def command_js(command: str) -> str:
    """The script that makes the page run a command; nothing happens if the page has not loaded yet."""
    return f"window.tramaMatch && window.tramaMatch.command({json.dumps(command)})"


def _open(args: list[str]) -> None:
    try:
        subprocess.run(["open", *args], check=False, timeout=10)
    except (OSError, subprocess.SubprocessError):
        log.exception("Non riesco ad aprire %s", args)


def build_menu(send: Callable[[str], None], home: Path, log_file: Path | None = None) -> list:
    """The menus, as pywebview's. `send(command)` runs a command in the page."""
    from webview.menu import Menu, MenuAction, MenuSeparator

    class Action(MenuAction):
        def __init__(self, title: str, function: Callable[[], None], shortcut: str = ""):
            super().__init__(title, function)
            self.shortcut = shortcut

    def command(title: str, command_id: str, shortcut: str = "") -> Action:
        if command_id not in COMMANDS:
            raise ValueError(f"Comando sconosciuto: {command_id}")
        return Action(title, lambda: send(command_id), shortcut)

    def reveal(path: Path) -> Callable[[], None]:
        return lambda: _open(["-R", str(path)] if path.is_file() else [str(path)])

    help_items = [
        command("Scorciatoie da tastiera", "help:shortcuts"),
        command("Partita di esempio…", "help:sample"),
        MenuSeparator(),
        Action("Mostra la cartella dei dati", reveal(home)),
    ]
    if log_file is not None:
        help_items.append(Action("Mostra il registro", reveal(log_file)))

    return [
        Menu("File", [
            command("Nuova gara…", "projects:new", "cmd+n"),
            command("Tutte le gare", "projects:list"),
            MenuSeparator(),
            command("Importa una gara…", "projects:import"),
            command("Esporta la gara…", "projects:export"),
            MenuSeparator(),
            command("Esporta i tag…", "analisi:export"),
            command("Esporta il montaggio…", "editor:export"),
            command("Salva il fermo come immagine", "editor:still"),
        ]),
        Menu("Vai", [
            command("Prepara", "go:gara", "cmd+1"),
            command("Analisi", "go:analisi", "cmd+2"),
            command("Montaggio", "go:editor", "cmd+3"),
            command("Report", "go:report", "cmd+4"),
            MenuSeparator(),
            command("Cerca un comando o una gara…", "app:palette", "cmd+k"),
        ]),
        Menu("Analisi", [
            command("Taggare / Rivedere", "analisi:mode", "shift+cmd+r"),
            command("Impostazioni AI…", "analisi:ai"),
            MenuSeparator(),
            command("Rifai le proposte AI", "analisi:propose"),
            command("Regole delle proposte…", "analisi:rules"),
            MenuSeparator(),
            command("Cambia squadra analizzata", "analisi:team"),
            command("Personalizza la pulsantiera…", "analisi:codebook"),
        ]),
        Menu("Montaggio", [
            command("Nuovo montaggio", "editor:new"),
            command("Esporta il montaggio…", "editor:export", "shift+cmd+e"),
            MenuSeparator(),
            command("Salva il fermo come immagine", "editor:still"),
            command("Aggiungi il fermo al report…", "editor:to-report"),
        ]),
        Menu("Report", [
            command("Nuovo report", "report:new"),
            command("Esporta PDF", "report:pdf", "shift+cmd+p"),
        ]),
        Menu("Aiuto", help_items),
    ]


def drop_js(path: str) -> str:
    """The script that tells the page a video file was dropped on the window, with its real path."""
    return f"window.tramaMatch && window.tramaMatch.dropFile && window.tramaMatch.dropFile({json.dumps(path)})"


def install_file_drop(window, run_js: Callable[[str], None]) -> bool:
    """A file dragged from the Finder onto the window: the page gets its path (`window.tramaMatch.dropFile`).

    A page never sees the path of a dropped file; pywebview gives it (`pywebviewFullPath`) only to a drop handler
    registered from Python, once the page has loaded. Returns False where that is not there (another pywebview,
    no window): dropping then does nothing, and the file is chosen with the file browser as always.
    """
    try:
        from webview.dom import DOMEventHandler

        def on_drop(event) -> None:
            try:
                files = (event.get("dataTransfer") or {}).get("files") or []
                paths = [f.get("pywebviewFullPath") for f in files if isinstance(f, dict) and f.get("pywebviewFullPath")]
                if paths:
                    run_js(drop_js(str(paths[0])))
            except Exception:  # noqa: BLE001 - a convenience: never break the window for it
                log.exception("File trascinato non letto")

        def bind(*_args) -> None:
            try:
                # prevent_default, so the window does not open the file itself; the page still sees the event.
                window.dom.document.events.drop += DOMEventHandler(on_drop, True, False)
            except Exception:  # noqa: BLE001
                log.exception("Trascinamento dei file non attivo")

        window.events.loaded += bind
        return True
    except Exception:  # noqa: BLE001 - ImportError, an older pywebview, no window
        return False


def shortcut_parts(shortcut: str) -> tuple[str, set[str]]:
    """"shift+cmd+g" → ("g", {"shift", "cmd"})."""
    *mods, key = [p.strip().lower() for p in shortcut.split("+") if p.strip()]
    return key, set(mods)


def install_shortcuts() -> bool:
    """Shows (and honours) the shortcuts of the custom items, and puts File where Mac apps have it.

    pywebview creates the custom items without shortcuts and puts its own View and Edit menus before them.
    This wraps its private methods that add the items and build the bar; returns False if they are not there,
    and the menu stays as pywebview makes it.
    """
    try:
        import AppKit
        from webview.platforms import cocoa
    except ImportError:
        return False
    original = getattr(cocoa.BrowserView, "_process_menu_items", None)
    if original is None or getattr(original, "_trama_match", False):
        return original is not None
    masks = {"cmd": AppKit.NSEventModifierFlagCommand, "shift": AppKit.NSEventModifierFlagShift,
             "alt": AppKit.NSEventModifierFlagOption, "ctrl": AppKit.NSEventModifierFlagControl}

    def process(self, menu_items, parent_menu):
        original(self, menu_items, parent_menu)
        try:
            added = list(parent_menu.itemArray())[-len(menu_items):] if menu_items else []
            for item, ns_item in zip(menu_items, added):
                shortcut = getattr(item, "shortcut", "")
                if not shortcut:
                    continue
                key, mods = shortcut_parts(shortcut)
                ns_item.setKeyEquivalent_(key)
                ns_item.setKeyEquivalentModifierMask_(sum(masks[m] for m in mods if m in masks))
        except Exception:  # noqa: BLE001 - the hints are cosmetic: never lose the menu for them
            log.exception("Scorciatoie del menu non impostate")

    process._trama_match = True  # type: ignore[attr-defined]
    cocoa.BrowserView._process_menu_items = process

    recreate = getattr(cocoa.BrowserView, "_recreate_menus", None)
    if recreate is not None and not getattr(recreate, "_trama_match", False):
        def in_order(self, user_menu):
            bar = recreate(self, user_menu)
            try:
                for item in list(bar.itemArray()):
                    if item.title() == "File":
                        bar.removeItem_(item)
                        bar.insertItem_atIndex_(item, 1)
            except Exception:  # noqa: BLE001 - only the order of the menus
                log.exception("Menu File non spostato")
            return bar

        in_order._trama_match = True  # type: ignore[attr-defined]
        cocoa.BrowserView._recreate_menus = in_order
    return True
