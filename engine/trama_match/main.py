"""Entry point: `python -m trama_match.main` or `trama-match-engine`."""

from __future__ import annotations

import logging

import uvicorn

from .api.app import create_app
from .config import load_settings


def run() -> None:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    settings = load_settings()
    uvicorn.run(create_app(settings), host=settings.host, port=settings.port, log_level="info")


if __name__ == "__main__":
    run()
