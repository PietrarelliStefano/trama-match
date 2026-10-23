# MatchMind

Applicazione per la video analisi calcistica: tagging manuale e assistito dall'AI su video in camera tattica, montaggio delle clip con grafiche, export e report sulle squadre per lo staff tecnico.

- Progettazione: [docs/PROGETTAZIONE.md](docs/PROGETTAZIONE.md)
- Pulsantiera predefinita: [docs/PULSANTIERA.md](docs/PULSANTIERA.md)

## Stato

| Fase | Contenuto | Stato |
|---|---|---|
| 0 | Fondamenta: gare, import video con riproduzione immediata, salvataggio | ✅ completata |
| 1 | Gara + Analisi manuale: rose, pulsantiera doppia, timeline, descrittori, export XML/CSV | ✅ completata |
| 2 | Editor (montaggio, fermo immagine, rallenty, dissolvenze, grafiche base) + Export video | ✅ completata |
| 3 | Visione: campo, giocatori, tracking, heat map | prossima (servono video reali) |

## Avvio sul Mac

Servono [Homebrew](https://brew.sh), poi:

```bash
brew install ffmpeg node python@3.12
git clone https://github.com/PietrarelliStefano/MatchMind.git
cd MatchMind
./start.sh
```

Al primo avvio lo script prepara il motore e l'interfaccia (qualche minuto), poi apre MatchMind nel browser su http://127.0.0.1:8765. Usa Chrome o Safari.

I dati delle gare sono salvati in `~/MatchMind/progetti` (una cartella per gara). I video restano dove sono: MatchMind ne salva solo il percorso.

## Struttura

```
app/       interfaccia (React + TypeScript, Vite)
engine/    motore locale (Python, FastAPI, ffmpeg, SQLite)
docs/      progettazione
start.sh   avvio
dev.sh     sviluppo con ricarica automatica (interfaccia su :5173)
```

## Sviluppo

```bash
# motore
python3 -m venv engine/.venv && engine/.venv/bin/pip install -e "engine[dev]"
engine/.venv/bin/pytest -q engine

# interfaccia
cd app && npm install && npm test && npm run build

# entrambi con ricarica automatica
./dev.sh
```

Variabili d'ambiente utili: `MATCHMIND_HOME` (cartella dati, default `~/MatchMind`), `MATCHMIND_PORT` (default `8765`).
