"""Written summary of the opponent report, by Claude (the only online AI feature).

Only aggregated figures and tag counts are sent, never video or images. The
API key is the analyst's own and is stored in $MATCHMIND_HOME/segreti.json
with permissions limited to the user.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

MODEL = "claude-opus-5-5"

SECTIONS = {
    "sintesi": "Chi sono e come giocano, in 4-6 frasi.",
    "fase_possesso": "Come costruiscono e sviluppano l'azione.",
    "fase_non_possesso": "Come difendono: altezza del pressing, blocco, recuperi.",
    "transizioni": "Dopo un recupero e dopo una perdita.",
    "palle_inattive": "A favore e contro.",
}

SCHEMA = {
    "type": "object",
    "properties": {
        **{k: {"type": "string"} for k in SECTIONS},
        "punti_forza": {"type": "array", "items": {"type": "string"}},
        "punti_deboli": {"type": "array", "items": {"type": "string"}},
        "indicazioni": {"type": "array", "items": {"type": "string"}},
    },
    "required": [*SECTIONS, "punti_forza", "punti_deboli", "indicazioni"],
    "additionalProperties": False,
}

SYSTEM = """Sei l'assistente di un match analyst di calcio. Scrivi la parte testuale di un report sulla squadra indicata (può essere la squadra dell'analista o un avversario) per lo staff tecnico, in italiano, con il lessico dell'analisi tattica.

Usa solo i dati che ricevi: risultati e statistiche delle ultime partite (ESPN e fonti aperte: possesso, tiri, passaggi, cross, contrasti, xG e PPDA quando ci sono), moduli, formazioni e minuti dei giocatori, e, per le partite analizzate dall'analista, i conteggi e le durate dei momenti taggati (fasi di possesso e non possesso, transizioni, palle inattive) con i loro esiti. Cita i numeri che sostengono ogni affermazione. Puoi nominare giocatori e moduli solo se compaiono nei dati; non inventare episodi.

Indica quando un'affermazione si basa su poche partite o su pochi episodi, e ricorda che i dati dei tag riguardano solo le partite analizzate. Se una sezione non ha dati sufficienti, scrivilo in una frase invece di riempirla.

Il report intero sta in tre pagine: sii breve. Sintesi al massimo 90 parole; ciascuna sezione (fasi, transizioni, palle inattive) al massimo 70 parole; punti di forza, punti deboli e indicazioni al massimo 4 voci ciascuno, ogni voce al massimo 20 parole. Le indicazioni sono suggerimenti concreti per il lavoro dello staff (preparare la partita contro questa squadra, o correggere e valorizzare la propria). Testo asciutto, senza enfasi."""


class ClaudeError(Exception):
    pass


def _secrets(home: Path) -> Path:
    return home / "segreti.json"


def _read(home: Path) -> dict[str, Any]:
    try:
        data = json.loads(_secrets(home).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def get_key(home: Path) -> str | None:
    key = _read(home).get("anthropic_api_key")
    return key if isinstance(key, str) and key else None


def set_key(home: Path, key: str | None) -> None:
    path = _secrets(home)
    path.parent.mkdir(parents=True, exist_ok=True)
    data = _read(home)
    if key:
        data["anthropic_api_key"] = key.strip()
    else:
        data.pop("anthropic_api_key", None)
    tmp = path.with_suffix(".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    # O_CREAT's mode only applies to a new file: a .tmp left by an earlier run keeps its own permissions.
    os.fchmod(fd, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(data, fh)
    tmp.replace(path)


def key_status(home: Path) -> dict[str, Any]:
    key = get_key(home)
    return {"configured": bool(key), "hint": f"…{key[-4:]}" if key else "", "model": MODEL}


def summarize(home: Path, facts: dict[str, Any]) -> dict[str, Any]:
    """The report's text sections, from the facts the interface collected."""
    key = get_key(home)
    if not key:
        raise ClaudeError("Chiave API di Anthropic non impostata: aggiungila nella pagina Report.")
    import anthropic

    client = anthropic.Anthropic(api_key=key)
    prompt = (
        "Dati per il report sull'avversario (JSON):\n\n"
        + json.dumps(facts, ensure_ascii=False, indent=1)
        + "\n\nScrivi le sezioni richieste. "
        + " ".join(f"{k}: {v}" for k, v in SECTIONS.items())
        + " punti_forza, punti_deboli, indicazioni: 3-5 voci brevi ciascuno."
    )
    try:
        with client.beta.messages.stream(
            model=MODEL,
            max_tokens=16000,
            system=SYSTEM,
            messages=[{"role": "user", "content": prompt}],
            output_config={"effort": "high", "format": {"type": "json_schema", "schema": SCHEMA}},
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
