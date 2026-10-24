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
| 3 | Visione: campo, giocatori, tracking, heat map | 🟡 prima parte (pre-analisi, mini-campo, heat map) |
| 4 | Proposte di tag dall'AI con coda di revisione | 🟡 prima parte (possesso, transizioni, fasi per zona) |
| 5 | Report avversario (ultime 5 partite) in PDF, con dati aperti e sintesi di Claude | 🟡 prima versione |

## Avvio sul Mac

Servono [Homebrew](https://brew.sh), poi:

```bash
brew install ffmpeg node python@3.12
git clone https://github.com/PietrarelliStefano/MatchMind.git
cd MatchMind
./start.sh
```

Al primo avvio lo script prepara il motore e l'interfaccia (qualche minuto), poi apre MatchMind nel browser su http://127.0.0.1:8765. Usa Chrome o Safari.

### Pre-analisi AI (facoltativa)

Una volta sola, con la connessione attiva (circa 15 minuti; poi funziona offline):

```bash
./scripts/install-ai.sh
```

Scarica due modelli aperti (rilevamento di giocatori, arbitro e pallone; punti del campo) e li converte per ONNX Runtime in `~/MatchMind/models`. Lo strumento di conversione resta in una cartella temporanea e viene cancellato alla fine. Sul Mac i modelli girano con Core ML (GPU e Neural Engine).

Nella pagina Analisi, scheda **AI**: avvia la pre-analisi, controlla l'affidabilità, associa i colori delle maglie alle squadre, mostra i rilevamenti sul video, il mini-campo e le heat map.

### Report (richiede Internet)

La pagina Report crea un PDF sull'avversario dalle sue ultime 5 partite: dati aperti (football-data.co.uk, Understat), le tue analisi in MatchMind e una sintesi scritta da Claude. Per la sintesi serve una chiave API di Anthropic (platform.claude.com → Settings → API keys): si incolla nella pagina e resta salvata solo sul Mac.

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
