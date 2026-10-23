# MatchMind: note per lo sviluppo

App di video analisi calcistica per un match analyst (uso personale, Mac M1 Pro 16 GB). La progettazione approvata è in `docs/PROGETTAZIONE.md` e la pulsantiera in `docs/PULSANTIERA.md`: rispettale, e aggiornale quando una decisione cambia.

## Lingua
- Interfaccia, messaggi d'errore e documenti: **italiano**.
- Codice, nomi di variabili e commenti: inglese.

## Architettura
- `engine/`: Python 3.11+, FastAPI, SQLite (stdlib `sqlite3`), ffmpeg/ffprobe via subprocess.
  - Un progetto = una cartella in `$MATCHMIND_HOME/progetti/<id>/` con `project.db` e `cache/`.
  - Schema in `matchmind/db.py`: le migrazioni si **aggiungono** in coda a `MIGRATIONS`, non si modificano quelle esistenti.
  - I video originali sono solo referenziati per percorso: mai copiarli, modificarli o cancellarli.
  - Lavori pesanti nel `JobRunner` (un lavoro alla volta, per i 16 GB di RAM); lo stato vive nel DB e l'interfaccia lo interroga.
- `app/`: React 18 + TypeScript + Vite, CSS semplice con i token in `src/styles/global.css` (tema scuro). Nessuna libreria UI.
  - API in `src/api/client.ts`, tipi in `src/api/types.ts`: tienili allineati al motore.
  - Navigazione via hash (`src/lib/router.ts`): `#/p/<id>/<pagina>`.
- Funziona offline: niente risorse da CDN o font remoti.

## Comandi
- Test motore: `engine/.venv/bin/pytest -q engine`
- Test e build interfaccia: `cd app && npm test && npm run build` (`tsc -b` per i tipi)
- Avvio: `./start.sh` · sviluppo: `./dev.sh`

## Note
- Il Chromium di Playwright non decodifica H.264: per provare la riproduzione nei test usa un WebM (VP9).
- Scorciatoie già assegnate: player (spazio, frecce, `,` `.`, J/K/L), pagine (⌘1…⌘5). ⇧ + cifra è riservato agli eventi dell'avversario (fase 1).
