"""Every library the engine asks for has its exact version in constraints.txt (used by start.sh and the CI)."""

import re
import tomllib
from pathlib import Path

ENGINE = Path(__file__).resolve().parents[1]


def _name(requirement: str) -> str:
    return re.split(r"[\s\[<>=!~;]", requirement, maxsplit=1)[0].lower().replace("_", "-")


def test_every_dependency_is_pinned():
    project = tomllib.loads((ENGINE / "pyproject.toml").read_text(encoding="utf-8"))["project"]
    wanted = list(project["dependencies"])
    for extra in project["optional-dependencies"].values():
        wanted += extra
    pinned = {}
    for line in (ENGINE / "constraints.txt").read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#"):
            assert "==" in line, f"Versione non esatta in constraints.txt: {line}"
            pinned[_name(line)] = line
    missing = sorted({_name(r) for r in wanted} - set(pinned))
    assert not missing, f"Da aggiungere a engine/constraints.txt con la versione esatta: {', '.join(missing)}"
