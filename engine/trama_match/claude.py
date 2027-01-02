"""Comments of the team report, by Claude (the only online AI feature).

Only aggregated figures and tag counts are sent, never video or images. The
API key is the analyst's own and lives in the macOS Keychain, like the Trama link's token. Where there is no
Keychain (`./start.sh` without the extra "desktop"), it stays in $TRAMA_MATCH_HOME/segreti.json with permissions
limited to the user, and the Report page says so. A key found in the file is moved to the Keychain as soon as
there is one, and the file loses it (CM6, 27/11/2026).
"""

from __future__ import annotations

import json
import logging
import os
from pathlib import Path
from typing import Any

MODEL = "claude-opus-5-5"

# One comment per block of the team report (ids shared with app/src/report/compose.ts COMMENT_BLOCKS).
SECTIONS = {
    "rosa": "La rosa: chi gioca di più, età, marcatori e tiratori.",
    "overview": "Sistema di gioco abituale, titolari e alternative, cambi di modulo.",
    "numeri": "Risultati e numeri: forma, medie a partita contro gli avversari, quando segna e subisce, come nascono i gol.",
    "costruzione": "Costruzione dal basso: dove finisce il primo passaggio, lato preferito.",
    "ingressi_area": "Ingressi in area: da quali zone e in che modo (passaggio, conduzione, cross).",
    "cross": "Cross: da dove partono e dove arrivano.",
    "recuperi": "Recuperi alti: dove avvengono e quanti portano al tiro.",
    "assetto": "Assetto medio in possesso e non possesso: altezza, lunghezza, ampiezza.",
    "progressione_concessa": "Fase difensiva: da dove gli avversari progrediscono.",
    "ingressi_concessi": "Ingressi in area concessi: zone e lato più attaccabile.",
    "cross_concessi": "Cross concessi: da quale lato e dove arrivano.",
    "formazioni": "Schieramento in possesso e non possesso nelle ultime partite, cambi e loro effetto.",
    "inattive_favore": "Palle inattive a favore: corner, punizioni, battitori, saltatori.",
    "inattive_contro": "Palle inattive contro: marcatura sui corner e sulle punizioni.",
}

def schema(only: list[str] | None = None) -> dict[str, Any]:
    """The answer's JSON schema: every block, or only those asked (A7: one comment at a time)."""
    keys = [k for k in SECTIONS if not only or k in only]
    return {"type": "object", "properties": {k: {"type": "string"} for k in keys}, "required": keys, "additionalProperties": False}


SCHEMA = schema()

SYSTEM = """Sei l'assistente di un match analyst di calcio. Scrivi i commenti brevi che accompagnano le mappe e le tabelle di un report di squadra per lo staff tecnico (la squadra può essere quella dell'analista o un avversario), in italiano, con il lessico e il tono dell'analista: frasi dirette e concrete, come «Sviluppo dal basso parte principalmente da sinistra, dove il braccetto è spesso coinvolto per giocare poi in verticale» o «La squadra appare più vulnerabile sul proprio lato sinistro difensivo, sia nella progressione che negli ingressi in area concessi».

Usa solo i dati che ricevi: conteggi per zona del campo (le zone sono viste dalla squadra del report che attacca verso l'alto: sinistra e destra sono le sue), percentuali, risultati, moduli, minuti, marcatori, altezze. Puoi nominare giocatori solo se compaiono nei dati, e non attribuire a un giocatore azioni che i dati non gli attribuiscono (le mappe sono di squadra: i giocatori non sono riconosciuti dal video). Non inventare episodi.

Ogni commento al massimo 50 parole, 1-3 frasi, senza elenchi né enfasi. Se un blocco ha pochi episodi dillo in poche parole («su 6 corner letti…»); se non ha dati scrivi una stringa vuota."""


class ClaudeError(Exception):
    pass


log = logging.getLogger("trama_match.claude")

KEY_ACCOUNT = "anthropic-api-key"   # in the Keychain, next to the Trama link's token (service "Trama Match")
FILE_FIELD = "anthropic_api_key"
FILE_WARNING = ("Il Portachiavi del Mac non è disponibile, quindi la chiave sta in un file protetto (segreti.json, "
                "leggibile solo dal tuo utente). Aprendo Trama Match dall'app per Mac passa da sola nel Portachiavi.")


def _keychain():
    """The Keychain entry of the key, or None when this machine has no Keychain (no `keyring`, or no backend)."""
    try:
        from .trama_link.store import KeychainStore

        store = KeychainStore(KEY_ACCOUNT)
        store.get()
        return store
    except Exception:  # noqa: BLE001 - no keyring module or no backend
        return None


def _secrets(home: Path) -> Path:
    return home / "segreti.json"


def _read(home: Path) -> dict[str, Any]:
    try:
        data = json.loads(_secrets(home).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _file_key(home: Path) -> str | None:
    key = _read(home).get(FILE_FIELD)
    return key if isinstance(key, str) and key else None


def _write_file(home: Path, key: str | None) -> None:
    """The key in segreti.json (600), or out of it; a file left with nothing in it goes away."""
    path = _secrets(home)
    data = _read(home)
    if not key and FILE_FIELD not in data:
        return   # nothing to take out (an unreadable file is left as it is)
    if key:
        data[FILE_FIELD] = key
    else:
        data.pop(FILE_FIELD, None)
    if not data:
        path.unlink(missing_ok=True)
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    # O_CREAT's mode only applies to a new file: a .tmp left by an earlier run keeps its own permissions.
    os.fchmod(fd, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(data, fh)
    tmp.replace(path)


def _load(home: Path) -> tuple[str | None, str]:
    """The key and where it is ("keychain" or "file"; for no key, where a new one would go)."""
    chain = _keychain()
    in_file = _file_key(home)
    if chain is None:
        return in_file, "file"
    if in_file:
        # Moved to the Keychain, and out of the file only once the Keychain gives it back.
        try:
            chain.set(in_file)
            if chain.get() != in_file:
                raise RuntimeError("the Keychain did not keep the key")
            _write_file(home, None)
        except Exception as exc:  # noqa: BLE001 - the file still has it: nothing is lost
            log.warning("Chiave di Claude non spostata nel Portachiavi: resta nel file (%s)", exc)
            return in_file, "file"
    try:
        key = chain.get()
    except Exception:  # noqa: BLE001 - locked or unavailable Keychain
        return None, "keychain"
    return (key or None), "keychain"


def get_key(home: Path) -> str | None:
    return _load(home)[0]


def set_key(home: Path, key: str | None) -> None:
    key = key.strip() if key else None
    chain = _keychain()
    if chain is not None:
        try:
            chain.set(key)
            _write_file(home, None)
            return
        except Exception as exc:  # noqa: BLE001 - kept in the file instead, and the page says so
            log.warning("Portachiavi non scrivibile, la chiave di Claude va nel file: %s", exc)
    _write_file(home, key)


def key_status(home: Path) -> dict[str, Any]:
    key, storage = _load(home)
    return {"configured": bool(key), "hint": f"…{key[-4:]}" if key else "", "model": MODEL, "storage": storage,
            "warning": FILE_WARNING if storage == "file" else ""}


def summarize(home: Path, facts: dict[str, Any], only: list[str] | None = None) -> dict[str, Any]:
    """One comment per block of the report (SECTIONS), or only for the blocks in `only`, from the facts the
    interface collected."""
    key = get_key(home)
    if not key:
        raise ClaudeError("Chiave API di Anthropic non impostata: aggiungila nella pagina Report.")
    import anthropic

    client = anthropic.Anthropic(api_key=key)
    prompt = (
        "Dati del report di squadra (JSON):\n\n"
        + json.dumps(facts, ensure_ascii=False, indent=1)
        + ("\n\nScrivi un commento per ciascun blocco. " if not only else "\n\nScrivi il commento solo per questo blocco. ")
        + " ".join(f"{k}: {v}" for k, v in SECTIONS.items() if not only or k in only)
    )
    try:
        with client.beta.messages.stream(
            model=MODEL,
            max_tokens=16000,
            system=SYSTEM,
            messages=[{"role": "user", "content": prompt}],
            output_config={"effort": "high", "format": {"type": "json_schema", "schema": schema(only)}},
            # If the request is declined, Anthropic re-runs it on its recommended fallback model.
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
        ) as stream:
            message = stream.get_final_message()
    except anthropic.AuthenticationError as exc:
        raise ClaudeError("Chiave API non valida: controllala su platform.claude.com.") from exc
    except anthropic.PermissionDeniedError as exc:
        raise ClaudeError("La chiave API non ha i permessi necessari.") from exc
    except anthropic.RateLimitError as exc:
        raise ClaudeError("Troppe richieste o credito esaurito: riprova tra poco o controlla il credito.") from exc
    except anthropic.APIStatusError as exc:
        raise ClaudeError(f"Errore del servizio Anthropic ({exc.status_code}): {exc.message}") from exc
    except anthropic.APIConnectionError as exc:
        raise ClaudeError("Nessuna connessione con Anthropic: la sintesi richiede Internet.") from exc
    if message.stop_reason == "refusal":
        raise ClaudeError("Claude non ha scritto la sintesi per questa richiesta.")
    if message.stop_reason == "max_tokens":
        raise ClaudeError("La sintesi è stata interrotta perché troppo lunga: riprova.")
    text = next((b.text for b in message.content if b.type == "text"), "")
    try:
        out = json.loads(text)
    except json.JSONDecodeError as exc:
        raise ClaudeError("Risposta di Claude non leggibile: riprova.") from exc
    out["_model"] = message.model
    usage = message.usage
    out["_usage"] = {"input_tokens": usage.input_tokens, "output_tokens": usage.output_tokens}
    return out
