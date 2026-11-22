"""Runtime configuration, read from environment variables."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Settings:
    home: Path
    host: str
    port: int
    static_dir: Path | None

    @property
    def projects_dir(self) -> Path:
        return self.home / "progetti"


def env(name: str, default: str | None = None) -> str | None:
    """`TRAMA_MATCH_<name>` from the environment."""
    return os.environ.get(f"TRAMA_MATCH_{name}", default)


def _default_home() -> Path:
    # A "Dati" folder next to the program wins over the classic location.
    sibling = Path(__file__).resolve().parents[3] / "Dati"
    return sibling if sibling.is_dir() else Path.home() / "TramaMatch"


def load_settings() -> Settings:
    home = Path(env("HOME") or _default_home()).expanduser()
    static = env("STATIC_DIR")
    if static is None:
        # Built frontend, when present next to the engine (app/dist).
        candidate = Path(__file__).resolve().parents[2] / "app" / "dist"
        static_dir = candidate if candidate.is_dir() else None
    else:
        static_dir = Path(static) if static else None
    return Settings(
        home=home,
        host=env("HOST", "127.0.0.1") or "127.0.0.1",
        port=int(env("PORT", "8765") or "8765"),
        static_dir=static_dir,
    )
