"""What the route modules share: the settings and the stores built once by `create_app`."""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

from ..config import Settings
from ..jobs import JobRunner
from ..reports import ReportStore
from ..store import ProjectStore


@dataclass
class Context:
    settings: Settings
    store: ProjectStore
    jobs: JobRunner
    reports: ReportStore
    opendata_cache: Path
    logos_dir: Path
    # Matches whose FotMob search failed (no network, service blocked): monotonic time before which it is not tried again.
    fotmob_retry_after: dict[str, float] = field(default_factory=dict)
