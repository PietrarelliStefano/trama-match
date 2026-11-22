"""The program is «Trama Match» (docs/RINOMINA.md): no visible «MatchMind» in the engine's texts."""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "matchmind"
# Names that change with the folder move and the Mac app (docs/RINOMINA.md, passi 2-3).
ALLOWED = ("X-MatchMind-Warning", 'Path.home() / "MatchMind"', 'movies / "MatchMind"', "MatchMindSans", '"CFBundleName"')


def test_no_old_name_in_engine_texts():
    found = [
        f"{p.name}: {line.strip()}"
        for p in ROOT.rglob("*.py")
        for line in p.read_text(encoding="utf-8").splitlines()
        if re.search(r"MatchMind", line) and not any(a in line for a in ALLOWED)
    ]
    assert found == []
