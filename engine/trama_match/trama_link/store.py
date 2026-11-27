"""Where the link keeps its state: settings and cache in files, tokens only in the Keychain."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Protocol

SERVICE = "Trama Match"
ACCOUNT = "trama-refresh-token"


class TokenStore(Protocol):
    def get(self) -> str | None: ...
    def set(self, token: str | None) -> None: ...


class KeychainStore:
    """A secret in the macOS Keychain (`keyring`): by default the link's refresh token; nothing is ever written to a file.
    `claude.py` keeps the Anthropic key here too, under its own account."""

    def __init__(self, account: str = ACCOUNT) -> None:
        import keyring  # optional dependency (extra "desktop")

        self._keyring = keyring
        self._account = account

    def get(self) -> str | None:
        return self._keyring.get_password(SERVICE, self._account)

    def set(self, token: str | None) -> None:
        if token is None:
            try:
                self._keyring.delete_password(SERVICE, self._account)
            except Exception:  # noqa: BLE001 - already gone
                pass
        else:
            self._keyring.set_password(SERVICE, self._account, token)


class MemoryStore:
    """For tests, and for a session that must not outlive the process."""

    def __init__(self, token: str | None = None) -> None:
        self._token = token

    def get(self) -> str | None:
        return self._token

    def set(self, token: str | None) -> None:
        self._token = token


def default_token_store() -> TokenStore | None:
    """The Keychain, or None when this machine has none (the link is then refused, never a file instead)."""
    try:
        store = KeychainStore()
        store.get()
        return store
    except Exception:  # noqa: BLE001 - no keyring module or no backend
        return None


def read_json(path: Path) -> dict[str, Any]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return {}
    return data if isinstance(data, dict) else {}


def write_json(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)
