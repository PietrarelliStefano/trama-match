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


def load_settings() -> Settings:
    home = Path(os.environ.get("MATCHMIND_HOME", Path.home() / "MatchMind")).expanduser()
    static = os.environ.get("MATCHMIND_STATIC_DIR")
    if static is None:
        # Built frontend, when present next to the engine (app/dist).
        candidate = Path(__file__).resolve().parents[2] / "app" / "dist"
        static_dir = candidate if candidate.is_dir() else None
    else:
        static_dir = Path(static) if static else None
    return Settings(
        home=home,
        host=os.environ.get("MATCHMIND_HOST", "127.0.0.1"),
        port=int(os.environ.get("MATCHMIND_PORT", "8765")),
        static_dir=static_dir,
    )
