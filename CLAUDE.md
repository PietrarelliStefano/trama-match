# MatchMind: note per lo sviluppo

App di video analisi calcistica per un match analyst (uso personale, Mac M1 Pro 16 GB). La progettazione approvata è in `docs/PROGETTAZIONE.md` e la pulsantiera in `docs/PULSANTIERA.md`: rispettale, e aggiornale quando una decisione cambia.

**Prima di iniziare leggi `docs/STATO.md`**: come si lavora con l'analista, a che punto è la taratura dell'AI (con la partita di riferimento e gli strumenti in `scripts/eval/`), lavori aperti ed errori da non ripetere. Aggiornalo alla fine di ogni blocco di lavoro.

## Flusso dell'app
Video → riconoscimento partita (nome file + ESPN: `espn.guess_from_name`, `NewMatchDialog`) → rose, cambi, minuti, loghi → pre-analisi AI + tracking/eventi esterni → clip e tag dell'analista → report della squadra analizzata sulle ultime 5 partite, massimo 3 pagine.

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

## Tagging (fase 1)
- Logica pura e testata in `app/src/analysis/`: `codebook.ts` (pulsantiera), `perspective.ts` (lettura dal punto di vista della squadra analizzata), `tagging.ts` (operazioni → ops), `derive.ts` (valori calcolati), `exporters.ts`.
- Gli eventi sono neutri (`owner` = chi fa l'azione; `attack_phase` / `defense_phase`); i nomi non si salvano mai, si derivano.
- Ogni azione utente = un batch di ops (`AnalysisStore`): applicato subito in locale, salvato in ordine, annullabile come un passo.
- Momenti: segmenti continui ed esclusivi; quello in registrazione ha `end == start`. I codici `oneTouch` (con `lead`/`lag`) creano invece una clip fissa attorno all'istante e chiudono il momento aperto al suo inizio.
- Partita intera in un video (parte `ALTRO`): `video.second_half` (migrazione v6); `derive.matchMinute` riparte da 46', `ai.alignHalves` ribalta le posizioni del 2° tempo all'arrivo dell'analisi e `TopDownView` (`flipFrom`) le ridisegna come nel video.
- Eventi ESPN sul video: `derive.periodStart` / `placeMatchEvents` (stessi segni di Gara dell'importazione), riga "Partita" della `Timeline` (`marks`, clic = salto 12 s prima), tiri ESPN contro tiri AI in `quality.benchmarkEspn` (±25 s).
- In Analisi ogni video si apre dopo l'ultimo tag confermato, altrimenti al calcio d'inizio (`derive.startTime`).
- Il tag non seleziona nulla (l'inspector si apre solo da elenco o timeline). I tasti della pulsantiera sono catturati su `window` in fase di cattura con `stopPropagation`, così le estensioni del browser (es. controllo velocità su S/D) non li ricevono.

## Editor ed export (fase 2)
- `app/src/editor/`: `model.ts` (sequenza = documento JSON con clip, fermi immagine e grafiche agganciate alla clip), `graphics.ts` (disegno su canvas, unico per anteprima ed export), `plan.ts` (piano di render: livelli PNG solo quando la grafica cambia), `Viewer.tsx` (due `<video>` alternati + canvas), `SequenceTimeline.tsx`.
- Le sequenze si salvano intere (`PUT /sequences/{id}`), con annulla/ripeti lato interfaccia.
- Grafiche (funzioni portate da Barbis Clone): strumenti Freccia/curva, Linea, Cerchio (`disc`: riquadro attorno al giocatore), Rettangolo, Zona (`circle`: ellisse centro+bordo), Collega (`zone`: a clic o a mano libera), Zona collegata (pallini + linee, stesso `group`), Faretto, Mano libera, Testo, Cronometro. Stili: anello, luce che ruota, faro 3D, flash, etichetta, rotazione. Le animazioni usano `fadeIn`/`fadeOut`; niente `ctx.filter` (manca nella finestra WKWebView).
- Tracciamento: `Graphic.tracks` (fotogrammi chiave per punto) in **tempo del video** (`trackClock`), così tagli e rallenty non staccano la grafica dal giocatore; sul fermo immagine è il tempo locale. Le forme si muovono in blocco col punto 0 (`movesAsBlock`). Linee e aree si agganciano ai pallini con `anchors` (seguono da sole e si fermano al bordo). `POST /videos/{id}/track-points` → `vision/pointtrack.py`: traccia della pre-analisi se c'è un giocatore nel punto, altrimenti tracker MIL sull'immagine.
- Sotto ai giocatori (`Graphic.under`, predefinito tranne testo e cronometro): nell'anteprima `playerMask.ts`, nell'export `vision/playermask.py` e `render._composite_under`, stesso algoritmo da tenere allineato: dentro i box della pre-analisi è giocatore ciò che si scosta dal colore del prato locale (mediana del bordo del box). Una regola fissa sul "verde" non funziona: le maglie gialle risultano verdi. Senza pre-analisi il disegno resta sopra. Il faretto, quando scurisce, sta in due livelli: il buio sopra tutti, cono e luce sotto.
- Sul campo in 3D (`Graphic.ground` = istante del video a cui si riferiscono i punti; predefinito tranne testo e cronometro): le forme sono definite in metri sul prato e proiettate con `ground.ts` (`GroundView`, da `GET /videos/{id}/ground` → `vision/ground.py`), quindi hanno la prospettiva dell'immagine e restano ferme sul terreno quando la telecamera si muove. Le modifiche partono da `rebase` (punti riscritti nell'immagine a schermo). Le omografie della pre-analisi lavorano su 1280×720 e alcune sono sbagliate: `ground.py` le controlla sulle linee bianche (`MIN_ALIGN`), le riadatta, scarta quelle ancora storte, leviga e riempie i buchi dentro un'inquadratura; senza calibrazione il disegno resta piatto. Il disegno sta tutto nel codice TS, comune ad anteprima ed export.
- Faretto: `darken` (scurisci il resto), predefinito spento; i vecchi faretti senza cono continuano a scurire.
- Clip esterne: video con `part = "CLIP"`: fuori da `project.videos` (quindi da Gara, Analisi e dati), in `project.clips`, usabili solo nel montaggio con tutte le operazioni. Il file resta dov'è.
- Un elemento può essere `card` (cartello titolo, senza video). Le grafiche che cambiano a ogni fotogramma danno un PNG per fotogramma: si inviano uno alla volta (`/export-layers`) e `render.py` li legge come una sola sequenza (`ffconcat`), mai un input ffmpeg per livello.
- `engine/matchmind/render.py`: ogni elemento → segmento uniforme con grafiche (ffmpeg), poi unione (copia se solo stacchi, `xfade`/`acrossfade` con dissolvenze). Un export fallito non lascia file a metà.
- Cartello titolo (`CardItem.title`, pulsante «Titolo»): `graphics.drawTitleCard`, opaco, quindi copre lo sfondo del cartello fatto dal motore. Lo stemma è un data URL dentro la sequenza (`logoDataUrl`, massimo 1200 px): parte dal logo ESPN della squadra analizzata e si può sostituire con un file. Gli autori restano in `localStorage` per il cartello successivo. `titleAssets` aspetta font e stemma prima di disegnare per l'export. Niente `ctx.letterSpacing`: `fillSpaced` disegna lettera per lettera, uguale in ogni WebKit.
- Banner (`SequenceDoc.banner`, interruttore «Banner» nell'editor): fascia in basso su clip e fermi immagine, disegnata da `graphics.drawBanner` nello stesso livello delle grafiche sopra (un PNG per clip). `model.bannerInfos` calcola numero e totale: i cartelli e le clip nascoste non contano, tagli e fermi immagine della stessa azione tengono il numero. Titolo = etichetta della clip, descrizione = nota del tag, entrambi modificabili (`banner_title`, `banner_text`). Font inclusi con `@fontsource` e attesi con `bannerFonts` prima di disegnare per l'export. Le "Clip dai tag" non hanno banner perché non stanno in una sequenza.
- Coordinate delle grafiche normalizzate sul fotogramma 16:9; i video con altro formato vengono centrati con bande nere, uguale in anteprima ed export.
- Layout: nelle griglie, i figli che contengono timeline o elementi larghi vogliono `min-width: 0` e colonne `minmax(0, 1fr)`, altrimenti si allargano all'infinito.

## Visione (fase 3)
- `engine/matchmind/vision/`: `pitch.py` (29 punti del campo, calibrazione), `lines.py` (calibrazione adattata alle linee bianche), `ball.py` (pallone in gioco vs palloni di riserva), `detect.py`, `track.py`, `teams.py`, `shots.py`, `pipeline.py` (analisi → JSON gzip in `cache/analysis/<video>.json.gz`), `models.py` (modelli in `$MATCHMIND_HOME/models` con `models.json`).
- Oggetti di un campione: `[track, kind, team, x1, y1, x2, y2, [x m, y m] | null]` (box normalizzato; team 0/1 = cluster maglia, -1 ignoto, -3 arbitro). Il cluster diventa squadra solo tramite `team_map` (+ `home_attacks` facoltativo).
- Interfaccia in `app/src/ai/`: `ai.ts` (logica pura testata), `pitchCanvas.ts`, `AiPanel.tsx`, `DetectionOverlay.tsx`, `HeatmapDialog.tsx`, `TopDownView.tsx` (vista dall'alto e fermo immagine PNG), `phases.ts` (intervalli dei momenti taggati per le heat map per fase), `useVideoAnalysis.ts`.
- Squadre per traccia in `pipeline._assign_teams` (a tratti, con divisione delle tracce: id + `SPLIT_OFFSET`) e `_keepers_and_assistants`. Arbitri (team -3) mai disegnati sul campo 2D.
- Calibrazione: `lines.sane` scarta le omografie impossibili (l'erba inquadrata deve finire sul campo come area, non come punto); il fit sulle linee può cadere in soluzioni degeneri con punteggio perfetto, per questo `lines.refine` riceve la `region` d'erba e non può cambiarne l'area oltre `AREA_FACTOR`. Lato interfaccia `ai.dropBadPositions` pulisce le analisi già fatte (giocatori ammassati in un punto o quasi tutti fuori dal campo).
- Per verificare la calibrazione disegna le linee del modello sui fotogrammi **letti con `read_frames`** (estrarli con `ffmpeg -ss` dà fotogrammi diversi).
- Replay: `vision/overlay.py` (tabellone che sparisce, con stacchi di regia all'inizio e alla fine; mai all'inizio o alla fine del video); i campioni replay hanno `shot: "replay"` e niente oggetti.
- Proposte AI (fase 4): `app/src/ai/proposals.ts` (regole → momenti neutri `origin: "ai"`, `status: "proposed"`, con `ai_score`/`ai_reason`), `review.ts` (accetta/scarta/rifai come ops), `ReviewQueue.tsx`. Solo `isConfirmed` conta come tag: filtra sempre con quello.
- Eventi dalla traiettoria del pallone (`proposals.ballEvents`): tiro, cross, ingresso in area, sul percorso plausibile (`plausible`: via i salti > 35 m/s) e solo se il pallone parte dai piedi di un giocatore (niente bordi dell'immagine). Contropiede: palla +20 m e nell'ultimo terzo entro 9 s. `proposals.stoppages`: gioco fermo (giocatori sotto 1,5 m/s e palla ferma o non vista per 4 s) spezza i tratti di gioco: niente proposte dentro, la ripresa non è un recupero. Clip tattiche mai sotto `MIN_CLIP_S` (8 s): la transizione parte `TRANSITION_LEAD_S` (3 s) prima del recupero e accorcia il segmento precedente (aggiornando `ai_original`).
- `ai.attackDirection`: voto campione per campione tra le due squadre (mai rispetto alla metà campo: sulla partita intera sbaglia), salvo `home_attacks` confermato.
- Qualità AI: ogni proposta salva `ai_original` (migrazione v7); `quality.ts` confronta con le decisioni dell'analista (giuste, tempi corretti, cambiate, scartate, non proposte), `QualityDialog.tsx` dalla scheda Proposte.
- Dati esterni (`engine/matchmind/external/`): `load.py` legge con kloppy (Metrica, SkillCorner, StatsBomb, Sportec) in campo 105×68 con orientamento `HOME_AWAY` (casa attacca a destra nel 1° tempo, poi cambio campo, come in un video); `convert.py` → documento di analisi (stesso formato della pre-analisi, box a zero) e tag `origin: "import"`, sincronizzati con calcio d'inizio / inizio 2° tempo; `importer.py`; `samples.py` (partita di esempio Metrica con video segnaposto). Interfaccia: `ExternalDataPanel.tsx` in Gara, "Partita di esempio" in Gare, confronto AI ↔ eventi importati in `QualityDialog` (`quality.benchmark`).
- I modelli non sono nel repo: `scripts/install-ai.sh`. Senza modelli l'API risponde 409 e l'interfaccia spiega come installarli.

## Report (fase 5)
- Motore: `opendata/` (football-data.co.uk, Understat, nomi squadre, `lineups.py` (Understat, riserva), `espn.py` per rose con numeri, ruoli, panchina, cambi, minuti e loghi (servizio non ufficiale `site.api.espn.com`, loghi da `a.espncdn.com` in `cache/loghi`, partita e loghi salvati nel progetto: migrazione v8; `match_events` = gol, cartellini, cambi e tiri/corner/fuorigioco della cronaca, in secondi dal calcio d'inizio del tempo), cache in `cache/opendata`), `claude.py` (chiave in `segreti.json` con permessi 600, mai restituita; Claude Opus 5.5 con output JSON a schema e `fallbacks: "default"`), `report_pdf.py` (PDF ReportLab da blocchi), `reports.py` (un JSON per report in `$MATCHMIND_HOME/report/<id>/`).
- Report della squadra analizzata (default: `analysis_team` della gara) sulle ultime 5 partite da ESPN (`espn.team_form` → `GET /api/espn/team-form`, con xG/PPDA Understat), **massimo 3 pagine**: `report_pdf.build(..., max_pages)` rimpicciolisce e accorcia le tabelle finché ci sta; il titolo accetta `logo` (data URL).
- Interfaccia `app/src/report/`: `aggregate.ts` (somma dal punto di vista della squadra del report, solo tag confermati), `compose.ts` (dati per Claude e blocchi per anteprima/PDF, impaginati in 3 pagine), `inputs.ts` (`newDoc`, collegamento partite ↔ gare) + `names.ts`, `ReportPage.tsx`, `ReportPreview.tsx`.

## Comandi
- Test motore: `engine/.venv/bin/pytest -q engine`
- Test e build interfaccia: `cd app && npm test && npm run build` (`tsc -b` per i tipi)
- Avvio: `./start.sh` (browser; `--prepare` prepara ed esce) · app per Mac: `scripts/make-mac-app.sh` crea `MatchMind.app` (avviatore compilato e firmato → `launcher.sh`, che usa questa cartella, `start.sh --prepare`, poi `python -m matchmind.desktop` con la copia `MatchMind-python` del Python di base, così il Mac la vede come MatchMind e non come Python: motore in un thread + finestra pywebview/WKWebView, extra `desktop`; log in `$MATCHMIND_HOME/log`; la cartella dati è `Dati` accanto al programma, se esiste, altrimenti `~/MatchMind`) · sviluppo: `./dev.sh`

## Note
- Il Chromium di Playwright non decodifica H.264: per provare la riproduzione nei test usa un WebM (VP9).
- Scorciatoie: player (spazio, frecce, `,` `.`, J/K/L), pagine (⌘1…⌘5), Analisi: lettere = momenti, ⇧ + lettera = palle inattive contro, cifre = eventi (⇧ = avversario), ⌥ + cifra = descrittori, Tab = gruppo successivo, `/` giocatori, `[` `]` inizio/fine, Invio riproduci, Canc elimina, ⌘Z / ⇧⌘Z. Coda proposte (scheda attiva, proposta selezionata): ← → scorri, A accetta, E accetta e modifica, X scarta, Invio riproduci.
