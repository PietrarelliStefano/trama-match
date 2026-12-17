"""The link's routes (`/api/trama/…`) and its state on disk. Nothing here runs unless the analyst links."""

from __future__ import annotations

import html
import json
import secrets
import time
import uuid
import webbrowser
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import HTMLResponse

from .. import __version__
from . import contract
from .client import Endpoint, LinkError, TramaClient, Transport, pkce_pair, urllib_transport
from .store import TokenStore, default_token_store, read_json, write_json

OUTCOMES = contract.OUTCOMES
LOGIN_TTL_S = 600
# The web app of the suite, where a board made in Match opens; changeable in the settings.
DEFAULT_APP_URL = "https://tramafootball.app"
# Addresses the app had before (22/11 and 23/11/2026): a saved one is read as the current address.
OLD_APP_URLS = ("https://mind-gilt.vercel.app", "https://trama-football.vercel.app")
BOARD_MAX_BYTES = 512 * 1024


def app_url_of(settings: dict[str, Any]) -> str:
    """The web app of the suite: the saved address, or the default when none is saved or it is an old one."""
    saved = str(settings.get("app_url", "") or "").rstrip("/")
    return DEFAULT_APP_URL if not saved or saved in OLD_APP_URLS else saved


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class Link:
    """State of the link for one installation: settings, cached model, tag mapping, queue of sendings."""

    def __init__(self, home: Path, tokens: TokenStore | None, transport: Transport) -> None:
        self.dir = home / "trama"
        self.settings_path = home / "trama.json"
        self.tokens = tokens
        self.transport = transport
        self.pending: dict[str, tuple[str, float]] = {}  # state -> (verifier, created)
        self._client: TramaClient | None = None

    # ── settings ──
    @property
    def settings(self) -> dict[str, Any]:
        return read_json(self.settings_path)

    def save_settings(self, **changes: Any) -> dict[str, Any]:
        data = {**self.settings, **changes}
        write_json(self.settings_path, {k: v for k, v in data.items() if v not in (None, "")})
        self._client = None
        return self.settings

    @property
    def endpoint(self) -> Endpoint:
        s = self.settings
        return Endpoint(str(s.get("url", "")).rstrip("/"), str(s.get("key", "")))

    @property
    def linked(self) -> bool:
        return bool(self.tokens and self.endpoint.ok and self.tokens.get())

    def client(self) -> TramaClient:
        if not self.tokens:
            raise HTTPException(409, "Su questo computer manca il Portachiavi: il collegamento a Trama non si può fare.")
        if not self.endpoint.ok:
            raise HTTPException(409, "Prima inserisci l'indirizzo e la chiave pubblica di Trama.")
        if not self._client:
            self._client = TramaClient(self.endpoint, self.tokens, self.transport)
        return self._client

    # ── files ──
    def model(self) -> dict[str, Any]:
        return read_json(self.dir / "modello.json")

    def mapping(self) -> dict[str, Any]:
        return read_json(self.dir / "mappa.json")

    def sent(self) -> dict[str, Any]:
        return read_json(self.dir / "inviati.json")

    def queue(self) -> list[Path]:
        return sorted((self.dir / "coda").glob("*.json"))

    def client_id(self, project_id: str) -> str:
        ids = read_json(self.dir / "analisi.json")
        if project_id not in ids:
            ids[project_id] = str(uuid.uuid4())
            write_json(self.dir / "analisi.json", ids)
        return str(ids[project_id])

    def flush(self) -> dict[str, Any]:
        """Sends what is queued, oldest first; stops at the first network failure. Returns what happened."""
        done: list[str] = []
        failed: dict[str, str] = {}
        offline = False
        for path in self.queue():
            payload = read_json(path)
            try:
                result = self.client().rpc("submit_match_analysis", {"p_payload": payload})
            except LinkError as exc:
                if exc.offline or exc.status == 401:
                    offline = exc.offline
                    break
                failed[path.stem] = str(exc)
                path.unlink(missing_ok=True)  # the suite refused it: sending again would not help
                continue
            sent = self.sent()
            sent[path.stem] = {"sent_at": _now(), "result": result}
            write_json(self.dir / "inviati.json", sent)
            path.unlink(missing_ok=True)
            done.append(path.stem)
        return {"sent": done, "failed": failed, "queued": len(self.queue()), "offline": offline}


def register(
    app: FastAPI,
    home: Path,
    *,
    tokens: TokenStore | None = None,
    transport: Transport = urllib_transport,
) -> Link:
    link = Link(home, tokens if tokens is not None else default_token_store(), transport)

    def guard(call):
        try:
            return call()
        except LinkError as exc:
            raise HTTPException(503 if exc.offline else (exc.status if exc.status in (401, 403) else 502), str(exc)) from exc

    @app.get("/api/trama/status")
    def status() -> dict[str, Any]:
        s = link.settings
        model = link.model()
        return {
            "configured": link.endpoint.ok,
            "keychain": link.tokens is not None,
            "linked": link.linked,
            "url": s.get("url", ""),
            "app_url": app_url_of(s),
            "email": s.get("email", ""),
            "org_id": s.get("org_id", ""),
            "team_id": s.get("team_id", ""),
            "team_name": s.get("team_name", ""),
            "model_version": model.get("version", ""),
            "model_updated": model.get("downloaded_at", ""),
            "principles": len(model.get("principles", [])),
            "queued": len(link.queue()),
        }

    @app.put("/api/trama/settings")
    def put_settings(body: dict[str, Any]) -> dict[str, Any]:
        url = str(body.get("url", "")).strip().rstrip("/")
        key = str(body.get("key", "")).strip()
        if not url.startswith("https://") or len(url) > 200 or not key or len(key) > 400:
            raise HTTPException(422, "Servono l'indirizzo https di Trama e la sua chiave pubblica")
        app_url = str(body.get("app_url", "") or app_url_of(link.settings)).strip().rstrip("/")
        if not app_url.startswith("https://") or len(app_url) > 200:
            raise HTTPException(422, "L'indirizzo dell'app di Trama deve iniziare con https://")
        link.save_settings(url=url, key=key, app_url=app_url)
        return status()

    @app.post("/api/trama/board")
    def send_board(body: dict[str, Any], apri: bool = False) -> dict[str, str]:
        """«Da partita a lavagna» (R6): a board made from the tracks of an action, saved among the user's boards in
        Trama Board. Only positions in metres: no frames, no names (the interface never puts them in)."""
        if not link.linked:
            raise HTTPException(409, "Collega prima Trama Match all'account Trama (Prepara › Trama).")
        title = str(body.get("title", "")).strip()[:200] or "Dalla partita"
        doc = body.get("doc")
        if not isinstance(doc, dict) or doc.get("schema") != "board/2":
            raise HTTPException(422, "Lavagna non valida: serve il formato board/2.")
        if len(json.dumps(doc).encode("utf-8")) > BOARD_MAX_BYTES:
            raise HTTPException(422, "Lavagna troppo grande (al massimo 512 KB).")
        doc = {**doc, "title": title}
        rows = guard(lambda: link.client().insert("boards", {"title": title, "doc": doc, "schema": "board/2"}))
        board_id = str((rows[0] if isinstance(rows, list) and rows else rows or {}).get("id", ""))
        if not board_id:
            raise HTTPException(502, "Trama non ha restituito la lavagna.")
        url = f"{app_url_of(link.settings)}/#/b/{board_id}"
        if apri:
            webbrowser.open(url)
        return {"id": board_id, "url": url}

    @app.post("/api/trama/login")
    def login(request: Request, apri: bool = False) -> dict[str, str]:
        """Starts a sign-in; with `apri` the engine opens the system browser itself (the app's window cannot)."""
        client = link.client()
        verifier, challenge = pkce_pair()
        state = secrets.token_urlsafe(16)
        now = time.time()
        link.pending = {k: v for k, v in link.pending.items() if now - v[1] < LOGIN_TTL_S}
        link.pending[state] = (verifier, now)
        redirect = f"{str(request.base_url).rstrip('/')}/api/trama/callback?stato={state}"
        url = client.authorize_url(redirect, challenge)
        if apri:
            webbrowser.open(url)
        return {"url": url}

    @app.get("/api/trama/callback", response_class=HTMLResponse)
    def callback(code: str = "", stato: str = "") -> HTMLResponse:
        def page(title: str, text: str, code_: int = 200) -> HTMLResponse:
            body = (
                "<!doctype html><meta charset='utf-8'><title>Trama Match</title>"
                "<body style='font-family:system-ui;max-width:32rem;margin:15vh auto;padding:0 1rem'>"
                f"<h1>{html.escape(title)}</h1><p>{html.escape(text)}</p></body>"
            )
            return HTMLResponse(body, status_code=code_)

        pending = link.pending.pop(stato, None)
        if not code or not pending or time.time() - pending[1] > LOGIN_TTL_S:
            return page("Collegamento non riuscito", "La richiesta è scaduta: torna a Trama Match e riprova.", 400)
        try:
            user = link.client().exchange(code, pending[0])
        except LinkError as exc:
            return page("Collegamento non riuscito", str(exc), 502)
        link.save_settings(email=user.get("email") or "")
        return page("Trama Match è collegato", "Puoi chiudere questa pagina e tornare a Trama Match.")

    @app.post("/api/trama/logout")
    def logout() -> dict[str, Any]:
        if link.tokens:
            link.tokens.set(None)
        link._client = None
        s = link.settings
        write_json(link.settings_path, {k: s[k] for k in ("url", "key") if k in s})
        return status()

    @app.get("/api/trama/teams")
    def teams() -> list[dict[str, Any]]:
        """Teams the account can see, to choose where the analyses go."""
        orgs = guard(lambda: link.client().rpc("match_teams", {}))
        return orgs if isinstance(orgs, list) else []

    @app.put("/api/trama/team")
    def put_team(body: dict[str, Any]) -> dict[str, Any]:
        team_id, org_id = str(body.get("team_id", "")), str(body.get("org_id", ""))
        if not contract.UUID.match(team_id) or not contract.UUID.match(org_id):
            raise HTTPException(422, "Squadra non valida")
        link.save_settings(team_id=team_id, org_id=org_id, team_name=str(body.get("team_name", ""))[:120])
        refresh_model()
        return status()

    def refresh_model() -> dict[str, Any]:
        org = link.settings.get("org_id")
        if not org:
            raise HTTPException(409, "Prima scegli la squadra di Trama.")
        model = guard(lambda: link.client().rpc("match_model", {"p_org": org}))
        if not isinstance(model, dict) or model.get("schema") != "match-model/1":
            raise HTTPException(502, "Trama ha risposto con un modello di gioco non valido.")
        write_json(link.dir / "modello.json", {**model, "downloaded_at": _now()})
        return link.model()

    @app.get("/api/trama/model")
    def get_model(refresh: bool = False) -> dict[str, Any]:
        """The cached game model (works offline); `refresh` downloads it again when linked."""
        if refresh and link.linked:
            try:
                return refresh_model()
            except HTTPException as exc:
                if exc.status_code != 503 or not link.model():
                    raise
        return link.model()

    @app.get("/api/trama/mapping")
    def get_mapping() -> dict[str, Any]:
        return link.mapping()

    @app.put("/api/trama/mapping")
    def put_mapping(body: dict[str, Any]) -> dict[str, Any]:
        """Tag of Match → principle and usual outcome. Kept here and, when linked, in the suite too."""
        if len(body) > 500:
            raise HTTPException(422, "Troppe voci nella mappatura")
        clean: dict[str, Any] = {}
        for tag, row in body.items():
            if not isinstance(row, dict) or not contract.UUID.match(str(row.get("principle_id", ""))):
                raise HTTPException(422, "Mappatura non valida")
            if row.get("outcome") not in OUTCOMES:
                raise HTTPException(422, "Esito non valido nella mappatura")
            clean[str(tag)[:120]] = {"principle_id": row["principle_id"], "outcome": row["outcome"]}
        write_json(link.dir / "mappa.json", clean)
        org = link.settings.get("org_id")
        synced = False
        if link.linked and org:
            rows = [
                {"match_tag": tag, "principle_id": r["principle_id"], "default_outcome": r["outcome"]}
                for tag, r in clean.items()
            ]
            try:
                link.client().rpc("upsert_tag_mapping", {"p_org": org, "p_rows": rows})
                synced = True
            except LinkError:
                synced = False
        return {"mapping": clean, "synced": synced}

    @app.get("/api/trama/suggest-event")
    def suggest_event(played_on: str, opponent: str = "") -> list[dict[str, Any]]:
        team = link.settings.get("team_id")
        if not link.linked or not team:
            return []
        try:
            rows = link.client().rpc(
                "suggest_match_event", {"p_team": team, "p_played_on": played_on, "p_opponent": opponent}
            )
        except LinkError:
            return []
        return rows if isinstance(rows, list) else []

    @app.get("/api/trama/sent/{project_id}")
    def sent_state(project_id: str) -> dict[str, Any]:
        client_id = read_json(link.dir / "analisi.json").get(project_id)
        if not client_id:
            return {"state": "never"}
        if (link.dir / "coda" / f"{client_id}.json").exists():
            return {"state": "queued"}
        entry = link.sent().get(client_id)
        return {"state": "sent", **entry} if entry else {"state": "never"}

    @app.post("/api/trama/send")
    def send(body: dict[str, Any]) -> dict[str, Any]:
        """Queues the summary of a match and tries to send it. Offline it stays queued for the next time."""
        team = link.settings.get("team_id")
        if not link.linked or not team:
            raise HTTPException(409, "Trama Match non è collegato a Trama, o manca la squadra.")
        project_id = str(body.get("project_id", ""))
        summary = body.get("summary")
        if not project_id or not isinstance(summary, dict):
            raise HTTPException(422, "Riepilogo mancante")
        client_id = link.client_id(project_id)
        try:
            payload = contract.validate(
                {**summary, "schema": "match-analysis/1", "client_id": client_id, "team_id": team, "app_version": __version__}
            )
        except contract.BadSummary as exc:
            raise HTTPException(422, str(exc)) from exc
        write_json(link.dir / "coda" / f"{client_id}.json", payload)
        outcome = link.flush()
        if client_id in outcome["failed"]:
            raise HTTPException(502, outcome["failed"][client_id])
        entry = link.sent().get(client_id) if client_id in outcome["sent"] else None
        return {"state": "sent" if entry else "queued", **(entry or {}), "queued": outcome["queued"]}

    @app.post("/api/trama/flush")
    def flush() -> dict[str, Any]:
        if not link.linked:
            return {"sent": [], "failed": {}, "queued": len(link.queue()), "offline": False}
        return link.flush()

    return link
