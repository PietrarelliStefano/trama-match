"""The menu bar of the Mac app: its commands exist in the page, nothing is mistyped, the shortcuts parse."""

from __future__ import annotations

import re
from pathlib import Path

import pytest

try:
    import webview.menu  # noqa: F401  (pywebview: only on the Mac app's extra)
except ImportError:
    pytest.skip("pywebview non installato", allow_module_level=True)

from trama_match import menus  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]


def flatten(items, path=()):
    for item in items:
        if hasattr(item, "items"):
            yield from flatten(item.items, (*path, item.title))
        elif hasattr(item, "function"):
            yield path, item


def test_the_commands_are_the_ones_of_the_page():
    source = (ROOT / "app" / "src" / "lib" / "commands.ts").read_text(encoding="utf-8")
    block = re.search(r"export const COMMANDS = \[(.*?)\] as const", source, re.S).group(1)
    assert tuple(re.findall(r'"([^"]+)"', block)) == menus.COMMANDS


def test_every_item_runs_a_known_command_or_the_engine_s_own_action(tmp_path):
    sent: list[str] = []
    bar = menus.build_menu(sent.append, tmp_path, tmp_path / "trama_match.log")
    assert [m.title for m in bar] == ["File", "Vai", "Analisi", "Montaggio", "Report", "Aiuto"]
    own = {"Mostra la cartella dei dati", "Mostra il registro"}
    for path, item in flatten(bar):
        if item.title in own:
            continue
        item.function()
    assert set(sent) <= set(menus.COMMANDS)
    assert {"projects:new", "go:analisi", "analisi:rules", "help:shortcuts"} <= set(sent)


def test_vai_has_the_four_steps_with_command_1_to_4(tmp_path):
    """A1: Prepara · Analisi · Montaggio · Report; Export is a window of the Montaggio, not a page."""
    vai = next(m for m in menus.build_menu(lambda c: None, tmp_path) if m.title == "Vai")
    assert [(i.title, i.shortcut) for i in vai.items if hasattr(i, "shortcut")][:5] == [
        ("Prepara", "cmd+1"), ("Analisi", "cmd+2"), ("Montaggio", "cmd+3"), ("Report", "cmd+4"),
        ("Cerca un comando o una gara…", "cmd+k")]
    assert "go:export" not in menus.COMMANDS


def test_no_two_items_share_a_shortcut(tmp_path):
    keys = [i.shortcut for _, i in flatten(menus.build_menu(lambda c: None, tmp_path)) if i.shortcut]
    assert len(keys) == len(set(keys))


def test_the_command_goes_to_the_page_as_a_call():
    assert menus.command_js("go:gara") == 'window.tramaMatch && window.tramaMatch.command("go:gara")'


def test_shortcut_parts():
    assert menus.shortcut_parts("cmd+n") == ("n", {"cmd"})
    assert menus.shortcut_parts("shift+cmd+G") == ("g", {"shift", "cmd"})


def test_an_unknown_command_is_refused_when_the_menu_is_built(tmp_path, monkeypatch):
    monkeypatch.setattr(menus, "COMMANDS", ("go:gara",))
    with pytest.raises(ValueError):
        menus.build_menu(lambda c: None, tmp_path)


def test_a_dropped_file_reaches_the_page_with_its_path():
    assert menus.drop_js('/Users/a/Video/"x".mp4') == (
        'window.tramaMatch && window.tramaMatch.dropFile && window.tramaMatch.dropFile("/Users/a/Video/\\"x\\".mp4")')
    assert menus.install_file_drop(None, lambda js: None) is False   # no window, or a pywebview without DOM events


def test_analisi_has_the_two_modes_and_the_ai_settings(tmp_path):
    sent: list[str] = []
    analisi = next(m for m in menus.build_menu(sent.append, tmp_path) if m.title == "Analisi")
    items = [i for i in analisi.items if hasattr(i, "function")]
    assert [(i.title, i.shortcut) for i in items[:2]] == [("Taggare / Rivedere", "shift+cmd+r"), ("Impostazioni AI…", "")]
    for item in items[:2]:
        item.function()
    assert sent == ["analisi:mode", "analisi:ai"]
