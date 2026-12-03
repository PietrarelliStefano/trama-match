"""Request bodies accepted by the HTTP API (validated by pydantic)."""

from __future__ import annotations

from typing import Annotated, Any, Literal

from pydantic import BaseModel, Field, StrictBool, StrictFloat, StrictInt

# Shirt colours as #rrggbb: the analysis pairs them with the shirt clusters.
COLOR = r"^#[0-9a-fA-F]{6}$"
COLOR_OR_EMPTY = r"^(#[0-9a-fA-F]{6})?$"


class ProjectIn(BaseModel):
    home_name: str = Field(min_length=1, max_length=80)
    away_name: str = Field(min_length=1, max_length=80)
    name: str = ""
    competition: str = ""
    match_date: str = ""
    venue: str = ""
    home_color: str = Field(default="", pattern=COLOR_OR_EMPTY)
    away_color: str = Field(default="", pattern=COLOR_OR_EMPTY)


class ProjectPatch(BaseModel):
    analysis_team: Literal["", "home", "away"] | None = None
    name: str | None = None
    competition: str | None = None
    match_date: str | None = None
    venue: str | None = None
    home_name: str | None = None
    away_name: str | None = None
    home_color: str | None = Field(default=None, pattern=COLOR)
    away_color: str | None = Field(default=None, pattern=COLOR)
    home_formation: str | None = Field(default=None, max_length=20)
    away_formation: str | None = Field(default=None, max_length=20)
    # The rules of the proposals for this match: a profile of Dati/fasi.json ("" = the installation's default)
    # and the values changed for this match only (stored as JSON text, like formation_sources).
    rules_profile: str | None = Field(default=None, pattern=r"^$|^[a-z0-9][a-z0-9-]{0,39}$")
    rules_overrides: dict[str, StrictBool | StrictInt | StrictFloat] | None = Field(default=None, max_length=60)


class ExternalImportIn(BaseModel):
    provider: str
    files: dict[str, str]
    tracking: bool = True
    events: Literal["proposed", "confirmed", "none"] = "proposed"
    roster: bool = True


class SportscodeParseIn(BaseModel):
    # Either a file chosen with the file browser, or the file's text (dropped or pasted in the interface).
    path: str | None = None
    text: str | None = Field(default=None, max_length=50 * 1024 * 1024)


class VideoGuessIn(BaseModel):
    path: str


class EspnImportIn(BaseModel):
    league: str
    event_id: str
    swapped: bool = False


class VideoIn(BaseModel):
    path: str
    part: str = "1T"


class PathIn(BaseModel):
    """A file chosen with Trama Match's file picker: «Trova il file…», «Importa una gara…»."""
    path: str = Field(min_length=1)


class QueueAddIn(BaseModel):
    """«Aggiungi gare…» of the night queue: the pre-analyses still to do of these matches."""
    project_ids: list[str] = Field(min_length=1, max_length=200)


class QueueOrderIn(BaseModel):
    """The waiting items of the night queue in their new order."""
    ids: list[str] = Field(max_length=2000)


class MatchExportIn(BaseModel):
    """«Esporta la gara…»: the folder the file goes in (empty = the Desktop)."""
    folder: str = ""


class VideoPatch(BaseModel):
    part: str | None = None
    position: int | None = None
    kickoff_offset: float | None = None
    second_half: float | None = None


class PlayerIn(BaseModel):
    id: str | None = None
    number: int | None = Field(default=None, ge=0, le=999)
    name: str = Field(min_length=1, max_length=80)
    role: str = Field(default="", max_length=20)
    pos: str = Field(default="", max_length=12)
    slot_x: float | None = Field(default=None, ge=0, le=1)
    slot_y: float | None = Field(default=None, ge=0, le=1)
    starter: bool = False
    minutes: int | None = Field(default=None, ge=0, le=200)
    sub_in: int | None = Field(default=None, ge=0, le=200)
    sub_out: int | None = Field(default=None, ge=0, le=200)


class RosterIn(BaseModel):
    players: list[PlayerIn]


class EventIn(BaseModel):
    id: str = Field(min_length=1, max_length=64)
    video_id: str
    kind: Literal["moment", "event", "marker"]
    moment: str = ""
    owner: Literal["", "home", "away"] = ""
    attack_phase: str = ""
    defense_phase: str = ""
    code: str = ""
    at: float | None = None
    start: float = Field(ge=0)
    end: float = Field(ge=0)
    labels: dict[str, str | list[str]] = {}
    players: list[str] = []
    note: str = ""
    origin: Literal["manual", "ai", "import"] = "manual"
    status: Literal["confirmed", "proposed", "rejected"] = "confirmed"
    ai_score: float | None = Field(default=None, ge=0, le=1)
    ai_reason: str = Field(default="", max_length=500)
    ai_original: dict[str, Any] | None = None
    # Principles of the suite's game model (ids) and the outcome of this clip: they win over the tag mapping.
    principles: list[Annotated[str, Field(max_length=64)]] = Field(default_factory=list, max_length=6)
    outcome: Literal["", "positive", "negative", "neutral"] = ""


class EventBatch(BaseModel):
    upsert: list[EventIn] = []
    delete: list[str] = []


class SequenceIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    doc: dict[str, Any] | None = None


class SequencePatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    doc: dict[str, Any] | None = None


class OverlayIn(BaseModel):
    start: float = Field(ge=0)
    end: float = Field(ge=0)
    file: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}\.png$")


class LensIn(BaseModel):
    square: bool = False
    # [frame, spot x, spot y, lens x, lens y, radius, zoom] for each frame the lens shows.
    frames: list[list[float]] = []


class ExportItemIn(BaseModel):
    kind: Literal["clip", "freeze", "card"]
    video_id: str = ""
    name: str = ""
    src_in: float = Field(default=0, ge=0)
    src_out: float = Field(default=0, ge=0)
    speed: float = Field(default=1, gt=0.05, le=4)
    at: float = Field(default=0, ge=0)
    duration: float = Field(default=0, ge=0, le=600)
    transition: Literal["cut", "dissolve"] = "cut"
    transition_duration: float = Field(default=0, ge=0, le=5)
    overlays: list[OverlayIn] = []
    under: list[OverlayIn] = []
    lenses: list[LensIn] = []


class OutputIn(BaseModel):
    width: int = Field(default=1920, ge=320, le=3840)
    height: int = Field(default=1080, ge=180, le=2160)
    fps: int = Field(default=25, ge=10, le=60)
    codec: Literal["h264", "hevc"] = "h264"
    quality: Literal["alta", "media", "leggera"] = "alta"
    audio: bool = True


class TrackPointIn(BaseModel):
    idx: int
    x: float = Field(ge=-0.1, le=1.1)
    y: float = Field(ge=-0.1, le=1.1)


class TrackIn(BaseModel):
    points: list[TrackPointIn] = Field(min_length=1, max_length=24)
    start: float = Field(ge=0)
    end: float = Field(ge=0)


class ClaudeKeyIn(BaseModel):
    api_key: str = Field(min_length=20, max_length=300, pattern=r"^sk-ant-[A-Za-z0-9_\-]+$")


class LineupImportIn(BaseModel):
    league: str
    season: int
    match_id: str = Field(pattern=r"^\d{1,10}$")
    swapped: bool = False


class SummaryIn(BaseModel):
    facts: dict[str, Any]


class PdfIn(BaseModel):
    blocks: list[dict[str, Any]]
    title: str = Field(default="Report", max_length=200)
    footer: str = Field(default="", max_length=300)
    file_name: str = Field(default="report.pdf", max_length=120)
    max_pages: int | None = Field(default=None, ge=1, le=20)


class TeamMapIn(BaseModel):
    team_map: dict[Literal["0", "1"], Literal["home", "away"]]
    # Goal the home team attacks in this video, when the analyst confirmed it.
    home_attacks: Literal["left", "right"] | None = None


class ExportIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    mode: Literal["sequence", "clips"]
    folder: str = ""
    output: OutputIn = OutputIn()
    items: list[ExportItemIn] = Field(min_length=1, max_length=500)
    # PNG layers drawn by the interface, base64 encoded, keyed by file name.
    files: dict[str, str] = {}
    # Or a batch sent one by one to /export-layers.
    layers: str = ""
