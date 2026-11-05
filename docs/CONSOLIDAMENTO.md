# Consolidamento di MatchMind: difetti e miglioramenti

Revisione del 5 novembre 2026 sul commit `953e231`. Prima della revisione: 243 test dell'interfaccia e 118 del motore
superati, `tsc` senza errori. «Riprodotto» = provato con uno script o un test; gli altri sono letti nel codice e
deterministici.

**Esito (5 novembre 2026, commit a06cf21…4d792f1): corrette tutte le voci delle sezioni A, B, C ed E e quasi tutta la D**,
con un test per ogni difetto (interfaccia 284 test, motore 176). Restano: stato del lavoro sulle card delle Gare
(serve un campo nuovo nel motore), campo data e selettore file nativi nella lingua del sistema. Le regole nuove sono
in `CLAUDE.md` («Regole aggiunte col consolidamento»).

## A. Da correggere subito (blocchi, dati persi, export sbagliati)

| # | Dove | Difetto | Cosa succede | Correzione | Riprod. |
|---|---|---|---|---|---|
| A1 | `media.py:152` (`make_proxy`), `render.py:172` (`_run`), `vision/frames.py:22` | stderr di ffmpeg in `PIPE` letto solo alla fine (o mai) | Un video con errori di decodifica scrive >64 KB di avvisi: ffmpeg si ferma, il lavoro resta «in corso» per sempre e, con un solo worker, si fermano anche tutti i proxy, le analisi e gli export dopo | `stderr=DEVNULL` + `-loglevel error`, oppure un thread che svuota stderr tenendo la coda per il messaggio; `try/finally` con `proc.kill()` | sì (tutti e tre) |
| A2 | `jobs.py:57`, `desktop.py:127` | Alla chiusura il lavoro in corso non si ferma | Chiusa la finestra durante un'analisi, il processo resta vivo e invisibile; riaprendo parte un secondo motore che rimette in coda la stessa analisi: due pipeline insieme sui 16 GB, sullo stesso file | Flag di annullamento letto nei callback di avanzamento, `terminate()` del sottoprocesso, `os._exit(0)` dopo un join con timeout | sì |
| A3 | `render.py:160`, `:221`, `media.probe` | Aspetto dei pixel (SAR) e rotazione ignorati | Video HDV 1440×1080 o TV SD 720×576: nel browser 16:9 pieno, nell'export schiacciato con bande nere, grafiche e maschere fuori posto | Filtro che inizia con `scale=iw*sar:ih,setsar=1`; `probe` restituisce le dimensioni di visualizzazione | sì |
| A4 | `report/inputs.ts:57` | Il report usa la pre-analisi senza `alignHalves` né `dropBadPositions` | Sulle partite intere le heat map FP/FNP del PDF mettono il 2° tempo nella metà sbagliata | Stessa preparazione di `useVideoAnalysis`, in una funzione comune | sì |
| A5 | `db.py:201` | Migrazioni non atomiche (`executescript` fa commit da solo) | Una migrazione interrotta lascia la colonna aggiunta e la versione vecchia: a ogni apertura «duplicate column» e la gara sparisce dall'elenco senza messaggi | `BEGIN; … ; UPDATE meta …; COMMIT;` dentro lo script | sì |
| A6 | `vision/overlay.py:49` | Il ritaglio è una vista sull'intero fotogramma | ~58 KB per campione: ~1,6 GB su una partita intera solo per cercare i replay | `.copy()` sul ritaglio (anche in `_find_graphics`) | sì |
| A7 | `render.py:418` (`join_segments`) | Offset delle dissolvenze dalla durata nominale, segmenti arrotondati al fotogramma | Con molte clip e dissolvenze l'audio va avanti rispetto al video (128 ms con 12 clip) | Durate quantizzate a `round(len·fps)/fps` ovunque, audio tagliato alla stessa durata | sì |
| A8 | `render.py:492`, `jobs.py:112`, `api/app.py:536` | File e cartelle lasciati dagli export falliti | `.mp4` troncato col nome giusto dopo ⌘Q/crash; `cache/export/<id>` da centinaia di MB mai pulito; un nome file non valido lascia un export «In attesa» che non parte mai | Scrivere su `.part.mp4` e poi `replace`; `finally: rmtree(workdir)`; validare prima di `create_export` | sì |
| A9 | `report/ReportPage.tsx:133` | Il salvataggio ritardato del report è annullato allo smontaggio | Note scritte e cambio di report o pagina entro 0,7 s: testo perso | Salvare subito allo smontaggio (ultimo doc in un ref) | no |
| A10 | `analysis/Inspector.tsx:139` + `Timeline.tsx:163` | La nota si salva al blur, ma la timeline cambia selezione prima | Nota del tag A persa o scritta sul tag B | Salvare legando la nota all'id del tag in cui è stata scritta | no |
| A11 | `editor/useSequences.ts:41` + `ExportPage.tsx:41` | PUT del montaggio non in fila; Export legge prima del salvataggio e apre sempre la prima sequenza | Ultima modifica persa al ricaricamento; ⌘5 subito dopo una modifica esporta la versione vecchia o «Montaggio 1» invece di quello aperto | Salvataggi in catena; `await flush()` prima di cambiare pagina; passare l'id della sequenza a Export | no |
| A12 | `report_pdf.py:74` | Helvetica non ha ć, č, ğ, ł, ș… | «Vlahović» → «Vlahovi■», «Çalhanoğlu» → «Çalhano■lu» nel PDF | Includere nel motore un TTF Unicode (es. DejaVu Sans o Inter in TTF: ReportLab ha solo Vera, che non ha questi caratteri) e registrarlo | sì |
| A13 | `opendata/espn.py:411` (`team_form`) | Una sola partita senza formazioni fa fallire tutto | Una gara di Coppa o di B senza rose ESPN toglie al report tutte e 5 le partite (502) | `try/except` per partita, con avviso in `warnings` | sì |

## B. Difetti medi

- **Rose, id di casa sulle righe ospite** (`RosterPanel.tsx:121`): modifica alla rosa di casa e cambio scheda entro 600 ms → la rosa ospite non si salva più fino al ricaricamento. Flush in `switchTeam` e timer pulito allo smontaggio.
- **Comandi del menu prima del caricamento** (`lib/commands.ts:51`, `AnalisiPage.tsx:424`): da Gara, «Proponi i tag» apre Analisi e dice «Serve prima la pre-analisi» anche se c'è. Registrare il comando solo a dati caricati.
- **Anteprima: la clip in dissolvenza non si vede** (`Viewer.tsx:226`, `:253`): dopo un cartello o un fermo con grafica sotto i giocatori, la clip che entra resta nascosta per tutta la dissolvenza e poi appare di colpo; l'export è giusto.
- **Tre elementi insieme, due `<video>`** (`model.ts` `layout`): fermo breve tra due dissolvenze → la terza clip compare a metà. Limitare `overlapIn` alla parte libera del precedente (uguale in `render.py`).
- **Campo «Durata» del fermo** (`EditorInspector.tsx` `ei-freeze`): cancellarlo manda 0,5 s e accorcia le grafiche, poi le allunga tutte fino alla fine. Valore locale, conferma su Invio/uscita.
- **Richieste senza fine** (`EditorPage.tsx:89`, `useGroundViews.ts:27`): se `player-boxes` o `ground` falliscono (video tolto, analisi rotta) l'editor le ripete di continuo. Tenere l'errore in cache; `useMemo` sul valore di ritorno.
- **Banner perso in «Una clip per elemento»** (`ExportPage.tsx:101`): la condizione è `source === "sequence"`, deve essere `source !== "tags"`.
- **Maschera export ≠ anteprima** (`render.py:328`, `frontmask.py:70` contro `playerMask.ts:355`): in Python la stabilizzazione (`steadied`) e il `previous` lavorano sulla maschera intera (key + sagome) e senza il limite `KEEP_GAP_S`; in TS solo sulla regola del colore. Vicino alla linea laterale l'export può avere una scia che l'anteprima non ha. Le costanti invece coincidono.
- **Apostrofo nel percorso** (`render.py:405`): `concat.txt` non fa l'escape; con una cartella tipo «Analisi dell'U17» ogni montaggio di soli stacchi fallisce.
- **Portiere del 2° tempo** (`vision/pipeline.py:353`): la squadra «a sinistra» è la media di tutto il video, ma a metà si cambia campo: su partite intere il portiere finisce nella squadra sbagliata. Calcolarla per tempo o in una finestra attorno alla traccia.
- **Cache ESPN/FotMob vecchie** (`espn.py:111`, `fotmob.py:40`): un tabellone salvato prima che la giornata fosse giocata resta valido 30 giorni (FotMob un anno); la partita poi non si trova. Riscaricare se salvato prima della fine del giorno.
- **File temporaneo condiviso** (`opendata/__init__.py:72`): due richieste per lo stesso URL si rubano il `.tmp` → 500 (49 errori su 80 prove). Nome temporaneo unico + `os.replace`.
- **Nessun controllo dell'Host** (`api/app.py:265`): con `./start.sh` nel browser una pagina malevola può usare il DNS rebinding per leggere l'elenco dei file, i video e cancellare gare. `TrustedHostMiddleware(["127.0.0.1", "localhost"])`.
- **Proposte AI lente** (`proposals.ts:296`, `:697`, `ReviewQueue.tsx:87`): `propose` ~5 s su 28k campioni sul thread principale; con Qualità AI aperta si rifà a ogni ridisegno. Ricerca binaria in `lastSeen`, `reaches` limitato a `SHOT_FLIGHT_S`, benchmark calcolato una volta, `propose` nel worker esistente.
- **`report_pdf.build` con variabili globali** (`report_pdf.py:169`): due PDF insieme si mescolano gli stili; oltre l'ultimo passo il PDF esce con più di 3 pagine senza avviso (5 in prova); errori di ReportLab diventano un 500 generico.

## C. Difetti minori

- `isTyping` (`AnalisiPage.tsx:45`, `EditorPage.tsx:28`, `VideoPlayer.tsx:29`) considera digitazione anche checkbox, slider e select: dopo «Segui» o lo zoom la pulsantiera e ⌘Z non rispondono; con il select del modulo attivo «4» può cambiare il modulo. Solo input di testo, `TEXTAREA`, contentEditable.
- Annulla dell'editor riempito da slider, colori e testo (`EditorInspector.tsx`): un trascinamento = decine di passi su 100; «Pressing alto» = 13 ⌘Z. Unire le modifiche alla stessa proprietà entro ~1 s.
- `compose.ts:11` scrive «1:60» (arrotonda dopo aver separato i minuti).
- Worker del key mai chiuso (`playerMask.ts:463`): uno nuovo a ogni ingresso nell'Editor. Aggiungere `dispose()`.
- Worker delle Regole ricreato a ogni ridisegno (`PhaseRulesDialog.tsx:167`): `analysis` è un oggetto nuovo ogni volta.
- Maschera dell'export a `n/fps`, grafiche a `(n+0,5)/fps` (`render.py:298/325`): mezzo fotogramma di scarto.
- Fermo immagine sull'ultimo istante del video (`render.py:360`): errore incomprensibile.
- Grafiche `under` sui cartelli (`plan.ts:121`): mai disegnate ma comunque caricate come PNG.
- Logo che non si carica (`graphics.ts:1199`): blocco del banner vuoto, senza il nome di riserva.
- Clic su una maniglia della timeline senza trascinare: passo di annulla vuoto; manca `pointercancel` (anche nella timeline dell'editor).
- `derive.autoOutcome` riordina tutti i momenti per ogni riga; `exporters.ts:25` copia l'array a ogni giro.
- `ball.py:75`: il pallone in gioco che ripassa nello stesso punto a distanza di secondi viene preso per un pallone di riserva.
- `pipeline.py:298`: `tid + SPLIT_OFFSET` può coincidere con una traccia vera sui video molto lunghi.
- `espn.py:190`: supplementari ignorati (`FULL_TIME_MIN = 90`).
- Calibratore (`pipeline.py`): dopo un passo senza calibrazione il movimento della camera non viene accumulato.
- Errori non catturati → 500: `espn.match_events` fuori dal `try` (`app.py:954`), `_orient` in `external/load.py:104`, `espn.teams()` con elenco vuoto, `candidates` che fallisce se manca un giorno, `update_video` con `position: null`, `front_mask` con larghezza 0, `guess_team_map` con colore non valido (segna «errore» un'analisi finita).
- Pulizie: `delete_video` lascia `cache/analysis/<video>.json.gz`; `claude.set_key` non corregge i permessi di un `.tmp` già esistente; `fotmob.find_match` accetta «Inter» ≈ «Inter Miami».
- Due POST ravvicinate avviano la stessa analisi due volte (`jobs.py:50`).

## D. Grafica e usabilità

Screenshot a 1440×900 e 1180×720 sulla partita di esempio Metrica e su un video sintetico.

**Bloccanti nella finestra piccola (1180×720)**
1. **Report: il modulo sparisce** (`Report.css:61`): sotto 1200 px va su una colonna, ma il modulo ha altezza 0 e resta solo l'anteprima vuota. Righe `auto auto` e `overflow: visible`, oppure due colonne fino a 1100 px.
2. **Analisi: pulsantiera tagliata** (`AnalisiPage.css:31`): il riquadro formazioni prende il 40% anche quando dice solo «Nessuna formazione»; restano visibili solo FP e FNP. Senza formazioni una riga sottile; con altezza ≤ 800 px formazioni al 30% e tasti da 28 px.
3. **«Banner» senza stato** (`EditorPage.tsx:387`): `.btn.on` esiste solo dentro `.ei-chips`, acceso e spento sono uguali. Stile `.btn.on` globale + `aria-pressed`.
4. **Report eliminato senza conferma** (`ReportPage.tsx:72`, `:86`): la ✕ cancella sintesi e note. Usare `ConfirmDialog` come per le gare.

**Alta priorità**
5. Contrasto: testo bianco su `--primary` #4c8dff 3,2:1 (sotto AA) → `#2f6fe0`; `--faint` usato per testo (2,6–3,3:1) → `--muted`; bordi dei campi `--line-strong` 1,7:1 → ~#56606c; ↶ ↷ e pulsanti fantasma disattivati quasi invisibili.
6. Editor a 1180: colonne fisse 290 + 290 lasciano ~550 px al video e la barra degli strumenti va su tre righe. `clamp(220px, 20vw, 290px)` per i lati, aiuto «Montaggio» solo a sequenza vuota.
7. Etichette V1/G della timeline dell'editor coperte dalla testina (10 px, `--faint`): colonna fissa «Video» / «Grafiche» come in Analisi.
8. Testi: «Audio on/off» → «Audio»/«Muto»; «Play/pausa» → «Riproduci/pausa»; virgolette dritte → «…»; «...» → «…»; «Export» → «Esporta» nel titolo del pannello.
9. Pulsanti disattivati senza spiegazione («Esporta PDF», «Scrivi la sintesi», «Rifai», strumenti di disegno): una riga di suggerimento accanto (in WebKit il `title` su un pulsante disattivato spesso non compare).

**Media priorità**
10. Pulsanti fantasma che sembrano testo («Regole», «Qualità AI», «Adatta», «Rinomina»); «Elimina sequenza» rosso accanto a «Nuova sequenza».
11. Elenco eventi: «▶ 135» poco chiaro → «▶ Riproduci 135»; etichette della timeline troncate senza `title`.
12. Gara: colonna «Min» vuota, «Cerca formazioni» in fondo a 17 righe (meglio nell'intestazione delle Rose), titoli dei pannelli non uniformi, data in formato mm/gg/aaaa secondo la lingua di sistema.
13. Gare: le card non dicono lo stato (tag, pre-analisi, report); niente ricerca né ordinamento; «Elimina» sempre in vista; «Partita di esempio» fissa nell'intestazione.
14. Finestre di dialogo (`components/Dialog.tsx`): niente focus iniziale né ritorno del focus; corpo che non scorre a parte (piè di «Personalizza la pulsantiera» fuori schermo a 720 px; riquadro fisso che copre le sezioni in «Regole»).
15. Colori fuori dai token: quattro verdi diversi per il prato (serve `--pitch`), riserve `var(--ok,#4cc38a)` che non corrispondono, grigi scritti a mano in `EditorPage.tsx:121` e `Bin.tsx:135`; 15 dimensioni di testo fuori da `--fs-*` (pallino «un tocco» a 8 px).
16. Report: anteprima vuota con «Ultime 0 partite … Fonti: –.» → uno stato vuoto vero; scelta squadra sulla stessa riga delle azioni.
17. Minori: «▶ ❚❚» unico nell'editor (icona secondo lo stato), `aria-label` sugli strumenti, riquadro formazioni vuoto che lascia ~500×280 px di nero a 1440.

## E. Miglioramenti di prestazioni e struttura

- Export: `_composite_under` codifica un intermedio x264 crf 12 poi ridecodificato e ricodificato; mandarlo direttamente all'encoder finale. Riusare key e sagome per 2–3 fotogrammi come fa l'anteprima (`KEY_REUSE_S`). `media.probe` in cache (oggi due volte per elemento). `groundPlane` in parallelo in `ExportPage`.
- Motore: ogni chiamata allo store apre una connessione con `PRAGMA` e controllo schema; `list_projects` apre N database. Migrare una sola volta per percorso.
- Interfaccia: `VideoPlayer` ridisegna a ogni fotogramma per il tempo (meglio un ref, come `LiveTime`); il logo del tema va come data URL in ogni PUT del montaggio (meglio un file a parte); cache `images` di `graphics.ts` senza limite.

## Verificato senza difetti

Rotte e tipi tra `client.ts`/`types.ts` e motore allineati; nessun traversal su id, batch e file; i video originali non vengono mai toccati; salvataggi atomici di analisi, report e impostazioni; costanti e logica di `playerMask`/`pitchKey` uguali tra TS e Python; `save`/`restore` del canvas bilanciati per tutti i 12 tipi di grafica; momenti esclusivi e continui, annulla/ripeti per batch, `isConfirmed` applicato ovunque; minuti del 2° tempo, recupero ESPN e cambi all'intervallo; omografie (`propagate`, backfill) e orientamento dei dati esterni corretti.
