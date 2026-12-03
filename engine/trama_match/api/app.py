"""HTTP API used by the Trama Match interface (localhost only)."""

from __future__ import annotations

from contextlib import asynccontextmanager
from typing import Any
from urllib.parse import urlsplit

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from .. import __version__, media, phase_profiles, trama_link
from ..config import Settings, env, load_settings
from ..jobs import JobRunner
from ..reports import ReportStore
from ..store import NotFound, ProjectStore
from .context import Context
from .models import *  # noqa: F401,F403  (the bodies stay importable from here)
from .routes import analysis, editor, exports, external, match_data, night_queue, projects, reports, user_settings, videos
from .routes.exports import default_export_folder, export_folder_problem  # noqa: F401  (used by the tests)


class AppFiles(StaticFiles):
    """The page must never come from a cache, or an update stays invisible: the Mac window
    keeps old copies without asking. Assets have the content hash in their name."""

    async def get_response(self, path: str, scope: Any) -> Any:
        response = await super().get_response(path, scope)
        if not path.startswith("assets/"):
            response.headers["Cache-Control"] = "no-cache"
        return response


# Names the engine answers to. A web page open in the browser could otherwise reach it through DNS rebinding
# (a name of its own that resolves to 127.0.0.1) and read files and videos or delete matches.
# "testserver" is the name the test client uses.
LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1", "testserver"}


def allowed_hosts(settings: Settings) -> set[str]:
    hosts = set(LOCAL_HOSTS)
    if settings.host and settings.host not in ("0.0.0.0", "::"):
        hosts.add(settings.host.lower())
    extra = env("ALLOWED_HOSTS", "") or ""
    hosts.update(h.strip().lower() for h in extra.split(",") if h.strip())
    return hosts


def _host_name(header: str) -> str:
    """The name in a Host header, without the port ("[::1]:8765" → "::1")."""
    header = header.strip().lower()
    if header.startswith("["):
        return header[1:].split("]", 1)[0]
    return header.rsplit(":", 1)[0] if header.count(":") == 1 else header


def _origin_name(header: str) -> str | None:
    """The host name of an Origin header ("http://[::1]:5173" → "::1"); None when it names no host ("null")."""
    try:
        return urlsplit(header.strip()).hostname
    except ValueError:
        return None


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or load_settings()
    store = ProjectStore(settings.projects_dir)
    jobs = JobRunner(store, settings.home)

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        jobs.resume()
        yield
        jobs.shutdown()

    app = FastAPI(title="Trama Match engine", version=__version__, lifespan=lifespan)
    app.state.store = store
    app.state.jobs = jobs
    hosts = allowed_hosts(settings)

    @app.middleware("http")
    async def only_local_names(request: Request, call_next):
        if _host_name(request.headers.get("host", "")) not in hosts:
            return JSONResponse({"detail": "Indirizzo non consentito: apri Trama Match da http://127.0.0.1"}, status_code=400)
        # A page of another site open in the same browser can send requests here (the Host is right: it is the
        # analyst's browser that sends them) and the browser marks them with that site's Origin. Requests without
        # an Origin (navigations, <video>, tools on the Mac) are not marked and stay allowed; "null" (sandboxed
        # frames, file:// pages) is something the app never sends, so it is refused like another site.
        origin = request.headers.get("origin")
        if origin is not None and _origin_name(origin) not in hosts:
            return JSONResponse({"detail": "Richiesta da un'altra pagina non consentita: usa Trama Match da http://127.0.0.1"}, status_code=403)
        return await call_next(request)

    @app.exception_handler(NotFound)
    async def not_found(_: Request, exc: NotFound) -> JSONResponse:
        return JSONResponse({"detail": "Elemento non trovato"}, status_code=404)

    @app.get("/api/health")
    def health() -> dict[str, Any]:
        try:
            media.require_tools()
            ffmpeg = True
        except media.MediaError:
            ffmpeg = False
        return {"ok": True, "version": __version__, "ffmpeg": ffmpeg, "home": str(settings.home)}

    ctx = Context(
        settings=settings,
        store=store,
        jobs=jobs,
        reports=ReportStore(settings.home),
        opendata_cache=settings.home / "cache" / "opendata",
        logos_dir=settings.home / "cache" / "loghi",
    )
    app.state.fotmob_retry_after = ctx.fotmob_retry_after

    for area in (projects, videos, analysis, editor, exports, night_queue, user_settings):
        area.register(app, ctx)

    # The rules of the AI's phase proposals: named profiles in one file per installation (Dati/fasi.json),
    # so each club has its own; a match can pick a profile and its own overrides (project.rules_*).
    phase_profiles.register(app, settings.home)

    # Optional link to the Trama suite (sign-in, game model, summary of the match): no network call unless linked.
    trama_link.register(app, settings.home)

    for area in (external, match_data, reports):
        area.register(app, ctx)

    if settings.static_dir:
        app.mount("/", AppFiles(directory=settings.static_dir, html=True), name="app")

    return app
