"""Local file browsing, so the UI can pick a video by path.

A browser file picker hides the real path; Trama Match needs it to reference
the original file instead of copying gigabytes of video.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path
from typing import Any

from .media import VIDEO_EXTENSIONS


def video_folders(data_home: Path | None) -> list[Path]:
    """Where the analyst keeps the match videos: a `Video` folder next to the data folder (`Dati`) or next to the
    program (on the Mac: ~/Desktop/Trama Match/{Programma, Dati, Video})."""
    program = Path(__file__).resolve().parents[2]
    places = [program.parent / "Video", program / "Video"]
    if data_home is not None:
        places = [data_home.parent / "Video", data_home / "Video", *places]
    found: list[Path] = []
    for place in places:
        try:
            place = place.resolve()
        except OSError:
            continue
        if place.is_dir() and place not in found:
            found.append(place)
    return found


def shortcuts(data_home: Path | None = None) -> list[dict[str, str]]:
    home = Path.home()
    candidates = [(("Video" if i == 0 else f"Video ({folder.parent.name})"), folder)
                  for i, folder in enumerate(video_folders(data_home))]
    candidates += [
        ("Home", home),
        ("Scrivania", home / "Desktop"),
        ("Download", home / "Downloads"),
        ("Filmati", home / "Movies"),
        ("Documenti", home / "Documents"),
    ]
    if sys.platform == "darwin":
        candidates.append(("Dischi", Path("/Volumes")))
    return [{"label": label, "path": str(path)} for label, path in candidates if path.is_dir()]


# Files of outside tracking and event data (see trama_match/external).
DATA_EXTENSIONS = {".json", ".jsonl", ".xml", ".txt", ".csv", ".dat"}
# A whole match exported by Trama Match (transfer.py).
ARCHIVE_EXTENSIONS = {".zip"}


def list_dir(path: str | None, kind: str = "video", data_home: Path | None = None) -> dict[str, Any]:
    """Folders and the files of one kind ("video", "data" or "archive") in a folder.

    Without a path it opens where the videos are (the `Video` folder, when there is one), otherwise the home.
    """
    wanted = {"data": DATA_EXTENSIONS, "archive": ARCHIVE_EXTENSIONS}.get(kind, VIDEO_EXTENSIONS)
    if path:
        folder = Path(path).expanduser()
    else:
        videos = video_folders(data_home) if kind == "video" else []
        folder = videos[0] if videos else Path.home()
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
    return {"path": str(folder), "parent": parent, "entries": entries, "shortcuts": shortcuts(data_home)}
