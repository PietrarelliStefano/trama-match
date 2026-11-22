"""Open sample matches, to try the import before having a provider.

A sample has no video: Trama Match makes a plain placeholder one (a still pitch
colour, one frame a second) only so that the match can be opened in Analisi
and follows its clock; the 2D view shows the real positions (when the sample
has tracking).

The project is created at once (`new_sample_project`) and filled by an import
job (`fill_sample_project`, see imports.py): download, reading, placeholder
video, analysis, roster and tags.
"""

from __future__ import annotations

import urllib.request
import uuid
from pathlib import Path
from typing import Any, Callable

from .. import media
from ..opendata import USER_AGENT, SourceError
from ..store import ProjectStore
from .importer import Report, import_match
from .load import load

METRICA = "https://raw.githubusercontent.com/metrica-sports/sample-data/master/data/Sample_Game_3/"
STATSBOMB = "https://raw.githubusercontent.com/statsbomb/open-data/master/data/"
# Euro 2024 final, Spain–England 2-1 (Berlin, 14 July 2024): events, lineups and 360 frames are open.
STATSBOMB_MATCH = 3943043

SAMPLES: dict[str, dict[str, Any]] = {
    "metrica3": {
        "label": "Metrica Sports · partita di esempio 3 (anonima)",
        "description": "Tracking completo di giocatori e pallone (25 al secondo) ed eventi: vista dall'alto, heat map, "
                       "proposte AI e tag. Squadre e giocatori senza nome.",
        "credit": "Dati: Metrica Sports, sample data (github.com/metrica-sports/sample-data)",
        "provider": "metrica_epts",
        "files": {"metadata": METRICA + "Sample_Game_3_metadata.xml",
                  "tracking": METRICA + "Sample_Game_3_tracking.txt",
                  "events": METRICA + "Sample_Game_3_events.json"},
        "project": {"home_name": "Team A", "away_name": "Team B", "competition": "Dati aperti · Metrica Sports",
                    "home_color": "#d63c3c", "away_color": "#2f6fd6"},
    },
    "statsbomb_euro2024": {
        "label": "Spagna–Inghilterra 2-1 · finale Euro 2024 (StatsBomb)",
        "description": "Eventi veri con rose, numeri e nomi: tiri e gol, cross, falli, cartellini e palle inattive come "
                       "tag. Niente tracking: vista dall'alto, heat map e proposte AI restano vuote.",
        "credit": "Dati: StatsBomb open data (github.com/statsbomb/open-data)",
        "provider": "statsbomb",
        "files": {"events": f"{STATSBOMB}events/{STATSBOMB_MATCH}.json",
                  "lineup": f"{STATSBOMB}lineups/{STATSBOMB_MATCH}.json"},
        "project": {"home_name": "Spagna", "away_name": "Inghilterra", "competition": "Euro 2024 · finale",
                    "match_date": "2024-07-14", "home_color": "#c8102e", "away_color": "#e8e8e8"},
    },
}

HALF_TIME_GAP_S = 10.0   # placeholder video: a short gap between the halves
VIDEO_NAME = "campo-senza-video.webm"
CHUNK = 256 * 1024


def _download(url: str, path: Path, progress: Callable[[float], None]) -> None:
    """`url` to `path`, a piece at a time (never whole in memory); `progress` may raise to stop it."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    try:
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        with urllib.request.urlopen(req, timeout=60) as resp, open(tmp, "wb") as fh:
            size = int(resp.headers.get("Content-Length") or 0)
            got = 0
            while True:
                block = resp.read(CHUNK)
                if not block:
                    break
                fh.write(block)
                got += len(block)
                if size:
                    progress(min(1.0, got / size))
        tmp.replace(path)
    except (OSError, ValueError) as exc:
        raise SourceError(f"Dati di esempio non scaricabili (serve Internet): {url}: {exc}") from exc
    finally:
        tmp.unlink(missing_ok=True)


def download(sample: str, home: Path, progress: Callable[[float], None] | None = None) -> dict[str, Path]:
    """The sample's files, downloaded once into `<home>/dati-aperti/<sample>/` (samples never change)."""
    spec = SAMPLES[sample]
    folder = home / "dati-aperti" / sample
    roles = list(spec["files"].items())
    out = {}
    for n, (role, url) in enumerate(roles):
        name = url.rsplit("/", 1)[-1]
        # StatsBomb names events and lineups alike (<match>.json): the role tells them apart.
        path = folder / (name if name not in [u.rsplit("/", 1)[-1] for r, u in roles if r != role] else f"{role}-{name}")
        if not path.is_file():
            _download(url, path, lambda v, n=n: progress((n + v) / len(roles)) if progress else None)
        out[role] = path
    if progress is not None:
        progress(1.0)
    return out


def placeholder_video(path: Path, duration: float, progress: Callable[[float], None] | None = None) -> None:
    """A still pitch-coloured VP9 video (1 frame a second), playable in every browser."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".part.webm")
    cmd = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-nostats", "-progress", "pipe:1", "-f", "lavfi",
           "-i", f"color=c=0x14281a:s=640x360:r=1:d={duration:.1f}",
           "-c:v", "libvpx-vp9", "-deadline", "realtime", "-cpu-used", "8", "-b:v", "20k", str(tmp)]

    def line(text: str) -> None:
        if progress is not None and text.startswith("out_time_us="):
            try:
                progress(min(1.0, int(text.split("=", 1)[1]) / 1e6 / duration))
            except ValueError:
                pass

    try:
        code, tail = media.run_streaming(cmd, line)
        if code != 0:
            raise media.MediaError(f"Video segnaposto non creato: {' '.join(tail)[-200:]}")
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)


def new_sample_project(store: ProjectStore, sample: str) -> dict[str, Any]:
    """The sample's project, still empty: the import job fills it."""
    spec = SAMPLES.get(sample)
    if spec is None:
        raise KeyError(sample)
    return store.create_project(spec["project"] | {"venue": spec["credit"]})


def fill_sample_project(store: ProjectStore, home: Path, project_id: str, sample: str,
                        report: Report | None = None, seed: str | None = None) -> dict[str, Any]:
    """Steps "download", "read", "video", then those of `import_match`. Run again after an interruption, it
    reuses the files and the video already made."""
    report = report or (lambda step, value: None)
    spec = SAMPLES[sample]
    files = download(sample, home, lambda v: report("download", v))
    match = load(spec["provider"], files, progress=lambda v: report("read", v))
    lengths = match.period_lengths
    if not lengths.get(1) or not lengths.get(2):
        raise SourceError("Dati di esempio incompleti: manca uno dei due tempi")
    second = round(lengths[1] + HALF_TIME_GAP_S, 2)
    project = store.get_project(project_id)
    video = next((v for v in project["videos"] if Path(v["path"]).name == VIDEO_NAME), None)
    if video is None:
        video_path = store.project_dir(project_id) / "cache" / VIDEO_NAME
        placeholder_video(video_path, second + lengths[2] + 5, lambda v: report("video", v))
        video = store.add_video(project_id, video_path, "ALTRO", media.probe(video_path))
    report("video", 1.0)
    store.update_video(project_id, video["id"], {"kickoff_offset": 0.0, "second_half": second})
    return import_match(store, project_id, spec["provider"], files, events="confirmed", match=match,
                        report=report, seed=seed)


def create_sample_project(store: ProjectStore, home: Path, sample: str) -> dict[str, Any]:
    """Project and import in one go, without a job (scripts and tests)."""
    project = new_sample_project(store, sample)
    summary = fill_sample_project(store, home, project["id"], sample)
    return {"project": store.get_project(project["id"]), "summary": summary}
