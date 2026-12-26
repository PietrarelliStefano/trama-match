"""The rules of the AI's phase proposals, as named profiles: one file per installation (`Dati/fasi.json`).

Each profile holds only what differs from the defaults (the interface knows the defaults and their limits:
`app/src/ai/rules.ts`), so a later change of a default still reaches what a profile never touched. One profile
is the installation's default; a match can pick another one, plus its own overrides (project.rules_profile /
project.rules_overrides).

File format (version 2):
    {"version": 2, "default": "<id>", "profiles": [{"id": "<id>", "name": "<nome>", "values": {...}}]}
The first format was the differences alone, flat ({"lineLowM": 30}): read as one profile «Predefinito».

Starting profiles (A4): «Professionisti», «Femminile», «Dilettanti», all with the defaults (`values: {}`), added
once on the first read without `"starters": 1`; from then on they are profiles like the others (renamed, deleted,
never added again).
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

VERSION = 2
FIRST_ID = "predefinito"
FIRST_NAME = "Predefinito"
MAX_VALUES = 60
MAX_PROFILES = 50
MAX_NAME = 60
ID_PATTERN = re.compile(r"^[a-z0-9][a-z0-9-]{0,39}$")
STARTERS = (("professionisti", "Professionisti"), ("femminile", "Femminile"), ("dilettanti", "Dilettanti"))


class RulesError(ValueError):
    """A set of rules or profiles that cannot be saved, said in the analyst's words."""


def check_values(values: Any) -> dict[str, Any]:
    """Only numbers and switches, not too many: the meaning and the limits of each are checked by the interface."""
    if not isinstance(values, dict):
        raise RulesError("Regole non valide: servono solo numeri e interruttori")
    if len(values) > MAX_VALUES or not all(
        isinstance(k, str) and isinstance(v, (int, float, bool)) for k, v in values.items()
    ):
        raise RulesError("Regole non valide: servono solo numeri e interruttori")
    return dict(values)


def first_profile(values: dict[str, Any] | None = None) -> dict[str, Any]:
    return {"id": FIRST_ID, "name": FIRST_NAME, "values": values or {}}


def normalize(raw: Any) -> tuple[dict[str, Any], bool]:
    """The profiles from whatever is in the file, and whether it was in the first (flat) format.

    Anything unreadable becomes the single empty profile: the installation then runs on the defaults.
    """
    if isinstance(raw, dict) and isinstance(raw.get("profiles"), list):
        profiles: list[dict[str, Any]] = []
        seen_ids: set[str] = set()
        seen_names: set[str] = set()
        for p in raw["profiles"]:
            if not isinstance(p, dict):
                continue
            pid, name = p.get("id"), p.get("name")
            if not isinstance(pid, str) or not ID_PATTERN.match(pid) or pid in seen_ids:
                continue
            if not isinstance(name, str) or not name.strip() or name.strip() in seen_names:
                continue
            try:
                values = check_values(p.get("values", {}))
            except RulesError:
                values = {}
            profiles.append({"id": pid, "name": name.strip()[:MAX_NAME], "values": values})
            seen_ids.add(pid)
            seen_names.add(name.strip())
        if not profiles:
            profiles = [first_profile()]
        default = raw.get("default")
        if default not in seen_ids:
            default = profiles[0]["id"]
        out = {"version": VERSION, "default": default, "profiles": profiles}
        if raw.get("starters"):
            out["starters"] = 1
        return out, False
    if isinstance(raw, dict):
        # The first format: the differences of the one set of rules of the installation.
        try:
            values = check_values(raw)
        except RulesError:
            values = {}
        return {"version": VERSION, "default": FIRST_ID, "profiles": [first_profile(values)]}, True
    return {"version": VERSION, "default": FIRST_ID, "profiles": [first_profile()]}, False


def validate(doc: Any) -> dict[str, Any]:
    """A whole set of profiles sent by the interface: refused (RulesError) rather than silently repaired."""
    if not isinstance(doc, dict) or not isinstance(doc.get("profiles"), list):
        raise RulesError("Profili non validi")
    profiles = doc["profiles"]
    if not profiles:
        raise RulesError("Serve almeno un profilo")
    if len(profiles) > MAX_PROFILES:
        raise RulesError(f"Troppi profili (massimo {MAX_PROFILES})")
    ids: set[str] = set()
    names: set[str] = set()
    out = []
    for p in profiles:
        if not isinstance(p, dict):
            raise RulesError("Profili non validi")
        pid, name = p.get("id"), p.get("name")
        if not isinstance(pid, str) or not ID_PATTERN.match(pid):
            raise RulesError("Profilo senza un identificativo valido")
        if not isinstance(name, str) or not name.strip():
            raise RulesError("Ogni profilo vuole un nome")
        name = name.strip()
        if len(name) > MAX_NAME:
            raise RulesError(f"Nome troppo lungo (massimo {MAX_NAME} caratteri): {name[:20]}…")
        if pid in ids:
            raise RulesError("Due profili con lo stesso identificativo")
        if name.casefold() in names:
            raise RulesError(f"Due profili con lo stesso nome: {name}")
        ids.add(pid)
        names.add(name.casefold())
        out.append({"id": pid, "name": name, "values": check_values(p.get("values", {}))})
    default = doc.get("default")
    if default not in ids:
        raise RulesError("Il profilo predefinito non esiste")
    # Whatever the interface sent, the starting profiles were added already (it read them before saving).
    return {"version": VERSION, "default": default, "profiles": out, "starters": 1}


def with_starters(doc: dict[str, Any]) -> dict[str, Any]:
    """The starting profiles that are missing (by id or name), as many as fit, and the mark that they were added."""
    ids = {p["id"] for p in doc["profiles"]}
    names = {p["name"].casefold() for p in doc["profiles"]}
    for pid, name in STARTERS:
        if len(doc["profiles"]) >= MAX_PROFILES:
            break
        if pid in ids or name.casefold() in names:
            continue
        doc["profiles"].append({"id": pid, "name": name, "values": {}})
    doc["starters"] = 1
    return doc


class ProfileStore:
    """`Dati/fasi.json`: read in either format, always written in the new one."""

    def __init__(self, path: Path):
        self.path = path

    def _write(self, doc: dict[str, Any]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(doc, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(self.path)

    def read(self) -> dict[str, Any]:
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
        except (FileNotFoundError, json.JSONDecodeError, UnicodeDecodeError):
            raw = None
        doc, old = normalize(raw)
        if not doc.get("starters"):
            doc = with_starters(doc)
            old = True
        if old:
            # Migrated once, on the first read: from now on the file is in the new format, with the starting profiles.
            try:
                self._write(doc)
            except OSError:
                pass
        return doc

    def save(self, doc: Any) -> dict[str, Any]:
        clean = validate(doc)
        self._write(clean)
        return clean

    def default_values(self) -> dict[str, Any]:
        doc = self.read()
        return next(p["values"] for p in doc["profiles"] if p["id"] == doc["default"])

    def set_default_values(self, values: Any) -> dict[str, Any]:
        values = check_values(values)
        doc = self.read()
        for p in doc["profiles"]:
            if p["id"] == doc["default"]:
                p["values"] = values
        self._write(doc)
        return values


def unique_file(folder: Path, stem: str, suffix: str = ".json") -> Path:
    """`stem.json`, or `stem (2).json`, … : a file already there is never overwritten."""
    candidate = folder / f"{stem}{suffix}"
    n = 2
    while candidate.exists():
        candidate = folder / f"{stem} ({n}){suffix}"
        n += 1
    return candidate


def safe_stem(name: str) -> str:
    stem = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', "", name).strip().strip(".")
    return stem[:80] or "profilo"


class ProfileFileIn(BaseModel):
    folder: str = Field(max_length=4096)
    file_name: str = Field(max_length=200)
    content: dict[str, Any]


def register(app: FastAPI, home: Path) -> ProfileStore:
    store = ProfileStore(home / "fasi.json")

    # The first routes, kept for an older interface still open (the app window can keep one in cache):
    # they read and write the differences of the installation's default profile.
    @app.get("/api/settings/phases")
    def get_phase_rules() -> dict[str, Any]:
        """The default profile's own rules (empty = the defaults, which the interface knows)."""
        return store.default_values()

    @app.put("/api/settings/phases")
    def put_phase_rules(body: dict[str, Any]) -> dict[str, Any]:
        try:
            return store.set_default_values(body)
        except RulesError as exc:
            raise HTTPException(422, str(exc)) from exc

    @app.get("/api/settings/phase-profiles")
    def get_phase_profiles() -> dict[str, Any]:
        return store.read()

    @app.put("/api/settings/phase-profiles")
    def put_phase_profiles(body: dict[str, Any]) -> dict[str, Any]:
        try:
            return store.save(body)
        except RulesError as exc:
            raise HTTPException(422, str(exc)) from exc

    @app.post("/api/settings/phase-profiles/file")
    def save_profile_file(body: ProfileFileIn) -> dict[str, Any]:
        """«Esporta profilo» into a folder chosen with the file browser (when the window does not download)."""
        folder = Path(body.folder).expanduser()
        if not folder.is_dir():
            raise HTTPException(404, f"Cartella non trovata: {folder}")
        stem = safe_stem(re.sub(r"\.json$", "", body.file_name, flags=re.IGNORECASE))
        target = unique_file(folder, stem)
        try:
            target.write_text(json.dumps(body.content, ensure_ascii=False, indent=2), encoding="utf-8")
        except OSError as exc:
            raise HTTPException(403, f"Non riesco a scrivere in {folder}: {exc.strerror or exc}") from exc
        return {"path": str(target)}

    return store
