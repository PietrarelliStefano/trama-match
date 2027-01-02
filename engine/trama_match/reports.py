"""Team reports: one JSON document per report in $TRAMA_MATCH_HOME/report/<id>/.

A report spans several matches (several projects), so it lives outside the
project folders. The interface owns the document's shape; the engine stores
it whole and keeps the generated PDF next to it. Documents written before the
team report on the analyst's model (version 1: at most 3 pages) are completed
on reading (`normalize`), so they still open; the interface does the same.
"""

from __future__ import annotations

import base64
import hashlib
import json
import re
import secrets
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


VERSION = 2
SECTIONS = ("rosa", "overview", "numeri", "dati", "formazioni", "inattive", "clip", "momenti")

# Key moments (F10b): pictures kept next to report.json, flat in the folder (`delete` does not recurse).
MAX_MOMENTS = 12
MAX_FILE_BYTES = 4 * 1024 * 1024
MOMENT_ID = re.compile(r"[a-z0-9]{1,24}")
MOMENT_FILE = re.compile(r"moment-([a-z0-9]{1,24})-(fermo|campo)\.jpg")
_JPEG = b"\xff\xd8\xff"

# R2, the clips of a montage explained in the report: a clip is «<sequence id>:<item id>» (the first item of its
# banner number), its picture «clip-<12 hex>.jpg». Texts and pictures change only through their own routes.
CLIP_KEY = re.compile(r"[a-z0-9]{1,32}:[a-z0-9]{1,32}")
CLIP_FILE = re.compile(r"clip-[0-9a-f]{12}\.jpg")
REPORT_FILE = re.compile(f"(?:{MOMENT_FILE.pattern})|(?:{CLIP_FILE.pattern})")
MAX_CLIP_LINKS = 6
MAX_CLIPS = 200
_CLIP_TEXTS = (("explanation", 4000), ("lesson", 2000))
_TEXT_FIELDS = (("project_id", 64), ("video_id", 64), ("match", 200), ("date", 20), ("minute", 12), ("title", 120),
                ("observation", 2000), ("implication", 1000))


def clip_file(key: str) -> str:
    return f"clip-{hashlib.sha1(key.encode()).hexdigest()[:12]}.jpg"


def _clip_links(raw: Any) -> list[dict[str, str]]:
    out, seen = [], set()
    for item in raw if isinstance(raw, list) else []:
        if not isinstance(item, dict):
            continue
        pid, sid = item.get("project_id"), item.get("sequence_id")
        if isinstance(pid, str) and isinstance(sid, str) and pid.isalnum() and sid.isalnum() and len(pid) <= 64 and len(sid) <= 64 and (pid, sid) not in seen:
            seen.add((pid, sid))
            out.append({"project_id": pid, "sequence_id": sid})
    return out[:MAX_CLIP_LINKS]


def _clip_notes(raw: Any) -> dict[str, dict[str, str]]:
    out: dict[str, dict[str, str]] = {}
    for key, note in (raw.items() if isinstance(raw, dict) else []):
        if not isinstance(key, str) or not CLIP_KEY.fullmatch(key) or not isinstance(note, dict) or len(out) >= MAX_CLIPS:
            continue
        texts = {k: (note.get(k) or "")[:limit] if isinstance(note.get(k), str) else "" for k, limit in _CLIP_TEXTS}
        if any(v.strip() for v in texts.values()):
            out[key] = texts
    return out


def _clip_images(raw: Any) -> dict[str, str]:
    return {k: v for k, v in (raw.items() if isinstance(raw, dict) else [])
            if isinstance(k, str) and CLIP_KEY.fullmatch(k) and v == clip_file(k)}


class ReportFileError(ValueError):
    """A picture or a moment refused, in Italian for the analyst."""


def _moment(raw: Any) -> dict[str, Any] | None:
    """One key moment with every field, or None if it cannot be one (no id, no picture of its own)."""
    if not isinstance(raw, dict) or not isinstance(raw.get("id"), str) or not MOMENT_ID.fullmatch(raw["id"]):
        return None
    mid = raw["id"]
    out: dict[str, Any] = {"id": mid}
    for key, limit in _TEXT_FIELDS:
        value = raw.get(key)
        out[key] = value[:limit] if isinstance(value, str) else ""
    t = raw.get("t")
    out["t"] = float(t) if isinstance(t, (int, float)) and not isinstance(t, bool) else 0.0
    score = raw.get("score")
    out["score"] = score[:12] if isinstance(score, str) and score else None
    if raw.get("still") != f"moment-{mid}-fermo.jpg":
        return None
    out["still"] = raw["still"]
    out["field"] = raw["field"] if raw.get("field") == f"moment-{mid}-campo.jpg" else None
    return out


def _moments(raw: Any) -> list[dict[str, Any]]:
    seen: set[str] = set()
    out = []
    for item in raw if isinstance(raw, list) else []:
        moment = _moment(item)
        if moment and moment["id"] not in seen:
            seen.add(moment["id"])
            out.append(moment)
    return out[:MAX_MOMENTS]


def normalize(doc: dict[str, Any]) -> dict[str, Any]:
    """The document with every field of the current version (old reports gain empty editable parts)."""
    out = dict(doc)
    # Name and team are always text: one report without them used to take the whole Report page down (A0).
    for key in ("name", "team"):
        out[key] = out[key] if isinstance(out.get(key), str) else ""
    for key, value in (("matches", []), ("warnings", []), ("sources", []), ("notes", ""), ("summary", None),
                       ("summary_at", None), ("squad", []), ("next", None), ("comments", {}), ("set_pieces", None)):
        if value is None:
            out.setdefault(key, None)
        elif not isinstance(out.get(key), type(value)):
            out[key] = value
    cover = out.get("cover") if isinstance(out.get("cover"), dict) else {}
    out["cover"] = {"season": "", "coach": "", "color": "", **cover}
    overview = out.get("overview") if isinstance(out.get("overview"), dict) else {}
    out["overview"] = {"formation": "", "slots": None, "injured": "", "suspended": "", "doubts": "", **overview}
    out["moments"] = _moments(out.get("moments"))
    out["clip_links"] = _clip_links(out.get("clip_links"))
    out["clip_notes"] = _clip_notes(out.get("clip_notes"))
    out["clip_images"] = _clip_images(out.get("clip_images"))
    # R1 «Solo dati sicuri»: on unless the analyst turned it off.
    out["safe_only"] = out.get("safe_only") is not False
    sections = out.get("sections") if isinstance(out.get("sections"), dict) else {}
    out["sections"] = {k: bool(sections.get(k, True)) for k in SECTIONS}
    # The written summary of version 1 becomes the comments of the blocks it spoke about.
    summary = out.get("summary")
    if (out.get("version") or 1) < VERSION and isinstance(summary, dict) and not out["comments"]:
        moved = {"costruzione": summary.get("fase_possesso"), "recuperi": summary.get("transizioni"),
                 "progressione_concessa": summary.get("fase_non_possesso"), "inattive_favore": summary.get("palle_inattive")}
        out["comments"] = {k: v for k, v in moved.items() if isinstance(v, str) and v}
    out["version"] = VERSION
    return out


class ReportStore:
    def __init__(self, home: Path):
        self.root = home / "report"

    def _dir(self, report_id: str) -> Path:
        if not report_id.isalnum():
            raise KeyError(report_id)
        return self.root / report_id

    def _file(self, report_id: str) -> Path:
        return self._dir(report_id) / "report.json"

    def list(self) -> list[dict[str, Any]]:
        out = []
        if self.root.is_dir():
            for f in self.root.glob("*/report.json"):
                try:
                    doc = json.loads(f.read_text(encoding="utf-8"))
                except json.JSONDecodeError:
                    continue
                if not isinstance(doc, dict):
                    continue
                item = {k: doc.get(k) for k in ("id", "name", "team", "updated_at", "created_at")}
                # Files written before `normalize` gave them a value: the list still says text.
                for key in ("name", "team"):
                    item[key] = item[key] if isinstance(item[key], str) else ""
                # What tells two reports of the same team apart in the list: the match they prepare, how much is in.
                nxt = doc.get("next") if isinstance(doc.get("next"), dict) else None
                item["next"] = {k: nxt.get(k) for k in ("home", "away", "date", "matchday")} if nxt else None
                item["matches"] = len(doc.get("matches") or []) if isinstance(doc.get("matches"), list) else 0
                out.append(item)
        return sorted(out, key=lambda d: d.get("updated_at") or "", reverse=True)

    def get(self, report_id: str) -> dict[str, Any]:
        try:
            return normalize(json.loads(self._file(report_id).read_text(encoding="utf-8")))
        except FileNotFoundError as exc:
            raise KeyError(report_id) from exc

    def save(self, report_id: str | None, doc: dict[str, Any], files: dict[str, bytes] | None = None) -> dict[str, Any]:
        """
        Writes the document. Key moments come in only through `add_moment` (or, for a new report, with their
        pictures in `files`: an imported match) and go out only through `remove_moment`: a save from a page that
        had not seen a moment just added keeps it, and one that still had a moment just taken out does not bring it back.
        """
        now = datetime.now(timezone.utc).isoformat(timespec="seconds")
        if report_id is None:
            report_id = secrets.token_hex(6)
            doc["created_at"] = now
            stored: list[dict[str, Any]] = []
            before = None
        else:
            before = self.get(report_id)
            doc["created_at"] = before.get("created_at", now)
            stored = before["moments"]
        doc = normalize(doc)
        if before is not None:
            # R2: the explanations and pictures of the clips change only through their routes (the Montaggio writes
            # them too): a save from a page that had an older copy does not undo them.
            doc["clip_notes"], doc["clip_images"] = before["clip_notes"], before["clip_images"]
        else:
            # A new report keeps only the pictures that come with it (an imported match).
            doc["clip_images"] = {k: v for k, v in doc["clip_images"].items() if v in (files or {})}
        if files is not None and not stored:
            for name, data in files.items():
                self._check_file(name, data)
            doc["moments"] = [m for m in doc["moments"] if m["still"] in files]
            files = {n: d for n, d in files.items() if MOMENT_FILE.fullmatch(n) or n in doc["clip_images"].values()}
            self._dir(report_id).mkdir(parents=True, exist_ok=True)
            for name, data in files.items():
                (self._dir(report_id) / name).write_bytes(data)
            for m in doc["moments"]:
                if m["field"] and m["field"] not in files:
                    m["field"] = None
        else:
            doc["moments"] = _merge_moments(stored, doc["moments"])
        doc["id"] = report_id
        doc["updated_at"] = now
        path = self._file(report_id)
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(doc, ensure_ascii=False, indent=1), encoding="utf-8")
        tmp.replace(path)
        return doc

    def delete(self, report_id: str) -> None:
        folder = self._dir(report_id)
        if not folder.is_dir():
            raise KeyError(report_id)
        for f in folder.iterdir():
            f.unlink()
        folder.rmdir()

    # -- key moments (F10b) ---------------------------------------------------------------------

    @staticmethod
    def _check_file(name: str, data: bytes) -> None:
        if not REPORT_FILE.fullmatch(name):
            raise ReportFileError("Nome di immagine non ammesso")
        if not data.startswith(_JPEG):
            raise ReportFileError("L'immagine deve essere un JPEG")
        if len(data) > MAX_FILE_BYTES:
            raise ReportFileError("Immagine troppo grande (al massimo 4 MB)")

    def file_path(self, report_id: str, name: str) -> Path:
        """Where a picture of a key moment or a clip is; only the names they can have, so never outside the folder."""
        if not REPORT_FILE.fullmatch(name):
            raise KeyError(name)
        self.get(report_id)
        return self._dir(report_id) / name

    def put_file(self, report_id: str, name: str, data: bytes) -> None:
        if not MOMENT_FILE.fullmatch(name):
            raise ReportFileError("Nome di immagine non ammesso")
        self._check_file(name, data)
        doc = self.get(report_id)
        mid = MOMENT_FILE.fullmatch(name)[1]
        if len(doc["moments"]) >= MAX_MOMENTS and all(m["id"] != mid for m in doc["moments"]):
            raise ReportFileError(f"Il report ha già {MAX_MOMENTS} momenti chiave: togline uno prima")
        path = self._dir(report_id) / name
        tmp = path.with_name(path.name + ".tmp")
        tmp.write_bytes(data)
        tmp.replace(path)

    def add_moment(self, report_id: str, raw: dict[str, Any]) -> dict[str, Any]:
        """Appends a moment whose pictures are already in the folder; returns the document."""
        doc = self.get(report_id)
        moment = _moment(raw)
        if moment is None:
            raise ReportFileError("Momento non valido")
        if any(m["id"] == moment["id"] for m in doc["moments"]):
            raise ReportFileError("Questo momento è già nel report")
        if len(doc["moments"]) >= MAX_MOMENTS:
            raise ReportFileError(f"Il report ha già {MAX_MOMENTS} momenti chiave: togline uno prima")
        folder = self._dir(report_id)
        if not (folder / moment["still"]).is_file():
            raise ReportFileError("Manca l'immagine del fermo: riprova")
        if moment["field"] and not (folder / moment["field"]).is_file():
            moment["field"] = None
        # In match (date) and time order: before the first one that comes later. Moved by hand, they stay as they are.
        later = next((k for k, m in enumerate(doc["moments"]) if (m["date"], m["t"]) > (moment["date"], moment["t"])), len(doc["moments"]))
        moments = [*doc["moments"][:later], moment, *doc["moments"][later:]]
        self._write(report_id, {**doc, "moments": moments})
        return self.get(report_id)

    def remove_moment(self, report_id: str, moment_id: str) -> dict[str, Any]:
        """Takes a moment out of the report, with its pictures."""
        doc = self.get(report_id)
        if not MOMENT_ID.fullmatch(moment_id) or all(m["id"] != moment_id for m in doc["moments"]):
            raise KeyError(moment_id)
        self._write(report_id, {**doc, "moments": [m for m in doc["moments"] if m["id"] != moment_id]})
        for kind in ("fermo", "campo"):
            (self._dir(report_id) / f"moment-{moment_id}-{kind}.jpg").unlink(missing_ok=True)
        return self.get(report_id)

    def drop_file(self, report_id: str, name: str) -> None:
        """A picture sent for a moment that then did not go in."""
        if MOMENT_FILE.fullmatch(name):
            (self._dir(report_id) / name).unlink(missing_ok=True)

    # -- clips of a montage (R2) -----------------------------------------------------------------

    def set_clip_note(self, report_id: str, key: str, explanation: str, lesson: str) -> dict[str, Any]:
        """The analyst's explanation of a clip; both texts empty takes it out."""
        if not CLIP_KEY.fullmatch(key):
            raise ReportFileError("Clip non valida")
        doc = self.get(report_id)
        notes = dict(doc["clip_notes"])
        notes[key] = {"explanation": explanation, "lesson": lesson}
        notes = _clip_notes(notes)
        if key not in notes:
            notes.pop(key, None)
        if len(notes) > len(doc["clip_notes"]) and len(notes) > MAX_CLIPS:
            raise ReportFileError(f"Il report ha già {MAX_CLIPS} clip spiegate")
        self._write(report_id, {**doc, "clip_notes": notes})
        return self.get(report_id)

    def set_clip_image(self, report_id: str, key: str, data: bytes) -> dict[str, Any]:
        """The picture of a clip (a frame of the video, with its graphics), in place of the one it had."""
        if not CLIP_KEY.fullmatch(key):
            raise ReportFileError("Clip non valida")
        name = clip_file(key)
        self._check_file(name, data)
        doc = self.get(report_id)
        path = self._dir(report_id) / name
        tmp = path.with_name(path.name + ".tmp")
        tmp.write_bytes(data)
        tmp.replace(path)
        self._write(report_id, {**doc, "clip_images": {**doc["clip_images"], key: name}})
        return self.get(report_id)

    def remove_clip(self, report_id: str, key: str) -> dict[str, Any]:
        """Forgets a clip: its explanation and its picture."""
        if not CLIP_KEY.fullmatch(key):
            raise KeyError(key)
        doc = self.get(report_id)
        if key not in doc["clip_notes"] and key not in doc["clip_images"]:
            raise KeyError(key)
        self._write(report_id, {**doc, "clip_notes": {k: v for k, v in doc["clip_notes"].items() if k != key},
                                "clip_images": {k: v for k, v in doc["clip_images"].items() if k != key}})
        (self._dir(report_id) / clip_file(key)).unlink(missing_ok=True)
        return self.get(report_id)

    def moment_files(self, report_id: str) -> list[Path]:
        """The pictures of the report's moments and clips that are on disk (export of a match, F8)."""
        doc = self.get(report_id)
        names = [n for m in doc["moments"] for n in (m["still"], m["field"]) if n] + list(doc["clip_images"].values())
        return [self._dir(report_id) / n for n in names if (self._dir(report_id) / n).is_file()]

    def _write(self, report_id: str, doc: dict[str, Any]) -> None:
        doc = {**doc, "updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
        path = self._file(report_id)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(doc, ensure_ascii=False, indent=1), encoding="utf-8")
        tmp.replace(path)

    def folder(self, report_id: str) -> Path:
        return self._dir(report_id)

    def pdf_path(self, report_id: str) -> Path:
        return self._dir(report_id) / "report.pdf"

    def preview_path(self, report_id: str) -> Path:
        """The PDF behind the preview pages (kept apart from the exported one)."""
        return self._dir(report_id) / "preview.pdf"


def _merge_moments(stored: list[dict[str, Any]], incoming: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """The moments after a save: the texts and the order the page sent, for the moments the engine has; the ones the
    page has not seen yet stay, at the end. The pictures are always the engine's."""
    have = {m["id"]: m for m in stored}
    out = [{**m, "still": have[m["id"]]["still"], "field": have[m["id"]]["field"]} for m in incoming if m["id"] in have]
    sent = {m["id"] for m in out}
    return out + [m for m in stored if m["id"] not in sent]


def resolve_files(blocks: Any, folder: Path) -> Any:
    """The PDF's blocks with every {"report_file": name} read from the report's folder as the picture's data URL
    (only names a moment can have; a picture that is not there is left out, the PDF then has no empty frame)."""
    if isinstance(blocks, list):
        return [resolve_files(b, folder) for b in blocks]
    if not isinstance(blocks, dict):
        return blocks
    out = {k: resolve_files(v, folder) for k, v in blocks.items()}
    name = out.pop("report_file", None)
    if name is not None:
        if not isinstance(name, str) or not REPORT_FILE.fullmatch(name):
            raise ReportFileError("Nome di immagine non ammesso")
        path = folder / name
        out["src"] = f"data:image/jpeg;base64,{base64.b64encode(path.read_bytes()).decode()}" if path.is_file() else ""
    return out
