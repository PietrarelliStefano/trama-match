"""Local file browsing, so the UI can pick a video by path.

A browser file picker hides the real path; MatchMind needs it to reference
the original file instead of copying gigabytes of video.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path
from typing import Any

from .media import VIDEO_EXTENSIONS


def shortcuts() -> list[dict[str, str]]:
    home = Path.home()
    candidates = [
        ("Home", home),
        ("Scrivania", home / "Desktop"),
        ("Download", home / "Downloads"),
        ("Filmati", home / "Movies"),
        ("Documenti", home / "Documents"),
    ]
    if sys.platform == "darwin":
        candidates.append(("Dischi", Path("/Volumes")))
    return [{"label": label, "path": str(path)} for label, path in candidates if path.is_dir()]


# Files of outside tracking and event data (see matchmind/external).
DATA_EXTENSIONS = {".json", ".jsonl", ".xml", ".txt", ".csv", ".dat"}


def list_dir(path: str | None, kind: str = "video") -> dict[str, Any]:
    """Folders and the files of one kind ("video" or "data") in a folder."""
    wanted = DATA_EXTENSIONS if kind == "data" else VIDEO_EXTENSIONS
    folder = Path(path).expanduser() if path else Path.home()
    folder = folder.resolve()
    if not folder.is_dir():
        raise FileNotFoundError(str(folder))
    entries = []
    try:
        items = list(os.scandir(folder))
    except PermissionError as exc:
        raise PermissionError(f"Accesso negato a {folder}") from exc
    for item in items:
        if item.name.startswith("."):
            continue
        try:
            is_dir = item.is_dir()
            is_video = not is_dir and Path(item.name).suffix.lower() in wanted
            if not is_dir and not is_video:
                continue
            entries.append({
                "name": item.name,
                "path": item.path,
                "is_dir": is_dir,
                "size": 0 if is_dir else item.stat().st_size,
            })
        except OSError:
            continue
    entries.sort(key=lambda e: (not e["is_dir"], e["name"].lower()))
    parent = str(folder.parent) if folder.parent != folder else None
    return {"path": str(folder), "parent": parent, "entries": entries, "shortcuts": shortcuts()}
