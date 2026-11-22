"""`match-analysis/1` on the engine's side: the same rules as `vendor/trama/match-analysis-1.schema.json`
(generated from `@trama/contracts`). Only counts by principle and outcome: any other field is refused, so a
summary can never carry names, frames or tracks. A test keeps this file aligned with the vendored schema."""

from __future__ import annotations

import re
from typing import Any

UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
OUTCOMES = ("positive", "negative", "neutral")
FIELDS = (
    "schema", "client_id", "team_id", "event_id", "opponent", "played_on", "competition",
    "score_for", "score_against", "analyzed_minutes", "app_version", "findings",
)  # fmt: skip
FINDING_FIELDS = ("principle_id", "outcome", "clip_count", "total_seconds", "minutes")


class BadSummary(ValueError):
    pass


def _int(value: Any, low: int, high: int, name: str, *, nullable: bool = False) -> int | None:
    if value is None and nullable:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or not low <= value <= high:
        raise BadSummary(f"{name} non valido")
    return value


def _uuid(value: Any, name: str, *, nullable: bool = False) -> str | None:
    if value is None and nullable:
        return None
    if not isinstance(value, str) or not UUID.match(value):
        raise BadSummary(f"{name} non valido")
    return value


def validate(payload: Any) -> dict[str, Any]:
    """The payload, checked field by field; raises BadSummary with what is wrong."""
    if not isinstance(payload, dict) or payload.get("schema") != "match-analysis/1":
        raise BadSummary("Il riepilogo non è nel formato match-analysis/1")
    extra = set(payload) - set(FIELDS)
    if extra:
        raise BadSummary(f"Campi non ammessi nel riepilogo: {', '.join(sorted(extra))}")
    missing = set(FIELDS) - set(payload)
    if missing:
        raise BadSummary(f"Campi mancanti nel riepilogo: {', '.join(sorted(missing))}")
    opponent = payload["opponent"]
    if not isinstance(opponent, str) or not 1 <= len(opponent.strip()) <= 120:
        raise BadSummary("Avversario non valido")
    if not isinstance(payload["played_on"], str) or not DATE.match(payload["played_on"]):
        raise BadSummary("Data della partita non valida")
    competition = payload["competition"]
    if competition is not None and (not isinstance(competition, str) or len(competition) > 120):
        raise BadSummary("Competizione non valida")
    app_version = payload["app_version"]
    if not isinstance(app_version, str) or not 1 <= len(app_version) <= 40:
        raise BadSummary("Versione non valida")
    findings = payload["findings"]
    if not isinstance(findings, list) or len(findings) > 600:
        raise BadSummary("Risultati non validi")
    clean_findings = []
    for finding in findings:
        if not isinstance(finding, dict) or set(finding) != set(FINDING_FIELDS):
            raise BadSummary("Un risultato ha campi non ammessi o mancanti")
        if finding["outcome"] not in OUTCOMES:
            raise BadSummary("Esito non valido")
        minutes = finding["minutes"]
        if not isinstance(minutes, list) or len(minutes) > 200:
            raise BadSummary("Minuti non validi")
        clean_findings.append(
            {
                "principle_id": _uuid(finding["principle_id"], "Principio"),
                "outcome": finding["outcome"],
                "clip_count": _int(finding["clip_count"], 0, 999, "Numero di clip"),
                "total_seconds": _int(finding["total_seconds"], 0, 36000, "Secondi"),
                "minutes": [_int(m, 0, 150, "Minuto") for m in minutes],
            }
        )
    return {
        "schema": "match-analysis/1",
        "client_id": _uuid(payload["client_id"], "Analisi"),
        "team_id": _uuid(payload["team_id"], "Squadra"),
        "event_id": _uuid(payload["event_id"], "Partita", nullable=True),
        "opponent": opponent.strip(),
        "played_on": payload["played_on"],
        "competition": competition,
        "score_for": _int(payload["score_for"], 0, 99, "Gol fatti", nullable=True),
        "score_against": _int(payload["score_against"], 0, 99, "Gol subiti", nullable=True),
        "analyzed_minutes": _int(payload["analyzed_minutes"], 1, 150, "Minuti analizzati"),
        "app_version": app_version,
        "findings": clean_findings,
    }
