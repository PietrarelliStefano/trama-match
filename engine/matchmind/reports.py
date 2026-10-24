"""Opponent reports: one JSON document per report in $MATCHMIND_HOME/report/<id>/.

A report spans several matches (several projects), so it lives outside the
project folders. The interface owns the document's shape; the engine stores
it whole and keeps the generated PDF next to it.
"""

from __future__ import annotations

import json
import secrets
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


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
                out.append({k: doc.get(k) for k in ("id", "name", "team", "updated_at", "created_at")})
        return sorted(out, key=lambda d: d.get("updated_at") or "", reverse=True)

    def get(self, report_id: str) -> dict[str, Any]:
        try:
            return json.loads(self._file(report_id).read_text(encoding="utf-8"))
        except FileNotFoundError as exc:
            raise KeyError(report_id) from exc

    def save(self, report_id: str | None, doc: dict[str, Any]) -> dict[str, Any]:
        now = datetime.now(timezone.utc).isoformat(timespec="seconds")
        if report_id is None:
            report_id = secrets.token_hex(6)
            doc["created_at"] = now
        else:
            doc["created_at"] = self.get(report_id).get("created_at", now)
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
