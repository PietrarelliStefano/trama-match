# Stato del lavoro

Il punto della situazione per chi riprende il progetto (una nuova sessione di Claude o l'analista).
`CLAUDE.md` dice com'è fatto il programma, `PROGETTAZIONE.md` perché; qui: a che punto siamo,
come si lavora con l'analista, cosa è stato tarato e con quali numeri, cosa resta aperto.
Aggiornato al **4 novembre 2026**: tienilo aggiornato alla fine di ogni blocco di lavoro.

## Come si lavora

- **L'analista** usa MatchMind per lavoro, da solo, su un Mac M1 Pro 16 GB. Scrive in italiano e va risposto in
  italiano, senza gergo tecnico superfluo; segnala i problemi guardando le clip ("37:20 propone consolidamento ma…"):
  partire sempre dal minuto e dal caso concreto.
- **Sul Mac**: tutto in `~/Desktop/MatchMind`: `Programma` (clone di GitHub), `Dati` (gare, report, modelli, log,
  `segreti.json`), `Video`. Aggiorna con `cd ~/Desktop/MatchMind/Programma && git pull --ff-only`, poi riapre l'app (`MatchMind.app`, creata da
  `scripts/make-mac-app.sh`) o `./start.sh` (browser). Dopo un cambio delle regole AI: Proposte → "Rifai le proposte".
- **Sviluppo in cloud**: si lavora su `main` e si fa il push a fine di ogni modifica (la sessione cloud è temporanea:
  ciò che non è su GitHub si perde). Commit con identità `Claude <noreply@anthropic.com>` (lo richiede il controllo
  dell'ambiente) e le righe di attribuzione richieste. Mai nomi di modelli nei commit o nel codice.
- **Chiave API di Claude**: si inserisce solo nella pagina Report dell'app, mai in chat.
- **File dall'analista**: per tarare l'AI manda uno zip della gara (`project.db` + `cache/analysis/`), creato dal
  Terminale; il video non serve.

## Stato delle funzioni (novembre 2026)

Tutte le fasi della progettazione sono in uso: Gara (nuova gara dal video, ESPN per rose/cambi/minuti/loghi, dati
esterni), Analisi (pulsantiera, timeline con eventi ESPN, pre-analisi AI, proposte, coda di revisione, Qualità AI),
Editor ed Export, Report (squadra analizzata, ultime 5 partite da ESPN + Understat, sintesi di Claude, PDF di massimo
3 pagine), app per Mac con finestra nativa.

## Taratura delle proposte AI

**Partita di riferimento**: Frosinone–Sassuolo 4-2, Serie A, 16/10/2026 (ESPN `serie_a` / `401874959`), video intero
dalla telecamera tattica (parte Altro, calcio d'inizio 2,838 s, 2° tempo da 2784,061 s), cluster maglie
`0 = Sassuolo (ospiti)`, `1 = Frosinone (casa)`; nel 1° tempo il Frosinone attacca a **sinistra**. Analisi AI: 28.850
campioni, 99% calibrati, palla vista nel 76%. I file sono sul Mac dell'analista; come riferimento si usa la cronaca ESPN.

**Strumenti** (`scripts/eval/`, misurano il codice vero dell'app):

```bash
engine/.venv/bin/python scripts/eval/espn_reference.py <gara>/project.db /tmp/riferimento.json
cd app && npx vite-node ../scripts/eval/proposals.ts -- <gara>/cache/analysis/<video>.json.gz /tmp/riferimento.json <inizio 2° tempo> 0=away,1=home v
```

**Risultati** (cronaca ESPN: 35 tiri, 6 gol, 84 interruzioni, 3 "fast break"):

| Cosa | All'inizio | Ora |
|---|---|---|
| Direzione d'attacco | uguale per le due squadre (Frosinone letto al contrario) | giusta (voto tra squadre, 91% dei campioni) |
| Tiri | 6 giusti su 12, 5 trovati su 35 | 15 giusti su 24 (63%), 15 trovati (43%) |
| Contropiedi | 124 | 20 (i 2 fast break veri inclusi) |
| Ingressi in area | 134 | 40 |
| Clip tattiche | 90 minuti, molte sotto 8 s | 59 minuti, mediana 15 s (possesso) e 13 s (transizione) |
| Gioco fermo | non riconosciuto | 77 delle 84 interruzioni ESPN prese, 2 tiri su 35 dentro una pausa |
| Proposte in tutto | 578 | 314 |

Sui dati aperti Metrica (partita 3): tiri 13 giusti su 23, 13 trovati su 20.

**Cosa è stato deciso, e perché** (dettagli in `PROGETTAZIONE.md` §6.6):
- La direzione d'attacco si stima confrontando le due squadre campione per campione, mai rispetto alla metà campo.
- Tiri, cross e ingressi in area si leggono sul percorso plausibile della palla (scartati i salti > 35 m/s: palloni di
  riserva e rilevamenti sbagliati); il tiro non richiede il possesso già assegnato.
- Contropiede: palla +20 m e nell'ultimo terzo entro 9 s da un recupero fuori dall'ultimo terzo.
- Clip tattiche mai sotto 8 s; la transizione parte 3 s prima del recupero (richiesta dell'analista: "le clip di tattica
  sono troppo corte").
- Gioco fermo (giocatori sotto 1,5 m/s, palla ferma o non vista, almeno 4 s): niente proposte, la ripresa non è un
  recupero (richiesta dell'analista: "confondi situazioni dove la palla sta ferma con ripiegamento, sviluppo alto…").

## Grafiche da Team Studio

Modello: il video `Team Studio Lazio FNP.mp4`. Fatto: banner sulle clip e cartello titolo con stemma (colori fissi per ora). Da fare: cartello formazione (da ESPN ma modificabile, perché nel modello è una formazione probabile), poi un tema unico per colori e intestazione.

## Editor e Barbis Clone

L'editor ha ora le funzioni di montaggio e disegno di Barbis Clone (`~/Desktop/BarbisClone`, elenco in `CLAUDE.md`).
"Segui il giocatore" misurato su Frosinone–Sassuolo (24 tratti da 6 s, confronto con le tracce AI): tracker MIL a piena
risoluzione entro 50 px a fine tratto nel 75% dei casi (circa 13 s per punto); a metà risoluzione 54–62% e non più veloce;
un algoritmo su misura con confronto di sagome si è fermato al 46% ed è stato scartato. CSRT, usato da Barbis, non c'è nel
pacchetto OpenCV del motore. Se c'è la pre-analisi si usano le sue tracce (immediate): non sono misurate contro un riferimento
indipendente, solo controllate a occhio su una clip.

Disegni sotto i giocatori: controllati a occhio su fotogrammi veri (maglie gialle e verdi, arbitro, anche su una clip esterna), non misurati. Limiti noti: chi la pre-analisi non vede finisce sotto il disegno, e nei box una linea bianca o un'ombra forte può restare davanti.

Disegni sul campo in 3D, misure su Frosinone–Sassuolo: la calibrazione della pre-analisi combacia con le linee in circa 11 inquadrature su 12 (a occhio); quelle sbagliate hanno punteggio di allineamento vicino a 0,1 contro circa 0,4 delle buone, per questo `ground.py` le ricontrolla (circa 2–4 s per 10–13 s di clip). Tremolio di un punto fermo sul campo: mediana 1 px a 1080p, 0,4 px dopo la levigatura (95° percentile 6,7 → 2,3 px).

## Lavori aperti

1. **Fasi di gioco** (transizioni, pressing alto / blocco medio / blocco basso, costruzione): non verificabili con ESPN.
   Servono le decisioni dell'analista (accetta / scarta / correggi in coda) su almeno 15–20 minuti, poi uno zip della
   gara: "Qualità AI" e `quality.ts` danno precisione per tipo.
2. **Cross**: 5 trovati su 24 reali (ESPN box score: 12 per squadra). A 5 campioni al secondo la palla in aria si perde.
3. **Tiri**: mancano soprattutto quelli da fuori area e i respinti (la palla si perde prima della porta).
4. **Gioco fermo**: copre circa un quinto della partita contro circa il 40% reale; mancano i primi secondi dopo
   un'uscita (la palla non è mai rilevata oltre le linee).
5. **Dati evento a pagamento**: se l'analista avrà Opta (Stats Perform) o Wyscout (Hudl), aggiungere il formato in
   `external/load.py` (kloppy li legge) con un file di prova vero, e sincronizzare da solo i dati con il video facendo
   combaciare gol e tiri.
6. Idee rimandate: portieri nel 2° tempo dei video interi, importazione in un lavoro in background, partita di esempio
   StatsBomb (360), metriche nel tempo (compattezza), validazione delle fasi con SkillCorner.

## Errori da non ripetere

- La finestra dell'app (WKWebView) può tenersi in cache `index.html` e riaprire una versione vecchia senza chiedere nulla al motore. Ora la pagina esce con `Cache-Control: no-cache` e la finestra apre `/?v=<data della build>`. Per capire quale versione gira: cerca `GET /assets/index-` in `Dati/log/matchmind.log`.
- `pkill -f <schema>` dentro un comando Bash uccide anche la shell che lo esegue: `for p in $(pgrep -f "[u]vicorn"); do kill $p; done`, in un comando separato.
- Il Mac ha bash 3.2: `"$VAR…"` (carattere non ASCII subito dopo il nome) dà "unbound variable"; scrivere `${VAR}…`.
- Il python del venv rilancia quello dentro `Python.app`, e il Mac lo considera un'altra app (`org.python.python`: seconda icona nel Dock, altra finestra a ogni clic). `MatchMind.app` ne tiene una copia (`MatchMind-python`, con `__PYVENV_LAUNCHER__`), rinnovata se Python cambia. Dopo una modifica al lanciatore va rifatta l'app con `scripts/make-mac-app.sh`. Scorciatoie provate nella finestra nativa: ⌘1…⌘5, ⌘Z, ⇧⌘Z ok.
- La Scrivania è protetta da macOS: a un'app il cui eseguibile è uno script l'accesso viene negato senza chiedere nulla (`Operation not permitted`). Per questo `MatchMind.app` ha un piccolo avviatore compilato e firmato (`MatchMind` → `launcher.sh`) e dichiara `NSDesktopFolderUsageDescription`. Prima di spostare i file in una cartella protetta, provare l'app su una copia.
- Un'app aperta dal Finder non ha il PATH del Terminale: il lanciatore aggiunge `/opt/homebrew/bin` e nvm.
- Dal cloud Understat può essere bloccato (connessione chiusa): il report lo segnala e va avanti; sul Mac funziona.
- ESPN non accetta intervalli di date nello scoreboard: un giorno alla volta, o il calendario della squadra.
- Il Chromium di Playwright non riproduce H.264: per le prove usare video VP9 (WebM).
- La pre-analisi su un video intero va letta con `alignHalves` (2° tempo ribaltato); il mini-campo e la vista dall'alto
  lo rigirano per restare come nel video.
