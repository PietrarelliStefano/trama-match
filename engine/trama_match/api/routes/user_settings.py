"""User settings kept in the data folder: code window, ranking weights, Sportscode codes, Claude key."""

from __future__ import annotations

import json
from typing import Any

from fastapi import FastAPI, HTTPException

from ... import claude
from ..context import Context
from ..models import ClaudeKeyIn


def register(app: FastAPI, ctx: Context) -> None:
    settings = ctx.settings

    # -- user settings -----------------------------------------------------
    codebook_path = settings.home / "pulsantiera.json"

    @app.get("/api/settings/codebook")
    def get_codebook() -> dict[str, Any]:
        """User customisations of the default code window (empty = defaults)."""
        try:
            return json.loads(codebook_path.read_text(encoding="utf-8"))
        except (FileNotFoundError, json.JSONDecodeError):
            return {}

    @app.put("/api/settings/codebook")
    def put_codebook(body: dict[str, Any]) -> dict[str, Any]:
        codebook_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = codebook_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(body, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(codebook_path)
        return body

    # The weights of the order of importance of imported tags (and the model learned from the analyst's choices):
    # one file per installation, only what differs from the defaults.
    ranking_path = settings.home / "classifica.json"

    @app.get("/api/settings/ranking")
    def get_ranking_settings() -> dict[str, Any]:
        """The installation's own weights for the ranking (empty = the defaults, which the interface knows)."""
        try:
            data = json.loads(ranking_path.read_text(encoding="utf-8"))
        except (FileNotFoundError, json.JSONDecodeError):
            return {}
        return data if isinstance(data, dict) else {}

    @app.put("/api/settings/ranking")
    def put_ranking_settings(body: dict[str, Any]) -> dict[str, Any]:
        if len(body) > 60 or not all(isinstance(v, (int, float, bool)) for v in body.values()):
            raise HTTPException(422, "Pesi non validi: servono solo numeri e interruttori")
        ranking_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = ranking_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(body, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(ranking_path)
        return body

    sportscode_path = settings.home / "sportscode.json"

    @app.get("/api/settings/sportscode")
    def get_sportscode_map() -> dict[str, Any]:
        try:
            data = json.loads(sportscode_path.read_text(encoding="utf-8"))
        except (FileNotFoundError, json.JSONDecodeError):
            return {}
        return data if isinstance(data, dict) else {}

    @app.put("/api/settings/sportscode")
    def put_sportscode_map(body: dict[str, Any]) -> dict[str, Any]:
        def flat(v: Any) -> bool:
            return isinstance(v, dict) and len(v) <= 4 and all(
                isinstance(k, str) and isinstance(x, (str, bool)) and (not isinstance(x, str) or len(x) <= 100) for k, x in v.items())

        def table(v: Any) -> bool:
            return isinstance(v, dict) and len(v) <= 5000 and all(isinstance(k, str) and len(k) <= 200 and flat(x) for k, x in v.items())

        # codes: code → target; labels / sides: the same shape for the files whose phases are labels; options: flat.
        valid = all(table(body.get(k, {})) for k in ("codes", "labels", "sides")) and flat(body.get("options", {}))
        if not valid or set(body) - {"codes", "labels", "sides", "options"}:
            raise HTTPException(422, "Abbinamenti non validi")
        sportscode_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = sportscode_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(body, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(sportscode_path)
        return body

    @app.get("/api/settings/claude")
    def claude_status() -> dict[str, Any]:
        return claude.key_status(settings.home)

    @app.put("/api/settings/claude")
    def claude_set_key(body: ClaudeKeyIn) -> dict[str, Any]:
        claude.set_key(settings.home, body.api_key)
        return claude.key_status(settings.home)

    @app.delete("/api/settings/claude")
    def claude_remove_key() -> dict[str, Any]:
        claude.set_key(settings.home, None)
        return claude.key_status(settings.home)
