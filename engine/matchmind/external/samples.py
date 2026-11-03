"""Open sample matches, to try the import before having a provider.

A sample has no video: MatchMind makes a plain placeholder one (a still pitch
colour, one frame a second) only so that the match can be opened in Analisi
and follows its clock; the 2D view shows the real positions.
"""

from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Any

from .. import media
from ..opendata import SourceError, fetch
from ..store import ProjectStore
from .importer import import_match
from .load import load

METRICA = "https://raw.githubusercontent.com/metrica-sports/sample-data/master/data/Sample_Game_3/"

SAMPLES: dict[str, dict[str, Any]] = {
    "metrica3": {
        "label": "Metrica Sports · partita di esempio 3 (anonima)",
        "credit": "Dati: Metrica Sports, sample data (github.com/metrica-sports/sample-data)",
        "provider": "metrica_epts",
        "files": {"metadata": METRICA + "Sample_Game_3_metadata.xml",
                  "tracking": METRICA + "Sample_Game_3_tracking.txt",
                  "events": METRICA + "Sample_Game_3_events.json"},
        "project": {"home_name": "Team A", "away_name": "Team B", "competition": "Dati aperti · Metrica Sports",
                    "home_color": "#d63c3c", "away_color": "#2f6fd6"},
    },
}

HALF_TIME_GAP_S = 10.0   # placeholder video: a short gap between the halves


def download(sample: str, home: Path) -> dict[str, Path]:
    spec = SAMPLES[sample]
    folder = home / "dati-aperti" / sample
    out = {}
    for role, url in spec["files"].items():
        path = folder / url.rsplit("/", 1)[-1]
        # Samples never change: a downloaded copy is kept for good.
        fetch(url, path, max_age=10 * 365 * 24 * 3600, timeout=300)
        out[role] = path
    return out


def placeholder_video(path: Path, duration: float) -> None:
    """A still pitch-coloured VP9 video (1 frame a second), playable in every browser."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".part.webm")
    cmd = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi",
           "-i", f"color=c=0x14281a:s=640x360:r=1:d={duration:.1f}",
           "-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "8", "-b:v", "20k", str(tmp)]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        tmp.unlink(missing_ok=True)
        raise media.MediaError(f"Video segnaposto non creato: {proc.stderr.strip()[-200:]}")
    tmp.replace(path)


def create_sample_project(store: ProjectStore, home: Path, sample: str) -> dict[str, Any]:
    spec = SAMPLES.get(sample)
    if spec is None:
        raise KeyError(sample)
    try:
        files = download(sample, home)
    except SourceError as exc:
        raise SourceError(f"Dati di esempio non scaricabili (serve Internet): {exc}") from exc
    match = load(spec["provider"], files)
    lengths = {p: max(f.t for f in match.frames if f.period == p) for p in (1, 2)}
    second = lengths[1] + HALF_TIME_GAP_S
    project = store.create_project(spec["project"] | {"venue": spec["credit"]})
    video_path = store.project_dir(project["id"]) / "cache" / "campo-senza-video.webm"
    placeholder_video(video_path, second + lengths[2] + 5)
    video = store.add_video(project["id"], video_path, "ALTRO", media.probe(video_path))
    store.update_video(project["id"], video["id"], {"kickoff_offset": 0.0, "second_half": round(second, 2)})
    summary = import_match(store, project["id"], spec["provider"], files, events="confirmed", match=match)
    return {"project": store.get_project(project["id"]), "summary": summary}
