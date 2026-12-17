"""Team reports: one JSON document per report in $TRAMA_MATCH_HOME/report/<id>/.

A report spans several matches (several projects), so it lives outside the
project folders. The interface owns the document's shape; the engine stores
it whole and keeps the generated PDF next to it. Documents written before the
team report on the analyst's model (version 1: at most 3 pages) are completed
on reading (`normalize`), so they still open; the interface does the same.
"""

from __future__ import annotations

import json
import secrets
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


VERSION = 2
SECTIONS = ("rosa", "overview", "dati", "formazioni", "inattive")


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

    def save(self, report_id: str | None, doc: dict[str, Any]) -> dict[str, Any]:
        now = datetime.now(timezone.utc).isoformat(timespec="seconds")
        if report_id is None:
            report_id = secrets.token_hex(6)
            doc["created_at"] = now
        else:
            doc["created_at"] = self.get(report_id).get("created_at", now)
        doc = normalize(doc)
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

    def pdf_path(self, report_id: str) -> Path:
        return self._dir(report_id) / "report.pdf"

    def preview_path(self, report_id: str) -> Path:
        """The PDF behind the preview pages (kept apart from the exported one)."""
        return self._dir(report_id) / "preview.pdf"
