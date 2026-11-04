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

Una volta sola, nel Terminale:

```bash
# 1. Homebrew (se non c'è già): https://brew.sh
# 2. Strumenti
brew install ffmpeg node python@3.12 gh
# 3. Accesso a GitHub (il repository è privato): scegli GitHub.com, HTTPS, accesso dal browser
gh auth login
# 4. Scarica il programma nella cartella MatchMind sulla Scrivania (Programma; i tuoi dati andranno in Dati, separati)
mkdir -p ~/Desktop/MatchMind/Dati ~/Desktop/MatchMind/Video && cd ~/Desktop/MatchMind && gh repo clone PietrarelliStefano/MatchMind Programma
# 5. Primo avvio (qualche minuto: prepara motore e interfaccia)
cd ~/Desktop/MatchMind/Programma && ./start.sh
```

MatchMind si apre nel browser su http://127.0.0.1:8765 (Chrome o Safari). Per chiuderlo: Ctrl+C nel Terminale.

Le volte successive basta il doppio clic su **MatchMind.command** nella cartella `Programma` (oppure `./start.sh`). Per aggiornare all'ultima versione: `cd ~/Desktop/MatchMind/Programma && git pull`, poi riavvia.

### App per Mac (consigliata)

Per avere MatchMind come un'app vera (doppio clic da Applicazioni o Launchpad, icona nel Dock, finestra sua invece del browser, ⌘Q per chiudere), una volta sola:

```bash
cd ~/Desktop/MatchMind/Programma && ./scripts/make-mac-app.sh
```

Crea `MatchMind.app` in Applicazioni (o in `~/Applications`). Serve il compilatore (`xcode-select --install`). Alla prima apertura il Mac può chiedere l'accesso alla Scrivania: clicca Consenti. L'app usa la cartella `Programma`: dopo un `git pull` basta riaprirla, si aggiorna da sola. Se sposti la cartella, rifai l'app. Senza Terminale i messaggi finiscono in `Dati/log` (`avvio.log`, `matchmind.log`). Il browser resta disponibile con `./start.sh`.

I dati delle gare stanno in `Dati/progetti`, separati dal codice: aggiornare non li tocca.

### Pre-analisi AI (facoltativa)

Una volta sola, con la connessione attiva (circa 15 minuti; poi funziona offline):

```bash
./scripts/install-ai.sh
```

Scarica due modelli aperti (rilevamento di giocatori, arbitro e pallone; punti del campo) e li converte per ONNX Runtime in `Dati/models`. Lo strumento di conversione resta in una cartella temporanea e viene cancellato alla fine. Sul Mac i modelli girano con Core ML (GPU e Neural Engine).

Nella pagina Analisi, scheda **AI**: avvia la pre-analisi, controlla l'affidabilità, associa i colori delle maglie alle squadre, mostra i rilevamenti sul video, il mini-campo e le heat map.

### Report (richiede Internet)

La pagina Report crea un PDF sull'avversario dalle sue ultime 5 partite: dati aperti (football-data.co.uk, Understat), le tue analisi in MatchMind e una sintesi scritta da Claude. Per la sintesi serve una chiave API di Anthropic (platform.claude.com → Settings → API keys): si incolla nella pagina e resta salvata solo sul Mac.

I dati delle gare sono salvati in `Dati/progetti` (una cartella per gara). I video restano dove sono, di solito in `Video`: MatchMind ne salva solo il percorso, quindi se ne sposti uno va aggiornato.

## Struttura

```
app/       interfaccia (React + TypeScript, Vite)
engine/    motore locale (Python, FastAPI, ffmpeg, SQLite)
docs/      progettazione
start.sh   avvio (browser) · scripts/make-mac-app.sh: app per Mac (MatchMind.app)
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

Variabili d'ambiente utili: `MATCHMIND_HOME` (cartella dati, default `Dati` accanto al programma se esiste, altrimenti `~/MatchMind`), `MATCHMIND_PORT` (default `8765`).
