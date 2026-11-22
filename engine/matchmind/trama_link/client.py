"""Supabase calls of the link: sign-in with PKCE, token refresh, RPCs. Standard library only."""

from __future__ import annotations

import base64
import hashlib
import json
import secrets
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Any, Callable
from urllib.parse import urlencode

from .store import TokenStore

# (method, url, headers, body) -> (status, parsed JSON or None). Injected in tests.
Transport = Callable[[str, str, dict[str, str], bytes | None], tuple[int, Any]]


class LinkError(Exception):
    """A problem of the link, with a message in Italian for the interface."""

    def __init__(self, message: str, *, offline: bool = False, status: int = 0) -> None:
        super().__init__(message)
        self.offline = offline
        self.status = status


def urllib_transport(method: str, url: str, headers: dict[str, str], body: bytes | None) -> tuple[int, Any]:
    request = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=20) as response:  # noqa: S310 - https URL from the settings
            raw = response.read()
            return response.status, (json.loads(raw) if raw else None)
    except urllib.error.HTTPError as exc:
        raw = exc.read()
        try:
            return exc.code, json.loads(raw) if raw else None
        except json.JSONDecodeError:
            return exc.code, None
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise LinkError("Trama non è raggiungibile: controlla la connessione.", offline=True) from exc


def pkce_pair() -> tuple[str, str]:
    """Verifier and S256 challenge of a sign-in."""
    verifier = secrets.token_urlsafe(64)
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    return verifier, base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


@dataclass
class Endpoint:
    """The Supabase project of the suite: its address and the publishable key (public, as in the web app)."""

    url: str
    key: str

    @property
    def ok(self) -> bool:
        return self.url.startswith("https://") and bool(self.key)


class TramaClient:
    def __init__(self, endpoint: Endpoint, tokens: TokenStore, transport: Transport = urllib_transport) -> None:
        self.endpoint = endpoint
        self.tokens = tokens
        self.transport = transport
        self._access: str | None = None

    # ── sign-in ──────────────────────────────────────────────────────────

    def authorize_url(self, redirect_to: str, challenge: str, provider: str = "google") -> str:
        query = urlencode(
            {
                "provider": provider,
                "redirect_to": redirect_to,
                "code_challenge": challenge,
                "code_challenge_method": "s256",
            }
        )
        return f"{self.endpoint.url}/auth/v1/authorize?{query}"

    def _token(self, grant: str, body: dict[str, str]) -> dict[str, Any]:
        status, data = self.transport(
            "POST",
            f"{self.endpoint.url}/auth/v1/token?grant_type={grant}",
            {"apikey": self.endpoint.key, "content-type": "application/json"},
            json.dumps(body).encode("utf-8"),
        )
        if status != 200 or not isinstance(data, dict) or not data.get("refresh_token"):
            raise LinkError("Accesso a Trama non riuscito: riprova il collegamento.", status=status)
        self._access = str(data.get("access_token") or "")
        self.tokens.set(str(data["refresh_token"]))
        return data

    def exchange(self, code: str, verifier: str) -> dict[str, Any]:
        """Ends a sign-in: the code of the callback becomes a session; returns the user (id, email)."""
        data = self._token("pkce", {"auth_code": code, "code_verifier": verifier})
        user = data.get("user") if isinstance(data.get("user"), dict) else {}
        return {"id": user.get("id"), "email": user.get("email")}

    def _refresh(self) -> None:
        refresh = self.tokens.get()
        if not refresh:
            raise LinkError("Trama Match non è collegato a Trama.", status=401)
        try:
            self._token("refresh_token", {"refresh_token": refresh})
        except LinkError as exc:
            if not exc.offline:
                # The session was revoked or expired: the link must be made again.
                self.tokens.set(None)
                raise LinkError("Il collegamento a Trama è scaduto: collega di nuovo.", status=401) from exc
            raise

    def sign_out(self) -> None:
        self._access = None
        self.tokens.set(None)

    # ── RPCs ─────────────────────────────────────────────────────────────

    def rpc(self, name: str, params: dict[str, Any]) -> Any:
        return self._post(f"/rest/v1/rpc/{name}", params)

    def insert(self, table: str, row: dict[str, Any]) -> Any:
        """A row in one of the user's own tables (row-level security decides), returned with its id."""
        return self._post(f"/rest/v1/{table}?select=id", row, {"prefer": "return=representation"})

    def _post(self, path: str, payload: dict[str, Any], extra: dict[str, str] | None = None) -> Any:
        if not self._access:
            self._refresh()
        for attempt in (0, 1):
            status, data = self.transport(
                "POST",
                f"{self.endpoint.url}{path}",
                {
                    "apikey": self.endpoint.key,
                    "authorization": f"Bearer {self._access}",
                    "content-type": "application/json",
                    **(extra or {}),
                },
                json.dumps(payload).encode("utf-8"),
            )
            if status == 401 and attempt == 0:
                self._refresh()
                continue
            if 200 <= status < 300:
                return data
            message = data.get("message") if isinstance(data, dict) else None
            raise LinkError(str(message or f"Trama ha risposto con un errore ({status})."), status=status)
        raise LinkError("Trama non ha accettato la sessione.", status=401)
