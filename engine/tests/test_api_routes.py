"""The routes split by area (api/routes/*) still answer as one table: each URL reaches its own handler."""

from __future__ import annotations

import re
from collections import Counter
from pathlib import Path

from fastapi.routing import APIRoute
from starlette.routing import Match

from trama_match.api.app import create_app
from trama_match.config import Settings


def _app(tmp_path: Path):
    return create_app(Settings(home=tmp_path / "home", host="127.0.0.1", port=0, static_dir=None))


def _api_routes(app) -> list[APIRoute]:
    return [r for r in app.router.routes if isinstance(r, APIRoute) and r.path.startswith("/api/")]


def test_no_route_is_hidden_by_another(tmp_path):
    """A route registered earlier with a wider pattern (`/videos/{id}` before `/videos/guess`) would swallow the
    URLs of a later one: moving routes between modules must never change which handler answers."""
    app = _app(tmp_path)
    hidden = []
    for route in _api_routes(app):
        path = re.sub(r"\{[^}]+\}", "x1", route.path)
        for method in route.methods:
            scope = {"type": "http", "path": path, "method": method, "root_path": "", "headers": [], "query_string": b""}
            first = next(r for r in app.router.routes if r.matches(scope)[0] == Match.FULL)
            if first is not route:
                hidden.append(f"{method} {route.path} → {getattr(first, 'path', first)}")
    assert hidden == []


def test_each_route_is_registered_once(tmp_path):
    app = _app(tmp_path)
    seen = Counter((route.path, method) for route in _api_routes(app) for method in route.methods)
    assert [key for key, n in seen.items() if n > 1] == []
    assert len(seen) >= 100   # every area is registered (103 routes on 27/11/2026)


def test_request_bodies_stay_importable_from_app():
    """Scripts and tests import the request bodies and the export-folder check from `api.app`."""
    from trama_match.api import app as module

    assert module.ProjectIn and module.ExportIn and module.export_folder_problem and module.default_export_folder


def test_every_import_in_the_route_modules_resolves():
    """Imports inside the handlers run only when a route is called: a wrong relative path would pass every other test."""
    import ast
    import importlib
    import importlib.util

    import trama_match.api.routes as routes

    folder = Path(routes.__file__).parent
    broken = []
    for file in sorted(folder.glob("*.py")):
        package = "trama_match.api.routes"
        for node in ast.walk(ast.parse(file.read_text(encoding="utf-8"))):
            if not isinstance(node, ast.ImportFrom) or not node.level:
                continue
            base = importlib.util.resolve_name("." * node.level + (node.module or ""), package)
            module = importlib.import_module(base)
            for alias in node.names:
                if not hasattr(module, alias.name) and importlib.util.find_spec(f"{base}.{alias.name}") is None:
                    broken.append(f"{file.name}:{node.lineno} {base}.{alias.name}")
    assert broken == []
