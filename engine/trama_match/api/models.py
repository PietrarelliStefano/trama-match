"""Request bodies accepted by the HTTP API (validated by pydantic)."""

from __future__ import annotations

from typing import Annotated, Any, Literal

from pydantic import BaseModel, Field, StrictBool, StrictFloat, StrictInt, field_validator, model_validator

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


class QueueItemIn(BaseModel):
    project_id: str
    kind: Literal["analysis", "proxy", "export"]
    target: str = Field(min_length=1, max_length=64)


class QueueBatchIn(BaseModel):
    """«Più gare…»: the pre-analyses still to do of these matches."""
    project_ids: list[str] = Field(min_length=1, max_length=200)


class QueueOrderIn(BaseModel):
    ids: list[str] = Field(max_length=1000)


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
    # Vertical and square formats (F6): centre of the window at each frame (0..1 across the frame), or one value.
    crop: list[float] = Field(default=[], max_length=200_000)
    # Layers at the size of the cut video (the banner).
    post: list[OverlayIn] = []

    @field_validator("crop")
    @classmethod
    def _crop_inside(cls, value: list[float]) -> list[float]:
        if any(not 0 <= c <= 1 for c in value):
            raise ValueError("La finestra di ritaglio deve stare nel fotogramma")
        return value


class OutputIn(BaseModel):
    width: int = Field(default=1920, ge=320, le=3840)
    height: int = Field(default=1080, ge=180, le=2160)
    fps: int = Field(default=25, ge=10, le=60)
    codec: Literal["h264", "hevc"] = "h264"
    quality: Literal["alta", "media", "leggera"] = "alta"
    audio: bool = True
    # Vertical (1080×1920, 720×1280) and square (1080×1080, 720×720) formats; 0 = the composition as it is.
    crop_width: int = Field(default=0, ge=0, le=2160)
    crop_height: int = Field(default=0, ge=0, le=3840)

    @model_validator(mode="after")
    def _crop_both(self) -> "OutputIn":
        if (self.crop_width > 0) != (self.crop_height > 0):
            raise ValueError("Formato del video non valido")
        if self.crop_width and self.crop_width / self.crop_height > self.width / self.height + 0.01:
            raise ValueError("Il formato ritagliato non può essere più largo del fotogramma")
        return self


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
    # A7: only these blocks (ids of claude.SECTIONS), for «Scrivi con Claude» on one comment; None = all.
    only: list[str] | None = Field(default=None, max_length=20)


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


class ReportTargetIn(BaseModel):
    """F10b: the freeze goes to a report as a key moment instead of a folder; R2: or as the picture of a clip."""
    report_id: str = Field(pattern=r"^[A-Za-z0-9]{1,40}$")
    moment: dict[str, Any] | None = None
    clip: str | None = Field(default=None, pattern=r"^[a-z0-9]{1,32}:[a-z0-9]{1,32}$")


class ClipNoteIn(BaseModel):
    """R2: the analyst's explanation of a clip of a montage."""
    key: str = Field(pattern=r"^[a-z0-9]{1,32}:[a-z0-9]{1,32}$")
    explanation: str = Field(default="", max_length=4000)
    lesson: str = Field(default="", max_length=2000)


class ExportIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    # "still" (F10a): one freeze frame written as a PNG.
    mode: Literal["sequence", "clips", "still"]
    folder: str = ""
    output: OutputIn = OutputIn()
    items: list[ExportItemIn] = Field(min_length=1, max_length=500)
    # PNG layers drawn by the interface, base64 encoded, keyed by file name.
    files: dict[str, str] = {}
    # Or a batch sent one by one to /export-layers.
    layers: str = ""
    # «Metti in coda» (F7): prepared now, rendered by the night queue.
    queue: bool = False
    report: ReportTargetIn | None = None

    @model_validator(mode="after")
    def _still_is_one_freeze(self) -> "ExportIn":
        if self.mode == "still" and (len(self.items) != 1 or self.items[0].kind != "freeze"):
            raise ValueError("Un'immagine si salva da un solo fermo immagine")
        if self.report is not None and self.mode != "still":
            raise ValueError("Nel report va solo un fermo immagine")
        return self
