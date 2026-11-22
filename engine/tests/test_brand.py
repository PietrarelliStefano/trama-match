"""The program is «Trama Match» (docs/RINOMINA.md): no visible «MatchMind» in the engine's texts."""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "trama_match"
# Names that change with the folder move and the Mac app (docs/RINOMINA.md, passi 2-3).
ALLOWED = ("~/MatchMind", 'Path.home() / "MatchMind"', 'movies / "MatchMind"', '"CFBundleName"')


def test_no_old_name_in_engine_texts():
    found = [
        f"{p.name}: {line.strip()}"
        for p in ROOT.rglob("*.py")
        for line in p.read_text(encoding="utf-8").splitlines()
        if re.search(r"MatchMind", line) and not any(a in line for a in ALLOWED)
    ]
    assert found == []


def test_old_environment_variables_are_still_read(monkeypatch, tmp_path):
    from trama_match.config import load_settings

    for k in ("TRAMA_MATCH_HOME", "TRAMA_MATCH_PORT"):
        monkeypatch.delenv(k, raising=False)
    monkeypatch.setenv("MATCHMIND_HOME", str(tmp_path / "vecchia"))
    monkeypatch.setenv("MATCHMIND_PORT", "9001")
    s = load_settings()
    assert s.home == tmp_path / "vecchia" and s.port == 9001
    monkeypatch.setenv("TRAMA_MATCH_HOME", str(tmp_path / "nuova"))
    assert load_settings().home == tmp_path / "nuova"


def test_old_package_name_still_starts_the_app():
    """The Mac app built before the rename runs `python -m matchmind.desktop` until it is made again."""
    import matchmind.desktop
    import matchmind.main
    import trama_match.desktop
    import trama_match.main

    assert matchmind.desktop.main is trama_match.desktop.main
    assert matchmind.main.run is trama_match.main.run
