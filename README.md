# Trama Match

Applicazione per la video analisi calcistica: tagging manuale e assistito dall'AI su video in camera tattica, montaggio delle clip con grafiche, export e report sulle squadre per lo staff tecnico.

- Progettazione: [docs/PROGETTAZIONE.md](docs/PROGETTAZIONE.md)
- Pulsantiera predefinita: [docs/PULSANTIERA.md](docs/PULSANTIERA.md)

## Stato

| Fase | Contenuto | Stato |
|---|---|---|
| 0 | Fondamenta: gare, import video con riproduzione immediata, salvataggio | ✅ completata |
| 1 | Gara + Analisi manuale: rose, formazioni con i cambi, pulsantiera doppia, timeline, descrittori, export XML/CSV | ✅ completata |
| 2 | Editor (montaggio, fermo immagine, rallenty, dissolvenze, grafiche, disegni in 3D sul campo, lente, banner, clip esterne) + Export video | ✅ completata |
| 3 | Visione: campo, giocatori, tracking, heat map, vista dall'alto; chroma key del campo e sagome dei giocatori nell'editor | ✅ completata |
| 4 | Proposte di tag dall'AI con coda di revisione e misura della qualità | 🟡 in taratura (fasi di gioco ancora da verificare; tiri e cross da migliorare) |
| 5 | Report della squadra analizzata (ultime 5 partite, massimo 3 pagine) in PDF, con dati aperti e sintesi di Claude | ✅ completata |

I numeri e i lavori aperti sono in [docs/STATO.md](docs/STATO.md).

## Avvio sul Mac

Una volta sola, nel Terminale:

```bash
# 1. Homebrew (se non c'è già): https://brew.sh
# 2. Strumenti
brew install ffmpeg node python@3.12 gh
# 3. Accesso a GitHub (il repository è privato): scegli GitHub.com, HTTPS, accesso dal browser
gh auth login
# 4. Scarica il programma nella cartella TramaMatch sulla Scrivania (Programma; i tuoi dati andranno in Dati, separati)
mkdir -p ~/Desktop/TramaMatch/Dati ~/Desktop/TramaMatch/Video && cd ~/Desktop/TramaMatch && gh repo clone PietrarelliStefano/trama-match Programma
# 5. Primo avvio (qualche minuto: prepara motore e interfaccia)
cd ~/Desktop/TramaMatch/Programma && ./start.sh
```

Trama Match si apre nel browser su http://127.0.0.1:8765 (Chrome o Safari). Per chiuderlo: Ctrl+C nel Terminale.

Le volte successive basta il doppio clic su **TramaMatch.command** nella cartella `Programma` (oppure `./start.sh`). Per aggiornare all'ultima versione: `cd ~/Desktop/TramaMatch/Programma && git pull`, poi riavvia.

### App per Mac (consigliata)

Per avere Trama Match come un'app vera (doppio clic da Applicazioni o Launchpad, icona nel Dock, finestra sua invece del browser, ⌘Q per chiudere), una volta sola:

```bash
cd ~/Desktop/TramaMatch/Programma && ./scripts/make-mac-app.sh
```

Crea `Trama Match.app` in Applicazioni (o in `~/Applications`). Serve il compilatore (`xcode-select --install`). Alla prima apertura il Mac può chiedere l'accesso alla Scrivania: clicca Consenti. L'app usa la cartella `Programma`: dopo un `git pull` basta riaprirla, si aggiorna da sola. Se sposti la cartella, rifai l'app. Senza Terminale i messaggi finiscono in `Dati/log` (`avvio.log`, `trama-match.log`). Il browser resta disponibile con `./start.sh`.

I dati delle gare stanno in `Dati/progetti`, separati dal codice: aggiornare non li tocca.

### Dalla cartella MatchMind a TramaMatch (una volta sola)

Chi ha ancora `~/Desktop/MatchMind` (il nome di prima) la sposta così, con il programma chiuso (dettagli in `docs/RINOMINA.md`):

```bash
cd ~/Desktop/MatchMind/Programma && git pull && ./start.sh --prepare
python3 scripts/sposta-cartella.py --prova
python3 scripts/sposta-cartella.py
cd ~/Desktop/TramaMatch/Programma && ./start.sh --prepare && ./scripts/make-mac-app.sh
```

`--prova` dice quante gare e quanti percorsi cambiano e quali video mancano già oggi, senza scrivere nulla. Lo spostamento fa prima una copia di sicurezza dei dati piccoli (`Dati-copia-AAAA-MM-GG.zip` sulla Scrivania), aggiorna i percorsi dei video nelle gare e controlla che si aprano tutti, altrimenti rimette tutto com'era. `make-mac-app.sh` toglie `MatchMind.app` e crea `Trama Match.app`: alla prima apertura consenti la Scrivania. Per tornare indietro: `python3 scripts/sposta-cartella.py --annulla`.

L'app ha la sua barra dei menu: **File**, **Vai** (le cinque pagine, ⌘1…⌘5), **Analisi** e **Aiuto**, con l'elenco delle scorciatoie. Nel browser (`./start.sh`) la barra non c'è: restano le scorciatoie da tastiera.

### Pre-analisi AI (facoltativa)

Una volta sola, con la connessione attiva (circa 15 minuti; poi funziona offline):

```bash
./scripts/install-ai.sh
```

Scarica tre modelli aperti (rilevamento di giocatori, arbitro e pallone; punti del campo; sagome delle persone) e li converte per ONNX Runtime in `Dati/models`. Se ne hai già alcuni scarica solo quelli che mancano: dopo un aggiornamento basta rilanciarlo. Lo strumento di conversione resta in una cartella temporanea e viene cancellato alla fine. Sul Mac i modelli girano con Core ML (GPU e Neural Engine).

Nella pagina Analisi, scheda **AI**: avvia la pre-analisi, controlla l'affidabilità, associa i colori delle maglie alle squadre, mostra i rilevamenti sul video, il mini-campo e le heat map.

Poi, nella scheda **Proposte**, l'AI propone possesso, transizioni e fasi (costruzione, sviluppo, pressing, blocco). **Regole** apre le soglie in metri e in secondi con cui decide: sono impostazioni tue, con un'anteprima sulla gara, e si applicano senza rifare la pre-analisi.

Il modello delle sagome (`yolo11s-seg`, licenza AGPL-3.0: va bene per uso personale, da rivedere se Trama Match venisse distribuito) serve all'editor, per tenere i giocatori davanti ai disegni. Senza, l'app funziona con regole sul colore, meno precise; con, l'export è più lento se il disegno copre molti giocatori.

### Dati delle partite (richiede Internet)

Rose, cambi, gol e cartellini arrivano da ESPN quando colleghi la partita nella pagina Gara. Formazioni e posti in campo arrivano anche da FotMob: all'apertura di Analisi, se la gara ha la data, vengono cercati una sola volta e restano salvati nella gara. Sono servizi non ufficiali: se non rispondono l'app continua con ciò che ha già.

### Report (richiede Internet)

La pagina Report crea un PDF di massimo 3 pagine su una squadra (di base quella analizzata nella gara) dalle sue ultime 5 partite: dati aperti (ESPN, xG e PPDA da Understat), le tue analisi in Trama Match e una sintesi scritta da Claude. Per la sintesi serve una chiave API di Anthropic (platform.claude.com → Settings → API keys): si incolla nella pagina e resta salvata solo sul Mac.

I dati delle gare sono salvati in `Dati/progetti` (una cartella per gara). I video restano dove sono, di solito in `Video`: Trama Match ne salva solo il percorso, quindi se ne sposti uno va aggiornato.

## Struttura

```
app/       interfaccia (React + TypeScript, Vite)
engine/    motore locale (Python, FastAPI, ffmpeg, SQLite)
docs/      progettazione
start.sh   avvio (browser) · scripts/make-mac-app.sh: app per Mac (Trama Match.app)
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

Variabili d'ambiente utili: `TRAMA_MATCH_HOME` (cartella dati, default `Dati` accanto al programma se esiste, altrimenti `~/TramaMatch`), `TRAMA_MATCH_PORT` (default `8765`). I nomi di prima (`MATCHMIND_*`) si leggono ancora.
