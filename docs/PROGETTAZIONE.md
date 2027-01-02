# MatchMind: documento di progettazione

> Stato: **v1.0 approvata**. Le decisioni ancora aperte (sezione 13) non bloccano l'avvio delle fasi 0-2.
> Ultimo aggiornamento: 23 ottobre 2026

---

## 1. Obiettivo

**MatchMind** è un'applicazione per il **match analyst calcistico**.

Raccoglie in un unico posto tutto il flusso di lavoro:

1. **Gara**: creazione della partita, video, squadre e informazioni recuperate in automatico (stemmi, competizione, formazioni, cambi).
2. **Analisi**: tagging del video, manuale come nei software professionali (Hudl Sportscode, Nacsport, LongoMatch) e/o con una **pre-analisi AI** che propone i tag in automatico.
3. **Editor**: montaggio delle sole clip taggate, con tagli, unioni e grafiche base e avanzate.
4. **Export**: esportazione delle singole clip o della timeline completa, con le grafiche.
5. **Report**: analisi in PDF di una squadra, basata su dataset esterni e sui dati estratti dal video, per presentare la partita allo staff tecnico.

Uso personale, per ora. La macchina di riferimento è un **MacBook Pro M1 Pro con 16 GB di RAM**.

### Principi guida

- **Offline prima di tutto.** Gara (in inserimento manuale), Analisi, Editor ed Export funzionano senza internet. Richiedono la connessione solo il recupero automatico delle informazioni di gara, il Report e un eventuale LLM cloud facoltativo.
- **L'AI propone, l'analista decide.** Ogni tag automatico è una proposta da confermare. Se l'AI sbaglia o non funziona, il tagging manuale resta completo e autosufficiente.
- **Si tagga una volta sola.** Ogni evento è salvato in forma neutra e vale per entrambe le squadre (sezione 4). Analizzare un domani l'avversario non richiede di rifare il lavoro.
- **Completezza prima della velocità.** La pre-analisi AI gira in background e non deve essere in tempo reale. Un tempo indicativo di 10-15 minuti per partita è accettabile, ma meno è meglio.
- **Disponibilità immediata del video.** Il file si apre e si riproduce subito, senza attendere copie o conversioni. Le elaborazioni pesanti avvengono dopo, in background.
- **Quello che vedi è quello che esporti.** Anteprima ed export usano lo stesso motore grafico.

---

## 2. Ipotesi di partenza

| Caratteristica | Ipotesi |
|---|---|
| Tipo di ripresa | Soprattutto **camera tattica** (inquadratura larga); deve funzionare anche con la **ripresa televisiva** (es. DAZN, Sky) |
| Movimento camera | **Può muoversi** (panoramica e zoom), non sempre fissa |
| Grafiche TV / tabellone | Assenti in camera tattica; presenti nella ripresa TV |
| Telecronaca | Assente in camera tattica; spesso presente nella ripresa TV |
| Risoluzione | **Almeno 1080p**, raramente 4K |
| File | Uno o più file per partita (es. 1° tempo e 2° tempo) |
| Campo | **Sempre 105×68 m** |
| Analisi | **Una squadra di riferimento per volta**, scelta all'apertura della pagina Analisi |
| Report | **I 5 principali campionati europei** (Premier League, LaLiga, Serie A, Bundesliga, Ligue 1) |

Conseguenza: per la camera tattica l'AI non può contare su tabellone, replay o commento. **Tutto deve nascere dalla visione artificiale**, cioè dal riconoscimento del campo, dei giocatori e della palla.

**Ripresa televisiva.** Si importa, si tagga, si monta e si esporta esattamente come la camera tattica. Il tagging manuale funziona su qualsiasi video. Per la pre-analisi AI cambia questo (sezione 6.1):
- **contro:** l'inquadratura cambia spesso (primi piani, panchine, replay), quindi una parte del video non mostra il campo e va esclusa dall'analisi; la vista non è sempre larga e i giocatori fuori inquadratura non si vedono;
- **pro:** il **tabellone** (cronometro e risultato) può essere letto in automatico, con sincronizzazione del minuto di gioco e posizionamento dei gol senza intervento manuale.

Verificato su uno spezzone reale DAZN (1080p, 25 fps, H.264, registrato con VLC): si apre e si riproduce subito, senza conversione.

---

## 3. Struttura dell'interfaccia

Ispirata a DaVinci Resolve: **schede ("pagine") in basso**. Ogni pagina è una fase del lavoro e i dati passano da una pagina all'altra.

```
┌────────────────────────────────────────────────────────────────┐
│ [stemma] Casa 2–1 Ospite · Serie A, 8ª giornata · 19/10/2026    │
│ Analisi per: ● Casa                              [stato AI ●]   │
├────────────────────────────────────────────────────────────────┤
│                                                                │
│                      (contenuto della pagina)                  │
│                                                                │
├────────────────────────────────────────────────────────────────┤
│  [ Gara ]  [ Analisi ]  [ Editor ]  [ Export ]  [ Report ]     │
└────────────────────────────────────────────────────────────────┘
```

All'avvio si apre una **schermata Progetti** con l'elenco delle partite e il comando "nuova gara".

### 3.0 Anteprima nella scheda della gara (F9, dicembre 2026)

**Obiettivo.** Riconoscere una gara a colpo d'occhio nella schermata Gare: in cima a ogni scheda un fotogramma della partita.

**Requisiti.**
- Il fotogramma è del **primo video della gara**: il primo per posizione tra quelli che non sono clip esterne (`part != "CLIP"`, ordine `position, created_at`, come in Gara).
- Istante: il **calcio d'inizio** di quel video se impostato (`kickoff_offset`), altrimenti il **10%** della durata.
- File `cache/poster.jpg` nella cartella della gara: largo 640 px, dimensioni di visualizzazione (SAR e rotazione applicati, come `media.probe`), JPEG di circa 40 KB. Accanto `cache/poster.json` dice da cosa è stato fatto (id del video, percorso, istante): serve a capire se va rifatto.
- Nella scheda: riquadro 16:9 in cima, con il fotogramma; sopra, in basso a sinistra, i loghi delle due squadre quando ci sono. Senza fotogramma (gara senza video, o anteprima non ancora pronta): segnaposto con i due colori delle squadre divisi in diagonale e i loghi al centro (se mancano, i pallini colorati di oggi). Testi e stato del lavoro della scheda restano come sono.

**Quando si crea o si rifà.** Una sola funzione decide quale anteprima serve (video, percorso, istante) e la confronta con `poster.json`; se differisce mette in coda il lavoro. Si chiama:
- dopo l'aggiunta di un video, la modifica di parte, posizione o calcio d'inizio, l'eliminazione di un video;
- all'avvio del motore, per tutte le gare (così le gare già esistenti ricevono l'anteprima la prima volta; poi il confronto con `poster.json` non rifà nulla).

**Motore.**
- Lavoro nel `JobRunner`, ma in una **seconda fila di un solo posto** riservata alle anteprime: un fotogramma costa meno di un secondo e poca memoria, e nella fila unica aspetterebbe la fine di una pre-analisi di un'ora. I lavori pesanti restano uno alla volta. Più richieste per la stessa gara diventano una sola.
- Il fotogramma si legge dal **file originale** (ffmpeg lo apre anche quando il browser non saprebbe riprodurlo, quindi non serve aspettare il proxy); se l'originale manca, dal proxy se c'è. ffmpeg con `-ss` prima di `-i`, un fotogramma, `scale=…iw*sar…,setsar=1`, stderr in `DEVNULL`, scrittura su `poster.part.jpg` poi rinomina: mai un file a metà. Il video originale è solo letto.
- `GET /api/projects/{id}/poster` → il JPEG (404 se non c'è). In `GET /api/projects` ogni gara ha `poster`: un numero che cambia quando il file cambia (data di modifica), `null` se non c'è; l'interfaccia chiede `/poster?v=<numero>`, così una nuova anteprima si vede senza problemi di cache.
- Nessuna migrazione del database.

**Casi limite.**
- Video mancante (spostato, disco staccato) e nessun proxy: resta l'**ultima anteprima** e `poster.json` non cambia; si riprova al prossimo avvio o alla prossima modifica.
- Gara senza video, o con sole clip esterne: niente file (un'anteprima vecchia si toglie), segnaposto con i colori.
- Calcio d'inizio oltre la fine del video: si usa il 10%.
- ffmpeg non riesce: nessun avviso all'analista (è solo un'immagine), riga nel registro, segnaposto.
- Partite di esempio: hanno un video segnaposto, l'anteprima è quella.
- Eliminare la gara toglie anche l'anteprima (sta nella sua cartella).

**Accettazione.**
- Test del motore: anteprima creata all'aggiunta del video, al calcio d'inizio e al 10%; rifatta quando cambia il calcio d'inizio o il primo video; non rifatta se nulla cambia; video mancante → resta la vecchia; gara senza video → nessun file e 404; `poster` nell'elenco cambia con il file; le clip esterne non contano.
- Schermata di Gare con tre gare (una con anteprima, una senza video, una con i loghi) a 1280 e 1440 px, da `scripts/schermate.mjs`.

### 3.0b Esporta e importa una gara (F8, dicembre 2026)

*Fatta il 3/12/2026 (dettagli in `docs/STATO.md`). Differenze dalla specifica: in Gare non c'era un menu della scheda,
quindi «Esporta» è un pulsante accanto a «Elimina»; «Trova il file…» ha una rotta sua (`POST …/videos/{id}/relink`)
invece di un `path` nel `PATCH`, così le modifiche normali di un video non fanno mai un `probe`.*

**Obiettivo.** Copia di sicurezza di una gara e invio dei casi di taratura senza Terminale: un file solo, che si
riapre su questo Mac o su un altro.

**Requisiti.**
- **Esporta la gara…** (menu della scheda in Gare, menu File del Mac, paletta ⌘K): scrive un file
  `Gara <Casa>–<Ospite> <gg-mm-aaaa>.zip` in una cartella scelta come nell'Export (campo con «Scegli…», di base la
  Scrivania), poi un avviso con «Mostra nel Finder».
- **Importa una gara…** (Gare: pulsante accanto a «Nuova gara», menu File, paletta): si sceglie il file `.zip` col
  selettore dei file di Trama Match; nasce una **gara nuova con un id nuovo**, anche se la stessa gara c'è già (così una
  copia di sicurezza non sovrascrive mai il lavoro in corso). Il nome resta quello della gara; se ne esiste già una con lo
  stesso nome si aggiunge «(copia)».
- **Cosa c'è nel file**: `manifest.json`; `project.db` (copia coerente fatta con il backup di SQLite, anche mentre la
  gara è aperta: tag, proposte, rose, montaggi, regole della gara, video con i loro percorsi); `cache/analysis/*.json.gz`
  (pre-analisi); i report che usano la gara (`report/<n>/report.json`, senza PDF né anteprime, che si rifanno); i loghi
  ESPN della gara (`loghi/espn-<n>.png`).
- **Cosa non c'è**: mai i video, né i proxy, le anteprime, le cartelle di lavoro o i file degli export (si rifanno o
  restano dove sono).
- **Dopo l'importazione** i video risultano «File non trovato» finché non si ricollegano (vedi sotto). Tag, proposte,
  pre-analisi e montaggi ci sono già e si possono guardare; il video serve solo per riprodurre.
- **Report**: ciascuno diventa un report nuovo; il riferimento a questa gara passa al nuovo id, quelli ad altre gare
  restano com'erano (se sul Mac di arrivo quelle gare non ci sono, il report lo dice come oggi per una gara cancellata).
- **Loghi**: copiati in `cache/loghi` solo se mancano.

**Ricollegare un video (non c'è ancora: da aggiungere con F8).** Il piano dava per esistente il flusso per ricollegare
un video spostato, ma oggi c'è solo «togli e aggiungi», che perde calcio d'inizio, tag e pre-analisi legati al video.
Proposta: in Gara, su un video «File non trovato», il pulsante **«Trova il file…»** apre il selettore; il motore
(`PATCH …/videos/{id}` con `path`) controlla il file con `media.probe` e lo accetta solo se la durata è uguale entro 1 s
(altrimenti: «Questo video dura 47:12, quello della gara 92:05: è un altro file?»); l'id del video resta, quindi tutto il
resto resta agganciato. Se dopo il primo ne mancano altri nella stessa cartella con lo stesso nome di file, si
ricollegano da soli (le gare con 1° e 2° tempo). Serve anche fuori da F8, quando si sposta la cartella dei video.

**Motore.** `engine/trama_match/transfer.py` (`export_project`, `import_project`), rotte `POST /api/projects/{id}/export`
(corpo: cartella) e `POST /api/projects/import` (corpo: percorso del file). Lavoro breve (copia di file già compressi,
zip senza ricompressione): nella rotta, non nel `JobRunner`. Scrittura su `.part.zip` poi rinomina; l'importazione lavora
in una cartella temporanea e sposta la gara in `progetti/` solo alla fine: mai una gara o un file a metà.

**Sicurezza all'importazione.**
- Solo i nomi previsti (`manifest.json`, `project.db`, `cache/analysis/<id>.json.gz`, `report/<n>/report.json`,
  `loghi/espn-<n>.png`): qualunque altro nome, un percorso assoluto, `..` o un collegamento → archivio rifiutato.
- Limiti: 4 GB in tutto una volta decompresso, 50 file, rapporto di compressione massimo 100 (archivi «bomba»).
- `manifest.json` con `format: "trama-match-gara"` e `version`: una versione del formato più nuova è rifiutata con
  «Questo file viene da una versione più recente di Trama Match: aggiorna il programma». Lo stesso per uno schema del
  database più nuovo; uno più vecchio viene portato avanti dalle migrazioni all'apertura, come sempre.
- `project.db` controllato con `PRAGMA integrity_check` e la tabella `project`; i JSON letti e controllati prima di
  scriverli.
- Messaggi in italiano e risposta 422; nulla resta su disco dopo un rifiuto.

**Fuori ambito (per ora).** Esportare senza i nomi dei giocatori (per mandare un caso di taratura senza cognomi);
trascinare uno zip sulla finestra; importare sopra una gara esistente.

**Casi limite.** Gara con export in corso o pre-analisi in corso: l'esportazione prende lo stato salvato (la
pre-analisi a metà non entra). Disco pieno: errore chiaro, nessun file a metà. Archivio di una gara senza video.
Report che usa solo gare di altri.

**Accettazione.**
- Test del motore: andata e ritorno su una gara di prova con tag, proposte, pre-analisi, montaggio, report e logo: tutto
  uguale tranne gli id della gara e dei report; i video risultano mancanti e si ricollegano con «Trova il file…»; un file
  di durata diversa è rifiutato.
- Archivi manomessi rifiutati, uno per regola: nome fuori elenco, `../`, percorso assoluto, collegamento, troppo grande,
  formato più nuovo, schema più nuovo, `project.db` rovinato. Dopo un rifiuto nessuna cartella nuova in `progetti/`.
- Interfaccia: test della logica pura (nome del file, messaggi), schermate di Gare col menu della scheda e della
  finestra di importazione.

### 3.0ter Coda delle gare (F7, dicembre 2026)

**Obiettivo.** «Analizza queste tre partite stanotte»: lavori lunghi di più gare uno dopo l'altro, senza restare davanti al Mac.

**Requisiti.**
- In Gare, pulsante **«Coda»** in testata (con il numero dei lavori in attesa o in corso) → finestra «Coda delle gare»: elenco numerato dei lavori (tipo, gara, video o export, stato, avanzamento, durata, motivo dell'errore), frecce su/giù per l'ordine dei lavori in attesa, «Togli», «Avvia la coda», «Ferma dopo il lavoro in corso», «Togli i finiti».
- Lavori: **pre-analisi** di un video, **copia di lavoro** (proxy) di un video che il browser non riproduce, **export**. I primi due si aggiungono dalla finestra (si sceglie la gara, poi il video; una pre-analisi già fatta si può rifare, ed è detto); gli export con **«Metti in coda»** nella pagina Export: le grafiche si preparano subito (servono la pagina e il canvas), il lavoro lungo (ffmpeg) lo fa la coda. Un export in attesa ha lo stato `queued` («In attesa della coda»), si annulla dalla sua pagina come gli altri.
- **Uno alla volta**: la coda non ha un esecutore suo, mette il lavoro successivo nella fila unica del `JobRunner` solo quando il precedente è finito. Un lavoro avviato a mano dalla sua pagina si mette in fila come oggi.
- **Mac sveglio**: finché la coda lavora gira `caffeinate -i -w <pid del motore>` (solo sul Mac; finisce da solo se il motore muore). A coperchio chiuso il Mac va in stop comunque: la finestra lo dice.
- **Riepilogo al mattino**: ogni lavoro tiene stato, inizio, fine, motivo; la corsa tiene inizio, fine e perché si è fermata. In Gare, a coda finita e non ancora vista, una riga «Coda finita: 2 fatti, 1 non riuscito, 1 saltato» con «Vedi il riepilogo»; aprendo la finestra il riepilogo risulta letto.

**Modello dati.** File `$TRAMA_MATCH_HOME/coda.json` (scritto per intero su un file temporaneo e rinominato): `items` (id, gara, tipo, bersaglio, stato `waiting | running | done | error | skipped`, aggiunto, iniziato, finito, errore, nota) e `run` (`idle | running | stopping`, inizio, fine, letto, motivo dell'arresto). Lo stato di ogni lavoro resta nel `project.db` come oggi (analisi, proxy, export); per gli export solo il valore nuovo `queued` della colonna `status`, senza migrazione.

**API.** `GET /api/queue`; `POST /api/queue/items {project_id, kind, target}` (lo stesso lavoro già in attesa non si duplica); `DELETE /api/queue/items/{id}`; `PUT /api/queue/order {ids}` (i soli lavori in attesa, tutti); `POST /api/queue/start | stop | clear | seen`. Richieste rifiutate → 409 col motivo. `POST /api/projects/{id}/exports` accetta `queue: true`.

**Casi limite.**
- App chiusa a metà: il lavoro interrotto torna «in attesa» al suo posto e, se la coda stava lavorando, all'avvio riparte da lui; il `JobRunner` non lo riavvia per conto suo (niente doppioni). Se la coda era stata fermata, il lavoro interrotto resta in coda e nella gara risulta «interrotto».
- Video mancante (e nessuna copia di lavoro) → **saltato** con il percorso; gara o video eliminati → saltato.
- Disco: prima di ogni lavoro servono almeno 2 GB liberi nella cartella dati, altrimenti la coda si ferma con «Spazio su disco quasi esaurito» (tutto ciò che segue fallirebbe).
- Modelli AI assenti: la pre-analisi **resta in coda** con la nota, gli altri lavori vanno avanti; riavviando la coda dopo l'installazione riparte.
- Un fallimento non ferma gli altri. Gli avanzi degli export in attesa non vengono puliti dopo un giorno come gli altri.

**Accettazione.** `engine/tests/test_night_queue.py`: tre gare (più una con il video sparito) in un ordine scelto, un fallimento che non ferma gli altri, riepilogo con conteggi e durate, `caffeinate` acceso e spento; modelli assenti; doppioni e richieste sbagliate; export in coda eseguito e annullato; disco pieno; «Ferma» che lascia finire il lavoro in corso; chiusura a metà con ripresa dal lavoro interrotto, una volta sola.

**Aggiunta F7b: pre-analisi di più gare in un colpo** (approvata e fatta il 3/12/2026).
- In «Coda delle gare», accanto alla scelta della gara, il pulsante **«Più gare…»** apre un elenco con una casella per ogni gara che ha video senza pre-analisi fatta («N video da analizzare · durata»); se un video manca, l'avviso col triangolo «1 video non trovato: verrà saltato».
- **«Metti in coda»** aggiunge in fondo una pre-analisi per ogni video da fare delle gare scelte, nell'ordine dell'elenco; quelle già in coda non si raddoppiano, quelle già fatte non entrano (si rifanno una per una come prima).
- Motore: `GET /api/queue/candidates`, `POST /api/queue/batch {project_ids}` (409 «Modelli AI non installati…» senza modelli; restituisce lo stato della coda).
- Accettazione: test del motore con tre gare (una già in coda, una con un video fatto, una con un video mancante): ordine, niente doppioni, i fatti esclusi, 409 senza modelli; logica pura dell'elenco nell'interfaccia; schermata della finestra.

### 3.1 Pagina **Gara** (generazione della partita)

- **Video**: si allegano uno o più file, indicando la parte di gara di ciascuno (1T, 2T, supplementari). Il video viene **riferito**, non copiato: il progetto memorizza il percorso del file. In background vengono generati un *proxy* leggero e le miniature per lo scorrimento rapido.
- **Squadre**: si cercano per nome. Con la connessione, l'app recupera in automatico:
  - stemmi, competizione, giornata, data, stadio, risultato;
  - **formazioni** (titolari, panchina, modulo dichiarato);
  - **cambi** con minuto, marcatori, cartellini.
- **Inserimento manuale** per tutto ciò che non si trova o quando si è offline. I dati recuperati restano sempre modificabili.
- **Colori delle maglie** di squadre, portieri e arbitri: servono all'AI per distinguere le squadre. Si possono indicare con un clic su un fotogramma del video.
- **Sincronizzazione**: si indica nel video l'istante del calcio d'inizio di ogni tempo. Così minuti di gioco e tempo del video coincidono, e cambi e gol recuperati dalla fonte si posizionano in automatico sulla timeline.
- **Flusso di lavoro** (deciso con l'analista): si parte dal **video** → la partita si riconosce dal nome del file (data e squadre) e da ESPN arrivano competizione, colori, stadio, rose, cambi, minuti e loghi → pre-analisi AI su video, più tracking ed eventi esterni quando ci sono (oggi dati aperti, domani le API di un fornitore concesse da una società) → clip e tag propri → **Team Report della squadra analizzata sul modello dell'analista** (copertina e 5 sezioni, senza limite di pagine; fino a novembre 2026 era una sintesi di massimo 3 pagine).
- **Nuova gara dal video**: nella finestra "Nuova gara" si sceglie il file; data (20261016, 16-10-2026…), squadre e sigle di competizione (SA, SB, UCL…) dal nome; la partita ESPN di quel giorno (±1) con entrambe le squadre nominate compila tutto; video di oltre 70 minuti = partita intera.
- **Rose da ESPN** (pagina Gara, "Cerca formazioni"): la partita si trova per data e squadre (Serie A e B, Coppa Italia, coppe europee, maggiori campionati esteri); si importano numeri di maglia, ruoli, titolari, panchina, cambi al minuto, minuti giocati, modulo e loghi delle squadre. È un servizio non ufficiale: tutto resta in copia locale e, se non risponde, le rose si scrivono o si incollano a mano. Gol, cartellini e cambi compaiono nella timeline di Analisi come riga "Partita" (clic per saltarci); i tiri della cronaca ESPN servono a misurare quelli trovati dall'AI nella finestra Qualità AI. ESPN dà i secondi dall'inizio della partita (nel recupero solo il minuto): precisione di 10-15 s, buona per riferimenti e misure, non per tagliare clip.
  - Ricerca (25/12/2026): prima ±2 giorni dalla data della gara, poi tutta la stagione e la precedente, in una competizione o in tutte; importando, una data sbagliata si corregge. Senza formazioni pubblicate la rosa che c'è non si tocca.
- **Partita intera in un solo video** (parte "Altro"): oltre al calcio d'inizio si indica l'**inizio del 2° tempo**. Il minuto riparte da 46' e, dato che le squadre cambiano campo, all'arrivo dell'analisi AI le posizioni del secondo tempo vengono ribaltate come se le squadre non avessero cambiato metà campo: direzione d'attacco, zone, proposte e heat map valgono per tutta la partita; la vista dall'alto le rigira per restare uguale al video.
- **Calibrazione del campo** (vedi 6.2): verifica e correzione dei punti del campo.

Fonti per il recupero automatico: sezione 7.

### 3.2 Pagina **Analisi** (player + tag)

**Scelta della squadra di riferimento.** Prima di vedere la partita si sceglie per quale squadra si sta analizzando. Pulsantiera, nomi degli eventi, descrittori e filtri si adattano a quella prospettiva. La scelta si può cambiare in qualsiasi momento: gli eventi già taggati si "rigirano" in automatico (sezione 4).

Layout:

```
┌───────────────────────────────┬──────────────────────────┐
│                               │  PULSANTIERA (doppia)     │
│           PLAYER              │   NOI          LORO       │
│                               │  [Possesso] [Non possesso]│
│                               │  [Tiro]     [Tiro subito] │
├───────────────────────────────┤  ...         ...          │
│ transport: ◀◀ ◀ ▶ ▶▶  12:34.05│  Descrittori: Zona/Esito… │
├───────────────────────────────┼──────────────────────────┤
│ TIMELINE (righe per codice)   │  Evento selezionato /     │
│ Possesso     ▇▇  ▇▇▇   ▇▇     │  Coda "da confermare" AI  │
│ Tiro subito    ▮      ▮       │                           │
│ AI·proposte  ░ ░░  ░          │                           │
└───────────────────────────────┴──────────────────────────┘
```

**Player**
- Riproduzione immediata del file locale, velocità da 0.25× a 4×, avanzamento a singolo fotogramma, salti di ±2 s / ±10 s, scorciatoie J/K/L.
- Indicatore del **minuto di gioco** (dalla sincronizzazione), oltre al tempo del video.
- Sovrapposizioni attivabili: rilevamenti AI (riquadri giocatori e palla), linee del campo calibrate.
- **Mini-campo 2D** sincronizzato, che mostra le posizioni dei giocatori nell'istante corrente (disponibile dopo la pre-analisi).

**Pulsantiera** (dettaglio in [PULSANTIERA.md](PULSANTIERA.md))
- **Momenti di gioco** a durata ed esclusivi tra loro: FP, FNP, TP, TN, palle inattive, gioco fermo. Si preme il pulsante quando la fase cambia e la partita si segmenta da sola. Ogni momento è diviso in sottofasi:
  - FP: rinvio del portiere, costruzione bassa, sviluppo medio, sviluppo alto, gioco diretto;
  - FNP: pressione sul rinvio, pressing alto, blocco medio, blocco basso, difesa sulla palla lunga;
  - TP: contropiede, consolidamento;
  - TN: riaggressione, temporeggiamento, ripiegamento.
- **Eventi istantanei** (tiro, gol, ingresso in area, cross, linea superata…) che si sovrappongono ai momenti. Cifra = noi, ⇧ + cifra = avversario.
- **Descrittori contestuali**: dopo un tag compaiono solo quelli pertinenti, a partire dall'esito, e si scelgono con ⌥ + cifra. **Zona** con un clic su un mini-campo 3×5, **giocatore** con `/` tra quelli in campo in quel momento.
- **Calcolati in automatico**: minuto, risultato del momento, superiorità numerica, numero del possesso, durata.
- **Editor della pulsantiera**: nomi, colori, tasti, tipo, lead/lag, esclusività, descrittori; più modelli salvabili (es. "Partita completa", "Solo palle inattive").

**Timeline**
- Una riga per codice, con il nome nella prospettiva scelta. Ogni evento è una barra. Clic per selezionare, trascinamento dei bordi per regolare inizio e fine, doppio clic per riprodurre la clip.
- Clic sull'intestazione di una riga per riprodurre in sequenza tutte le clip di quel codice.
- Zoom e "segui la testina".
- Marcatori automatici per gol, cambi e cartellini recuperati nella pagina Gara.
- Le **proposte AI** compaiono in righe dedicate con uno stile distinto (tratteggio) finché non vengono confermate.

**Pannello laterale inferiore**
- *Evento selezionato*: inizio e fine (regolabili), descrittori, giocatori, nota, riproduci, elimina.
- *Coda di revisione AI*: proposte ordinate per tempo o per affidabilità; da tastiera: **A** accetta, **E** modifica, **X** scarta, **→** successiva.
- *Elenco eventi*: tabella filtrabile per codice, descrittore e giocatore.

**Pre-analisi AI** (pulsante "Analizza partita")
- Avvio in background con barra di avanzamento, mentre si continua a lavorare a mano.
- Assistente di **associazione giocatori** (sezione 6.4), facilitato dalle formazioni.
- Viste derivate: heat map, posizioni medie, schieramento per fase.

Annullamento (⌘Z) e salvataggio automatico continuo.

### 3.3 Pagina **Editor** (montaggio)

```
┌────────────────┬──────────────────────────┬──────────────┐
│ CLIP (bin)     │        VIEWER            │  INSPECTOR   │
│ filtri: codice │                          │  proprietà   │
│ label, giocat. │                          │  clip/grafica│
│ ▸ Tiro 12'     │                          │              │
│ ▸ ...          │                          │  LIBRERIA    │
│                │                          │  GRAFICHE    │
├────────────────┴──────────────────────────┴──────────────┤
│ TIMELINE DI MONTAGGIO                                     │
│ G2  ░░titolo░░        ░freccia░                           │
│ G1      ░faretto░░░░            ░linee reparto░           │
│ V1  [clip 1][clip 2][fermo][clip 3]...                    │
│ A1  (audio originale / musica facoltativa)                │
└──────────────────────────────────────────────────────────┘
```

- Il **bin** contiene **solo le clip taggate** nella pagina Analisi, nella prospettiva della squadra scelta e filtrabili (ad esempio "transizioni negative, 2° tempo, esito negativo, con il n. 6"). Si trascinano nella timeline singolarmente o in blocco.
- Più **sequenze** per progetto (es. "Fase difensiva", "Palle inattive", "Clip per il n. 7").
- Operazioni: rifilare inizio e fine, tagliare (lama), riordinare, eliminare, cambiare velocità (rallenty), **fermo immagine** di durata a scelta, transizioni (dissolvenza, stacco).
- Le clip mantengono il **collegamento al tag d'origine**. Se modifichi il tag in Analisi, l'editor lo segnala.
- **Tracce grafiche** sopra il video (G1, G2…), con fotogrammi chiave per posizione e opacità.

**Grafiche base** (disegnate sull'immagine, in 2D):
- testo e titoli (es. "Transizione negativa – 23'"), etichette con nome giocatore (dalla formazione)
- frecce dritte e curve, linee, cerchi ed ellissi, rettangoli, poligoni/zone
- evidenziatore e lente d'ingrandimento (zoom su un'area)
- disegno a mano libera sul fermo immagine
- cronometro e contatore
- **modelli** salvabili (stile grafico: da definire in seguito, decisione 13.4)

**Grafiche avanzate** (agganciate al campo o ai giocatori, sfruttano calibrazione e tracking):
- **faretto/anello sotto il giocatore** che lo segue per tutta la clip
- **linee di reparto** tra giocatori selezionati, che seguono il movimento
- **distanze** tra giocatori o tra reparti, in metri
- **zone sul prato** in prospettiva (es. spazio tra le linee, mezzi spazi)
- **frecce sul terreno** in prospettiva
- **linea del fuorigioco**
- **mini-campo 2D** in sovrimpressione (picture-in-picture)
- **heat map** e posizioni medie come grafica in sovrimpressione

#### 3.3bis Export verticale 9:16 e 1:1 (F6, dicembre 2026)

- **Obiettivo**: clip per reel, storie e post senza passare da un altro programma.
- **Formato del montaggio**: `SequenceDoc.format` (`16:9` predefinito e non scritto, `9:16`, `1:1`), scelto nella barra dell'Editor accanto a «Banner». Torna a 16:9 senza perdere nulla: le finestre restano sulle clip e non si usano.
- **Ordine di disegno** (invariato rispetto al piano): grafiche, maschere e lente sul fotogramma 16:9 intero come prima → ritaglio della finestra → ciò che è disegnato per il formato (banner). Coordinate, tracciamento e «sotto ai giocatori» non cambiano.
- **Finestra per clip e fermo immagine** (`ItemBase.crop`, logica pura in `editor/crop.ts`): alta quanto il fotogramma, larga 81/256 (9:16) o 9/16 (1:1) del 16:9. Tre modi nel riquadro della clip («Inquadratura»): **Ferma** (cursore Posizione), **Segui un giocatore** (clic sul giocatore nell'anteprima → `track-points` con un punto, da quell'istante; come le grafiche: pre-analisi se c'è, altrimenti tracker sull'immagine), **Segui il pallone** (`GET /videos/{id}/ball-path`: centro del pallone visto nella pre-analisi, con gli stacchi di regia). Il percorso è in **tempo del video**, così tagli e rallenty non lo staccano; levigato con una media su ±0,5 s, mai attraverso uno stacco.
- **Casi limite**: la finestra si ferma al bordo del fotogramma; a uno stacco di regia salta, non scivola (stacchi della pre-analisi; per il giocatore anche un salto di oltre il 12% del fotogramma in 0,4 s); prima e dopo il percorso resta ferma dove comincia e finisce; nelle dissolvenze ogni clip è ritagliata con la sua finestra prima della dissolvenza; il fermo immagine ha una finestra sola; i video non 16:9 hanno le bande come oggi, la finestra si misura sul 16:9.
- **Cartelli e banner per il formato** (`graphics.ts`, unico per anteprima ed export): il banner misura sul lato corto, il numero resta a destra, e sul verticale sale sopra la parte che le app coprono coi loro pulsanti (`BANNER_SAFE_BOTTOM`, 230 px su 1080); il cartello titolo verticale o quadrato mette lo stemma sopra e le scritte una sotto l'altra; il cartello formazione è, in questa prima versione, il cartello 16:9 al centro sullo sfondo del tema; il cartello semplice prende la misura del lato corto. Su 16:9 tutto resta identico a prima.
- **Anteprima**: la finestra è il riquadro tratteggiato, il resto scurito; «Come uscirà» (e «Presenta») mostra solo la finestra. I cartelli sono disegnati nella finestra, con clic e trascinamenti nelle loro coordinate. Il banner è disegnato nella finestra come nell'export.
- **Export**: `plan.ts` manda `output.crop_width/crop_height` (1080×1920 o 720×1280; 1080×1080 o 720×720) e per ogni clip `crop` (centro della finestra a ogni fotogramma, o un valore solo) e `post` (il banner disegnato alla misura del video ritagliato). `render.py` compone a 1920×1080 come oggi, poi `sendcmd` + `crop` sposta la finestra fotogramma per fotogramma (fotogramma n a n/fps), poi `scale` alla misura finale e il livello `post`; i cartelli nascono direttamente alla misura finale. Unione dei segmenti invariata. La pagina Export mostra la misura dal formato del montaggio; le «Clip dai tag» restano 16:9.
- **Caso d'oro comune**: `tests/golden-crop/cases.json` (scritto da `app/src/editor/crop.test.ts`, letto da `engine/tests/test_vertical_export.py`): stesse finestre e stessi pixel di bordo in anteprima ed export, con rallenty, stacco e bordo. Un montaggio 16:9 manda la stessa richiesta e lo stesso comando ffmpeg di prima (test).
- **Limiti della prima versione**: la lente non viene spostata dentro la finestra (va messa dove esce); il cartello formazione verticale è quello orizzontale al centro. Tolti dal completamento qui sotto (F6c).

#### 3.3ter Completamento dell'export verticale (F6c, dicembre 2026)

- **Obiettivo**: togliere i due limiti di F6. Su un montaggio 9:16 o 1:1 la lente esce sempre intera nella finestra, e il cartello formazione è disegnato per il formato invece di essere il 16:9 rimpicciolito al centro.
- **Lente dentro la finestra**:
  - Vale solo per i montaggi 9:16 e 1:1, su clip e fermi immagine; su 16:9 nulla cambia.
  - A ogni fotogramma la lente parte da dove la metterebbe il 16:9 (distanza dal punto, tracciamento, campo). Se il vetro sborda dalla finestra, scivola **in orizzontale** fino a stare dentro, con un margine del 2% della larghezza del fotogramma. In verticale non serve: la finestra è alta quanto il fotogramma.
  - Se il vetro è più largo della finestra (la «Grandezza» arriva a 0,4, la finestra 9:16 è 0,32), si rimpicciolisce fino a starci dentro. Lo zoom resta quello scelto.
  - Il punto ingrandito non cambia: se sta fuori dalla finestra, la lente mostra comunque quel punto, e il segno sul punto e la linea che lo unisce al vetro escono tagliati. Serve per ingrandire chi è appena fuori dall'inquadratura.
  - Con una finestra che segue un giocatore o il pallone, il vetro si muove con la finestra, che è già levigata. A uno stacco di regia salta con lei.
- **Lente, dove si calcola**:
  - Un solo punto per anteprima ed export: `Scene` riceve la finestra in quell'istante (`window: { left, width }`, in quote del fotogramma, da `crop.windowAt`). `lensAt` la applica, quindi bordo e segno (`drawGraphic`), immagine ingrandita in anteprima (`Viewer.drawLensPicture`) ed export (`plan.lensFrames`) danno la stessa posizione.
  - `stateKey` aggiunge la posizione del vetro solo quando la finestra lo ha spostato: il bordo diventa un PNG per fotogramma solo mentre il vetro si muove davvero.
  - `render.apply_lens` non cambia: riceve già le posizioni sul 16:9, prima del ritaglio.
- **Lente, nell'editor**: il vetro si vede dove uscirà, sia nella vista intera sia in «Come uscirà». Trascinandolo si cambia la sua distanza dal punto come oggi; se lo si lascia fuori dalla finestra, torna al bordo della finestra.
- **Cartello formazione 9:16** (1080×1920):
  - In alto l'intestazione: stemma, occhiello, squadra e modulo, con il modulo su una riga sua sotto la squadra.
  - Al centro il campo **in verticale**, con la squadra che attacca verso l'alto: largo quanto il cartello meno i margini, alto in proporzione.
  - Sotto la panchina su due colonne, poi l'allenatore. Senza panchina il campo si allunga e l'allenatore va sotto il campo.
  - Niente nella fascia in basso che le app coprono coi loro pulsanti (`BANNER_SAFE_BOTTOM`), come il banner.
- **Cartello formazione 1:1** (1080×1080):
  - Intestazione in alto, campo in verticale a sinistra (circa il 62% della larghezza), panchina e allenatore in una colonna a destra.
  - Senza panchina, il campo è al centro con l'allenatore sotto.
- **Posti dei giocatori**: i dati non cambiano (`LineupSpot.x` dalla propria porta a quella avversaria, `y` dalla sinistra della squadra). Sul campo verticale si leggono così: `x` diventa l'altezza, con la propria porta in basso; `y` diventa la larghezza, con la sinistra della squadra a sinistra. Cambiando formato la formazione resta quella, compresi i giocatori spostati a mano.
- **Nomi**: stessa regola del 16:9, sotto il pallino e larghi fino al compagno sulla stessa linea. Le misure (pallino, nomi, panchina) sono in proporzione al lato corto, come nel banner.
- **Trascinamento nell'anteprima**: `lineupPitch`, `lineupPoint`, `lineupPlace` e `lineupHit` ricevono il formato e danno la geometria di quel formato. In `Viewer` sparisce il calcolo a parte della fascia centrale. I giocatori si spostano sul cartello verticale come su quello orizzontale.
- **Export del cartello**: i cartelli nascono già alla misura finale (F6), quindi basta il disegno nuovo e il motore non cambia. `lineupAssets` resta uguale.
- **Casi limite**:
  - Nomi lunghi su un campo stretto: vanno su due righe e si rimpiccioliscono, come oggi.
  - Panchina lunga (12 o più): le righe si abbassano fino a starci, come oggi.
  - Stemma che non c'è: le scritte partono da sinistra.
  - Sfondo chiaro del tema: stessi colori del testo del 16:9.
  - Un montaggio che torna a 16:9 ridà il cartello di prima.
- **Accettazione**:
  - Test di `graphics` per `lensAt` con la finestra: dentro resta uguale, fuori scivola nel bordo, troppo grande si rimpicciolisce.
  - Test di `plan.lensFrames` su un montaggio 9:16 con la finestra che segue un percorso: il vetro sta dentro in ogni fotogramma. Un montaggio 16:9 dà la stessa richiesta di prima.
  - Test della geometria del cartello per i tre formati: `lineupPoint` e `lineupPlace` sono l'una l'inverso dell'altra, `lineupHit` trova il pallino, i pallini stanno dentro il campo e fuori dalla fascia in basso.
  - Disegno del cartello 16:9 identico a prima, confrontato sulle chiamate al canvas registrate.
  - Schermate del cartello in 16:9, 9:16 e 1:1, con e senza panchina, in `docs/screenshots/f6`.

### 3.4 Pagina **Export**

- **Cosa**: (a) la sequenza completa; (b) le singole clip della sequenza, ognuna con le grafiche messe nell'Editor; (c) clip "grezze" dal bin per codice, con nomi automatici (es. `23m15s_TransizioneNegativa.mp4`).
- **Formato**: MP4 H.264 (compatibilità massima) o HEVC; risoluzione 1080p o originale; qualità/bitrate; audio sì/no. Verticale 9:16 e quadrato 1:1 dal formato del montaggio (§3.3bis).
- **Accelerazione hardware** sul Mac (VideoToolbox).
- **Coda di export** con avanzamento; più export in serie.
- Export dei **dati**: XML compatibile con Sportscode, CSV, JSON del progetto, dati di tracking.

### 3.5 Pagina **Report** (richiede internet) → PDF

- **Selezione squadra** e periodo di riferimento; di solito la squadra analizzata o il prossimo avversario.
- **Sezioni del PDF**:
  - quadro generale: risultati recenti, classifica, forma, Elo
  - **rosa** con schede giocatore: ruolo, età, nazionalità, piede, altezza, minuti, gol, assist, xG/xA, cartellini, valore di mercato, presenze recenti
  - **probabile formazione**: stimata dalle ultime distinte, da squalifiche e infortuni (se la fonte li offre) e dai minuti giocati; sempre modificabile a mano
  - **analisi del dato**: statistiche di squadra (xG prodotti e concessi, tiri, PPDA, possesso…) confrontate con la media del campionato
  - **dati propri dal video**: heat map, posizioni medie, schieramento reale in possesso e non possesso, eventi taggati (es. da dove nascono le transizioni subite)
  - **sintesi testuale** scritta dall'LLM a partire da tutti i dati, modificabile prima dell'export
- **Video**: un PDF non riproduce bene i video. Ogni sezione mostra un fotogramma della clip con un **link o QR code** al file esportato. Le clip vengono salvate in una cartella accanto al PDF, da consegnare insieme.
- Ogni report è una **"fotografia" datata**: riporta quando e da quale fonte sono stati presi i dati. Una volta generato si consulta anche offline.

**Prima versione (decisa con l'analista, ottobre 2026): report sull'avversario dalle sue ultime 5 partite.**
- Le 5 partite arrivano dai dati aperti (o, senza campionato, dalle gare in MatchMind in cui compare la squadra); l'analista può togliere partite e cambiare il collegamento a una gara di MatchMind. Valgono anche partite **non analizzate**: entrano con i soli dati aperti e il report lo dichiara.
- Contenuto: tabella delle partite (risultato, tiri, tiri in porta, angoli, xG, xGA, PPDA, se analizzata in MatchMind) con medie; sintesi, punti di forza e deboli; fase di possesso e di non possesso (momenti, durata, esiti, **heat map dell'avversario** sommate sulle partite con pre-analisi AI, attacco verso destra); transizioni; palle inattive a favore e contro; eventi; indicazioni per la partita; note dell'analista; copertura dei dati e fonti.
- Tutto è letto dal punto di vista dell'**avversario**: nelle gare in MatchMind conta solo il lato in cui gioca (anche se lì era analizzata l'altra squadra). Contano solo i tag confermati.
- **Sintesi con Claude Opus 5.5** (chiave API dell'analista, salvata solo sul Mac): riceve solo numeri e conteggi aggregati, mai video o immagini; risponde in sezioni con uno schema fisso; il testo è modificabile prima dell'export. Se la richiesta viene rifiutata, il servizio passa da solo al modello di riserva consigliato da Anthropic.
- **PDF offline** (ReportLab) costruito dagli stessi blocchi dell'anteprima nella pagina.
- Rimandati: rosa e schede giocatore, probabile formazione, classifica ed Elo, confronto con la media del campionato, fotogrammi e link alle clip.

**Revisione (novembre 2026, superata dalla versione successiva): report della squadra analizzata, ultime 5 partite in massimo 3 pagine.**
- Squadra di partenza = quella **analizzata** nella gara aperta (casa se non è indicata); un clic passa all'altra, e si può scrivere qualsiasi nome. Il report vale per la propria squadra come per un avversario.
- Le 5 partite arrivano da **ESPN** (`/api/espn/team-form`): nella competizione della gara, fino al giorno della gara compreso ("Partite fino al"). Per ogni partita: risultato, modulo, marcatori e statistiche di squadra per e contro (possesso, tiri, passaggi e precisione, lanci, cross, contrasti, intercetti, respinte, falli, fuorigioco, parate, cartellini); in più la **rosa** sulle 5 partite (titolare, presenze, minuti, gol), i moduli usati e il **logo**. xG, xGA e PPDA da **Understat** quando copre il campionato. football-data.co.uk resta come fonte alternativa.
- Impaginazione: **pag. 1** intestazione con logo, tabella delle partite (risultato, modulo, possesso, tiri, tiri in porta, angoli, xG, xGA, PPDA, se analizzata), medie, tabella compatta dei numeri ESPN (squadra contro avversari), marcatori, sintesi, punti di forza e deboli; **pag. 2** fasi di possesso e non possesso (primi 5 momenti, heat map affiancate), transizioni, palle inattive; **pag. 3** rosa per minuti (18 giocatori), eventi taggati, indicazioni, note, fonti.
- Il motore impone il limite (`max_pages`: 3): se il contenuto sfora, riprova con testo e immagini un po' più piccoli e poi con tabelle accorciate. A Claude si chiedono testi brevi (sintesi ≤ 90 parole, sezioni ≤ 70, elenchi di 4 voci ≤ 20 parole) e può citare giocatori e moduli solo se sono nei dati.

**Team Report sul modello dell'analista (decisione dell'analista, 14 novembre 2026).** Il report di 3 pagine è **sostituito** da un report unico, più lungo, che ricalca il report di 15 pagine fatto a mano dall'analista su una squadra campione (Roma, 2024-25). **Nessun limite di pagine**: il motore non rimpicciolisce più nulla (`max_pages`, se passato, dà solo un avviso). Un report vecchio si apre ancora: i campi nuovi arrivano vuoti e la sintesi di Claude diventa il commento dei blocchi corrispondenti (`reports.normalize`, `report/model.normalizeDoc`).
- **Ogni pagina** (tranne la copertina): fascia in alto con le due squadre della **prossima partita** (stemmi e nomi), stagione, competizione e giornata, data e ora, stadio; titoli di sezione numerati e colorati come nel modello.
- **Copertina**: «Team Report», giornata, stagione, competizione scritta (niente loghi di lega: sono marchi), stemma della squadra (ESPN, già in cache), nome su una fascia nel colore della squadra, allenatore, data/ora e stadio della prossima partita, le 5 sezioni con le linguette colorate.
- **1 Rosa e statistiche**: #, giocatore e ruolo, nato il (età al giorno della partita), nazionalità (sigla, niente bandiere scaricate), altezza, piede, presenze, gol, minuti, tiri / assist / falli subiti per 90' (solo con almeno 90'). Bio dalla rosa ESPN (`teams/<id>/roster`: nascita, altezza in pollici convertita, cittadinanza, infortuni), stagione dalle distinte ESPN di tutte le gare di campionato fino alla data (`espn.season_figures`, distinte finite in cache per sempre), piede preferito e allenatore da FotMob (`fotmob.people`, `player_bio`, pagine giocatore in cache 90 giorni). I passaggi chiave del modello non sono nei dati gratuiti. Tutte le celle sono modificabili; ricaricando da ESPN le celle cambiate a mano restano (`edited`).
- **2 Team overview**: allenatore, sistema, probabile formazione su campo verticale con titolare (numero, COGNOME, altezza, piede) e alternative sotto, da chi ha giocato in quel posto nelle ultime distinte (assegnazione ungherese dei posti di ogni gara a quelli della gara più recente col modulo più usato; chi è entrato al suo posto conta mezzo). Infortunati (precompilati dagli infortuni ESPN), squalificati, dubbi: modificabili, come titolari e alternative.
- **3 Analisi dati** (Fase offensiva / Fase difensiva): mappe di squadra sulle gare collegate, dai tag confermati di quel tipo e, dove mancano, dalla pre-analisi: fine del primo passaggio della costruzione bassa (percentuali per zona), partenza degli ingressi in area (griglia con conteggi e modo), cross (partenza e arrivo), recuperi alti (entro 40 m dalla porta, pieni se seguiti da un tiro entro 15 s), assetto medio FP/FNP (`ai/teamMetrics.phaseAverages`, pesato sui secondi); in difesa progressione concessa (partenza/arrivo delle azioni avversarie avanzate di almeno 15 m), ingressi in area e cross concessi. Nessuna classifica per giocatore (dal video i giocatori non sono riconosciuti). Ogni blocco ha un commento modificabile; Claude li propone (solo quelli vuoti) con lo stesso tono del modello, ricevendo solo conteggi per zona e numeri.
- **4, pagina d'apertura: ultime formazioni** (25/12/2026): tabella delle ultime partite (data, avversario, risultato, modulo, modulo avversario, novità nell'undici), moduli usati, linea difensiva, sempre titolari, commento e un campo piccolo per gara con la disposizione. Le gare senza pre-analisi hanno poi inizio e fine gara, due per pagina: a fine gara chi entra sta al posto di chi esce e il modulo resta quello iniziale. Undici e modulo si correggono, o si scrivono, nel pannello Formazioni.
- **4 Formazioni schierate**: per ogni partita «Casa – Ospiti risultato», competizione, giornata, data, sistema, allenatore; per ogni tratto tra un cambio e l'altro (cambi ESPN entro 4 minuti insieme) due campi affiancati, FP su verde e FNP su arancio, con le posizioni medie della squadra in quella fase (possessi di `ai/proposals`) abbinate ai posti della formazione ESPN del tratto (assegnazione ungherese sulle forme centrate, campione per campione), modulo contato dalle linee della forma media, avversari come pallini, subentrati nel riquadro rosso, colonna dei cambi («77° Castro -> Malen») e marcatori in fondo. Senza pre-analisi: formazione iniziale ESPN, dichiarata. Con tracking ma senza distinta (dati aperti con squadre anonime): forme senza nomi.
- **5 Palle inattive** «A favore» / «Contro» come l'ultima pagina del modello: battitori dai giocatori indicati sui tag, saltatori suggeriti dalle altezze della rosa, rigoristi dai gol su rigore ESPN, tabelle (in battuta, saltatori, limite area, copertura; marcatura a uomo / a zona / mista, al limite) dalle caratteristiche delle palle inattive di `ai/patterns`, mappa delle battute dei corner per lato. Calcolate finché l'analista non le modifica; poi restano sue («Ricalcola dai dati» le riporta ai valori calcolati).
- **Niente riquadri vuoti** (25/12/2026): «Analisi dati» e «Palle inattive» senza dati né commenti restano fuori dal PDF e dall'indice, e le altre si rinumerano (`compose.printedSections`); escono anche mappe senza episodi, fasi, righe e tabelle vuote, assenze non scritte, colonna del piede se nessuno ce l'ha. Cosa manca e come rimediare lo dice il pannello della sezione (`sections.missingAdvice`). I saltatori suggeriti, da soli, non fanno una sezione. Una gara con quattro tratti ne ha due per pagina, a 90 mm.
- Calcoli pesanti in un worker (`report/report.worker.ts`), immagini disegnate su canvas a risoluzione di stampa (PNG), PDF ReportLab dagli stessi blocchi dell'anteprima (nuovi blocchi: intestazione, copertina, titolo di sezione, fascia, sottotitolo, tabella in stile modello, colonne, riquadro, campi, commento).
- Mancano rispetto al modello, perché non ci sono nei dati gratuiti o dal video: expected threat e classifiche per giocatore, uno-due, passaggi chiave, xA da palla inattiva, foto dell'allenatore, reti di passaggi.
#### 3.5bis Fermo come immagine e «Momenti chiave» nel report (F10, dicembre 2026)

Idea presa da un report professionale visto dall'analista (28/12/2026): pagine con il fotogramma annotato, accanto la ricostruzione dall'alto e sotto l'osservazione tattica. Lì la ricostruzione è disegnata a mano («approximate positions, not tracking data»); qui viene dalla pre-analisi. Due pezzi, in quest'ordine: il secondo usa il primo.

**F10a: un fermo immagine del Montaggio come immagine**
- **Obiettivo**: salvare un fermo immagine con le sue grafiche come file PNG, uguale al fotogramma che esce nel video.
- **Dove**: nel Montaggio, con la testina su un fermo immagine (o un fermo selezionato), comando «Salva il fermo come immagine» nel menu File (`editor:still`, in `COMMANDS` dei due lati) e nella barra del fermo. Sui tratti di clip il comando è spento con il suggerimento «Fai prima un fermo immagine (F)»: le grafiche di una clip cambiano nel tempo, il fermo ha un istante solo.
- **Come esce**:
  - Formato del montaggio: 1920×1080 in 16:9, ritagliato in 9:16 e 1:1 come il video (stessa finestra, stessa lente dentro la finestra di F6c). Banner compreso se è acceso: è il fotogramma del video.
  - Nella cartella degli export della gara, con nome «<montaggio> – fermo <n>.png» (`n` = numero del fermo nel montaggio); avviso a lavoro finito con «Mostra nel Finder».
- **Come si fa**: è un export con `mode: "still"` (`ExportIn`) e un solo elemento `freeze`. L'interfaccia prepara le grafiche come per l'export (`exportRunner`, livelli sopra, sotto, lente, `post`); il motore (`render.render_still`) compone il fotogramma con gli stessi passi del segmento del fermo (`_composite_under`, `apply_lens`, livelli, ritaglio, `post`) e scrive un PNG (`.part` poi rinomina, cartella di lavoro sempre cancellata). Passa dal `JobRunner` come ogni export, quindi si vede nel centro dei lavori, si annulla e può andare in coda. Rotta: quella degli export; la richiesta con `mode: "still"` deve avere un solo elemento, di tipo `freeze` (altrimenti 422).
- **Accettazione**: test del motore che confronta il PNG con il primo fotogramma dello stesso fermo esportato come video (stesse grafiche, sotto ai giocatori e lente compresi; tolleranza della compressione video); test della rotta (`still` con due elementi o con una clip → 422); test dell'interfaccia che il comando è acceso solo su un fermo.

**F10b: sezione «Momenti chiave» nel report**
- **Obiettivo**: nel report della squadra, una sezione con le azioni scelte dall'analista: fermo annotato, vista dall'alto nello stesso istante, osservazione e implicazione.
- **Da dove arriva un momento**: nel Montaggio, con la testina su un fermo, «Aggiungi al report…» (`editor:to-report`, menu File e barra del fermo). La finestra chiede:
  - **Report**: solo quelli la cui squadra gioca in questa gara (stesso confronto dei nomi di «Squadra e partite», `matchesFromProjects`); se non ce n'è nessuno lo dice, con «Nuovo report» che lo crea per la squadra analizzata.
  - **Titolo**: proposto dal tag confermato della squadra del report sotto il fermo (nome della sottofase o del momento, es. «Costruzione bassa»), modificabile.
  - Poi, in background: il fermo come in F10a ma **sempre 16:9 e senza banner** (nel report il banner è rumore e la pagina è verticale), ridotto a JPEG 1600×900; la vista dall'alto nello stesso istante del video con `topDownSnapshot`, girata in modo che **la squadra del report attacchi verso destra** (`attackDirection`, come «Vista dall'alto: … attacca verso destra» di Impostazioni AI), in JPEG 1200 px. Senza pre-analisi il momento ha solo il fermo, a tutta larghezza.
- **Cosa si salva** (`ReportDoc.moments`, al massimo 12):
  - `{ id, project_id, video_id, t, match, date, minute, score?, title, observation, implication, still, field? }`.
  - `match` e `date` dalla gara («Blackburn – Derby», data della gara); `minute` da `derive.matchMinute`; `score` = risultato in quell'istante dai gol ESPN della gara (`placeMatchEvents`), assente se la gara non ha la cronaca.
  - `still` e `field` sono **nomi di file** nella cartella del report (`moment-<id>-fermo.jpg`, `moment-<id>-campo.jpg`), non immagini dentro il JSON: il report si salva a ogni modifica e resterebbe di molti MB.
  - Rotte nuove: `PUT /api/reports/{id}/files/{name}` e `GET …/files/{name}` (solo nomi `moment-<id>-(fermo|campo).jpg`, solo JPEG, massimo 4 MB), `POST /api/reports/{id}/moments` che aggiunge il momento dal lato del motore (non si sovrascrive un salvataggio del report in corso). `reports.normalize` e `normalizeDoc` tengono `moments` allineati; togliere un momento toglie anche i suoi due file; eliminare il report li elimina con la cartella.
- **Nel PDF**:
  - Sezione nuova `momenti`, **ultima**: «N Momenti chiave». Esce solo se c'è almeno un momento (`printedSections`, niente riquadri vuoti) e si toglie con la casella «nel PDF» come le altre.
  - Momenti in ordine di gara (data) e di tempo, spostabili a mano; prima dei momenti di ogni gara una riga con «Casa – Ospiti risultato · data».
  - Ogni momento: sottotitolo «Titolo · 30' · 0–0»; sotto due colonne, fermo al 60% e vista dall'alto al 40% (alla stessa altezza); sotto un riquadro con l'osservazione (fino a tre righe) e, in grassetto, l'implicazione. Due momenti per pagina; **un momento non si spezza mai tra due pagine** (blocco `box` con `keep: true` → `KeepTogether` in `report_pdf`).
  - Le immagini entrano nei blocchi come `{"type": "image", "report_file": "moment-….jpg"}`: le rotte del PDF e dell'anteprima le leggono dalla cartella del report prima di `build_pdf` (stesso controllo sul nome delle rotte dei file). Così l'anteprima non rimanda megabyte a ogni modifica.
- **Modifica nel report** (come A7): clic sul momento nell'anteprima → pannello con titolo, osservazione, implicazione, «Sposta su / giù» e «Togli dal report». Osservazione o implicazione vuote mostrano il segnaposto solo nell'anteprima, mai nel PDF esportato.
- **Claude**: non scrive i testi dei momenti (riceve solo numeri, mai immagini): nessun «Scrivi con Claude» sui momenti, e i loro id non entrano in `COMMENT_BLOCKS` / `claude.SECTIONS`.
- **Esporta e importa una gara** (F8): un report che usa la gara porta con sé i file dei suoi momenti (`report/<n>/moment-<id>-(fermo|campo).jpg`), nell'elenco dei nomi ammessi e nel test di manomissione.
- **Accettazione**:
  - Test del motore: rotte dei file (nome non ammesso, non JPEG, troppo grande → 422; percorso fuori dalla cartella impossibile), `POST …/moments` (oltre 12 → 422), togliere un momento toglie i file, `normalize` tiene `moments`, `report_file` letto nel PDF, un `box` con `keep` non si spezza, archivio della gara con i file dei momenti e manomissione rifiutata.
  - Test dell'interfaccia: report ammessi per una gara, titolo proposto dal tag sotto il fermo, verso della vista dall'alto per la squadra del report nei due tempi, risultato nell'istante dai gol ESPN, blocchi della sezione (ordine, sottotitolo, due colonne, senza vista dall'alto a tutta larghezza), `printedSections` senza momenti uguale a prima, segnaposto solo nell'anteprima. Il PDF di un report senza momenti resta identico a prima (istantanea di `report/__snapshots__/`).
  - Schermate: la finestra «Aggiungi al report…», il pannello del momento e una pagina con due momenti, in `docs/screenshots/f10`.
- **Fuori da questo blocco** (dopo l'esame, se servono): le frecce e le zone del fermo ridisegnate sulla vista dall'alto (le grafiche «sul campo» sono già in metri), un momento aggiunto da Analisi senza passare dal Montaggio, «Rifai la vista dall'alto» su un momento già salvato, e i testi dei momenti scritti da Claude guardando l'immagine.

#### 3.5ter Report e video con la stessa identità, solo dati sicuri (R1, gennaio 2027, approvata dall'analista il 2/1/2027)

Richiesta dell'analista (2/1/2027): «migliorare l'estetica del report pdf e la completezza di dati, tenendo solo le cose sicure. voglio che graficamente il video che generiamo e il report siano coerenti e di impatto». Pagine di esempio con i dati veri ESPN della Lazio in `docs/screenshots/r1/` (copertina, «Risultati e numeri», «Formazioni», cartello «Numeri» del video, banner del video, più `report-esempio.pdf`): i numeri delle sezioni negli esempi sono indicativi.

**Come leggo «solo le cose sicure»** (confermato dall'analista): nel PDF entra solo ciò che viene da una fonte ufficiale (ESPN: risultati, distinte, cambi, minuti, marcatori, cartellini, statistiche di squadra) o da una decisione dell'analista (tag confermati, battitori indicati sui tag, testi scritti o accettati, momenti scelti). Resta fuori ciò che il programma stima dal video senza che l'analista lo abbia controllato.

**Cosa entra, cosa esce, da quale fonte**

| Contenuto | Oggi | Con R1 | Fonte |
|---|---|---|---|
| Rosa, bio, presenze, minuti, gol, tiri/assist/falli subiti per 90' | sì | sì | ESPN (rosa e distinte), piede e allenatore FotMob |
| **Risultati e numeri** (forma, punti, gol fatti e subiti, medie a partita contro gli avversari: possesso, tiri, tiri in porta, corner, cross, passaggi riusciti %, lanci, falli, ammonizioni; gol per fascia di 15'; come nascono i gol: rigore, testa, punizione, autogol; marcatori; tabella partita per partita) | **no** (i numeri ESPN ci sono già nei dati ma il report li butta) | **nuova sezione** | ESPN (`box_for` / `box_against`, cronaca) |
| Moduli usati, sempre titolari, undici iniziale e finale per gara, cambi | sì | sì | ESPN |
| Probabile formazione | sì | sì, con la scritta «stimata dalle ultime distinte» | ESPN, regola fissa |
| Assenze (infortunati, squalificati, dubbi) | sì | sì | ESPN + analista |
| Mappe di «Analisi dati» dai tag confermati | sì | sì | tag dell'analista |
| Mappe riempite dalla pre-analisi dove mancano i tag | sì | **no** | stima dal video |
| Assetto medio FP/FNP | sì | **no** | stima dal video |
| Formazioni schierate tratto per tratto con posizioni e nomi dal tracking | sì | **no**: al loro posto undici iniziale e finale ESPN (come oggi per le gare senza pre-analisi) | stima dal video |
| Palle inattive: battitori dai tag, rigoristi dai gol su rigore, numero di corner | sì | sì | tag + ESPN |
| Palle inattive: saltatori suggeriti dalle altezze, marcatura a uomo / zona / mista, copertura, al limite (calcolati) | sì | **no**, salvo quelli scritti o corretti dall'analista | stima |
| Momenti chiave: fermo, osservazione, implicazione | sì | sì | analista |
| Momenti chiave: vista dall'alto | sì | sì, con la didascalia «posizioni dalla pre-analisi» (il momento l'ha scelto e visto l'analista) | pre-analisi |
| Commenti scritti con Claude | sì | sì: Claude riceve solo i numeri che stanno nel PDF | numeri del report |
| Piè di pagina «Fonte: …» su ogni pagina e fonte di ogni sezione nell'indice della copertina | no | sì | — |

Interruttore per report «Solo dati sicuri», **acceso di base**: spento, tornano i blocchi stimati di oggi, ognuno con l'etichetta «stima dalla pre-analisi». Così nulla si perde e l'esame usa la versione sicura.

**Stile comune a report e video** (linguaggio «Regia», lo stesso dei cartelli e del banner di oggi)
- Un solo colore della squadra per tutto: lo stesso `StudioLook` del montaggio (colore ESPN della squadra, reso visibile se troppo scuro; stemma ESPN). Nel report sparisce l'arcobaleno delle sezioni (rosso, arancio, giallo, verde, blu, viola) e il blu fisso `#1d9bd7` delle fasce. Su carta il colore della squadra fa solo da riempimento (con l'inchiostro scuro sopra se è chiaro), mai da testo.
- Grafite `#111213` / `#1F2023` e scuro della squadra (`darkFrom`) come nel video; carta bianca per le pagine interne; campo Trama scuro `#14281A` per tutti i campi (la vista dall'alto dei momenti lo usa già).
- Caratteri: Barlow Condensed in maiuscolo spaziato per titoli, etichette e numeri grandi (come banner e cartelli); Inter per il testo (al posto di DejaVu, che resta solo per le lettere che mancano). Si aggiungono i TTF di Inter 400/600 e Barlow Condensed 800 (licenza OFL) in `engine/trama_match/fonts/`.
- **Intestazione di pagina = il banner del video in piccolo**: blocco colore con lo stemma a sinistra, barra scura con squadra e «ultime 5 partite fino al…», prossima partita, blocco colore col numero di pagina a destra, filo colore sotto.
- **Titolo di sezione = striscia «Regia»**: numero sul blocco colore, nome sulla barra grafite, fonte a destra («FONTE ESPN», «TAG CONFERMATI»).
- Tabelle senza griglia: intestazioni in Barlow grigio, righe a filo sottile, numeri in Barlow. Commenti con la barra colore a sinistra al posto del riquadro nero. Confronti squadra / avversari come barre affiancate (colore / grafite).
- Copertina come il cartello titolo del video: nome della squadra enorme, «Team report» nel colore, prossima partita, indice a strisce con la fonte di ogni sezione, campo Trama in fondo.

**Video**
- Banner, cartello titolo e cartello formazione restano come sono (sono già la base dello stile): cambia solo che prendono lo stesso colore e stemma del report della squadra.
- **Nuovo cartello «Numeri»** (voce del menu «Cartello», accanto a «Titolo» e «Formazione»; serve la partita riconosciuta su ESPN): forma delle ultime 5 fino alla data della gara, punti, gol fatti e subiti, cinque medie a confronto con gli avversari (possesso, tiri, tiri in porta, corner, passaggi riusciti %), fonte in basso. Si cambia solo l'intestazione. Stessi numeri e stesso calcolo della pagina «Risultati e numeri» del report (una funzione sola), disponibile in 16:9, 9:16 e 1:1 come gli altri cartelli. È un'istantanea: i numeri restano quelli del giorno in cui si crea.

**Come si fa (in breve)**
- Motore: `report_pdf.py` (intestazione, striscia di sezione, tabelle, commenti, copertina, piè di pagina con fonte; colori dal tema del report invece delle costanti blu), `brand.py` invariato, font nuovi.
- Interfaccia: `report/compose.ts` (sezione `numeri`, fonti, interruttore), `report/model.ts` (`ReportDoc.safeOnly`, tema), funzione comune dei numeri in `report/` usata anche da `editor/numbersCard.ts` e `graphics.drawNumbersCard`; `reports.normalize` e `normalizeDoc` allineati.

**Accettazione**
- Test: con «Solo dati sicuri» nessun blocco stimato nel PDF (mappe da pre-analisi, assetto medio, formazioni dal tracking, saltatori e marcature calcolati); spento, tornano con l'etichetta. Calcolo dei numeri contro due gare ESPN vere in cache (medie, fasce, tipi di gol). Il cartello «Numeri» dà gli stessi valori della pagina. Un report vecchio si apre (tema e interruttore arrivano di base).
- Istantanee dei blocchi e dei cartelli aggiornate; schermate prima/dopo del PDF e del cartello in `docs/screenshots/r1/`.

**Com'è stato fatto** (2/1/2027): numeri in `report/numbers.ts` (`teamNumbers`, fasce e tipi di gol solo sulle gare la cui distinta ESPN ha tutti i gol del risultato), filtro dei dati sicuri in `report/safe.ts` (`safeComputed`, `safeSetPieces`; le mappe sicure sono `Computed.zonesSafe`, solo tag), tipo di gol ESPN in `espn.goal_how`, cartello in `editor/numbersCard.ts` + `graphics.drawNumbersCard`. Claude riceve i numeri della sezione (`facts.risultati_e_numeri`) e, in modo sicuro, solo ciò che il PDF stampa.

**Fuori da questo blocco**: xG e PPDA di Understat (sono stime di un modello esterno), classifica del campionato, confronto con la media del campionato.

#### 3.5quater Ogni clip del video spiegata nel report (R2, gennaio 2027, approvata dall'analista il 2/1/2027)

Richiesta dell'analista: «cercherei anche un legame tra video e report perché poi per ogni clip video ci deve essere la spiegazione dettagliata nel report». Scelte approvate: **due schede per pagina** con il fotogramma grande, **la spiegazione lunga solo nel report** (non nel video), **lo stesso titolo nel video e nella scheda** (si cambia in un posto e vale per entrambi).

**Il legame**: il video montato e il report parlano delle stesse azioni con lo stesso numero e lo stesso titolo. Chi guarda la clip 07 nel video trova nel report la scheda 07; la scheda dice dove è nel video.
- Il numero è quello del banner (`model.bannerInfos`): tagli e fermi immagine della stessa azione tengono il numero, i cartelli e le clip col banner nascosto non contano. Col banner spento le clip si numerano lo stesso, nell'ordine del video.
- Titolo e descrizione breve sono `banner_title` / `banner_text` della clip (di base l'etichetta): si cambiano nel Montaggio e la scheda li legge dal montaggio a ogni apertura e a ogni PDF. La scheda prende le parole con cui il banner compare la prima volta.
- I testi li scrive l'analista: Claude non scrive le spiegazioni e non riceve le immagini (le clip non sono in `claude.SECTIONS`).

**Nel report: sezione «Le clip del video»** (settima, dopo Palle inattive e prima di Momenti chiave; si stampa solo se un montaggio collegato ha clip)
- Si collegano fino a 6 montaggi (`ReportDoc.clip_links`: gara e montaggio), dalla sezione o dal Montaggio.
- Una fascia per montaggio (nome, gara, data), poi una scheda per numero, mai spezzata: la barra del banner del video (`clipbar`: titolo e descrizione sulla barra grafite, minuto di gioco, risultato in quel momento da ESPN e «video 03:42» = dove inizia nel file esportato, il numero a due cifre sul blocco colore della squadra), il fotogramma (80 mm), la spiegazione e, in grassetto, «Cosa vuol dire».
- Con «Solo dati sicuri» o senza, nessuna vista dall'alto nelle schede.
- L'indice dice quante clip sono senza spiegazione o senza immagine. Le spiegazioni di clip tolte dal montaggio (o di un montaggio scollegato) restano nella sezione sotto «Clip non più nel montaggio», fuori dal PDF, finché l'analista non le elimina.

**Dove vivono i dati**
- La chiave di una clip è «id del montaggio : id del primo elemento della sua azione»; una spiegazione salvata su un altro elemento della stessa azione (il primo è stato tagliato via) si ritrova. Riordinare le clip cambia i numeri, non le spiegazioni.
- `ReportDoc.clip_notes` (spiegazione fino a 4000 caratteri, «cosa vuol dire» fino a 2000) e `clip_images` (`clip-<12 esadecimali>.jpg` nella cartella del report) cambiano solo con `PUT /api/reports/{id}/clip-notes`, `DELETE /api/reports/{id}/clips/{chiave}` e l'export del fermo con `report.clip`: un salvataggio della pagina non li tocca, così il Montaggio e il report possono scrivere la stessa spiegazione.
- Viaggiano con la gara esportata (`transfer.py`: immagini delle clip nell'elenco dei nomi ammessi, `clip_links` riportati sulla gara nuova all'importazione).

**Nel Montaggio**, nell'inspector di clip e fermi: «Spiegazione nel report» (gli stessi due testi della scheda, salvati con la stessa rotta; se il montaggio non è collegato, «Collega a un report…» tra i report della squadra) e «Prepara le immagini per il report»: un fermo per numero, come i momenti chiave (JPEG 1600×900 nella cartella del report). Per ogni azione il fermo immagine che contiene, a metà, con le sue grafiche; senza fermo, il fotogramma a metà della clip senza grafiche (le grafiche di una clip seguono il tempo del video).

**Com'è stato fatto** (2/1/2027): logica in `report/clips.ts` (`clipCards`, `pictureOf`, `orphanKeys`, `clipBlocks`), montaggi letti da `report/useClipMontages.ts`, pannello `report/ClipsEditor.tsx`, Montaggio in `editor/ClipReportNote.tsx`, barra nel PDF `report_pdf.ClipBar`, dati e rotte in `reports.py` (`set_clip_note`, `set_clip_image`, `remove_clip`).

**Fuori da questo blocco**: QR code o link dal PDF al video (il video non sta online), il richiamo «vedi momento chiave 3» quando un momento viene da una clip collegata, il collegamento automatico del montaggio, titolo e descrizione modificabili dalla scheda del report (si cambiano nel Montaggio), testi scritti da Claude, sottotitoli nel video.

#### 3.5quinquies Il report segue il montaggio collegato (R3, gennaio 2027, scelta dall'analista il 2/1/2027)

Video e report devono restare coerenti anche quando colori e stemma si cambiano a mano. Tra «aspetto salvato per squadra» e «il report segue il montaggio», l'analista ha scelto il secondo.
- Con almeno un montaggio collegato in «Le clip del video», il report prende colore, sfondo e stemma dal «Logo e colori» del **primo** montaggio collegato (quello che il suo banner disegna: scelte a mano comprese, stemma caricato compreso, «nome della squadra» = niente stemma). Valgono per copertina, intestazione, strisce delle sezioni, mappe e schede delle clip.
- Nella «Copertina» il colore è spento e una riga dice da quale montaggio viene e che si cambia nel Montaggio.
- Senza montaggio collegato tutto resta com'era: colore della copertina, altrimenti quello ESPN della squadra; stemma ESPN.
- Un cambio fatto nel report non torna nel video (scelta consapevole). Nulla si salva nel report: il colore si legge dal montaggio a ogni apertura e a ogni PDF.

**Com'è stato fatto**: `report/look.ts` (`montageLook`, `withLook`, `withLogo`), `LoadedMontage.look`, `compose.reportLook(doc, look)`.

Nello stesso blocco: nell'inspector del Montaggio «Inizio» e «Fine» della clip stanno ognuno sulla sua riga (prima si accavallavano).


---

## 4. Tagging a doppia prospettiva

Obiettivo: taggare una volta sola e avere già le clip pronte per entrambe le squadre.

**Come funziona.** Ogni evento viene salvato in forma **neutra**, con la **squadra protagonista** dell'azione (chi ha la palla, chi tira, chi recupera, chi commette il fallo). Il nome mostrato dipende dalla prospettiva:

| Evento salvato (neutro) | Visto da chi è protagonista | Visto dall'altra squadra |
|---|---|---|
| Attacco posizionale · protagonista Casa | Attacco posizionale | Difesa posizionale |
| Recupero palla · protagonista Ospite | Recupero palla | Palla persa |
| Tiro · protagonista Ospite | Tiro | Tiro subito |
| Fallo · protagonista Casa | Fallo commesso | Fallo subito |

Se si analizza Casa e si preme *Tiro subito*, l'app salva "Tiro, protagonista Ospite". Analizzando un domani l'Ospite, quella stessa clip compare già come *Tiro*. Non ci sono dati duplicati da tenere allineati.

**Anche i descrittori si convertono**, perché sono relativi alla direzione d'attacco:

| Descrittore | Conversione per l'altra squadra |
|---|---|
| Zona: terzo offensivo / centrale / difensivo | offensivo ↔ difensivo; centrale resta centrale |
| Corridoio: sinistra / centro / destra | sinistra ↔ destra; centro resta centro |
| Esito: positivo / negativo | positivo ↔ negativo |
| Giocatore | resta il giocatore coinvolto |
| Segnala (momento chiave, da rivedere) | invariato |

Anche i tag proposti dall'AI nascono in forma neutra, quindi valgono subito per entrambe le squadre.

Per i **momenti di gioco** (FP, FNP, TP, TN) ogni segmento salva chi ha la palla più due informazioni indipendenti: come attacca chi ha la palla e come difende l'altra squadra. Dettagli ed esempi in [PULSANTIERA.md](PULSANTIERA.md), sezione 6.

---

## 5. Modello dei dati

```
Progetto (gara)
├── info: competizione, giornata, data, stadio, risultato, stemmi, fonte dati
├── Squadre (2)        nome, colori maglia (giocatori, portiere)
├── Formazioni         titolari, panchina, modulo dichiarato, per squadra
├── EventiUfficiali[]  cambi, gol, cartellini (dalla fonte o manuali) con minuto
├── Video[]            file sorgente (percorso), parte di gara, offset calcio d'inizio,
│                      fps, proxy
├── Calibrazione[]     per video: omografie (per fotogramma o fotogrammi chiave)
├── Tracking           posizioni nel tempo (file Parquet a parte, non nel DB)
│   ├── tracce: id, squadra, giocatore associato, intervallo
│   └── campioni: t, id traccia, x/y immagine, x/y campo (m), affidabilità
├── Pulsantiera        modello di codici (nome noi / nome loro) e descrittori
├── Evento[]           codice, squadra protagonista, inizio, fine,
│                      descrittori[] (neutri, riferiti al protagonista),
│                      giocatori[], nota,
│                      origine (manuale | AI), stato (proposto | confermato | scartato),
│                      affidabilità AI
├── Sequenza[]         (Editor) squadra di riferimento; elementi: clip → evento o
│                      intervallo libero, in/out, velocità, transizioni;
│                      tracce grafiche
├── Grafica[]          tipo, parametri, fotogrammi chiave, ancoraggio
│                      (schermo | campo | giocatore)
└── Report[]           squadra, data, fonti, sezioni, testo, riferimenti a sequenze
```

Archiviazione:
- **SQLite** per progetto, eventi, sequenze, grafiche e report;
- **Parquet** per il tracking;
- **cartella cache** per proxy, miniature, fotogrammi e dati scaricati.

Il progetto è una cartella autosufficiente e facile da salvare.

---

## 6. Pipeline di analisi AI (camera tattica, anche in movimento)

Tutto gira **in locale**, in background, sulla GPU dell'M1 (Metal/MPS, Core ML dove conviene).

```
video ──► 1. preparazione ──► 2. calibrazione campo ──► 3. rilevamento
          (proxy, fotogrammi)  (punti chiave → omografia)  (giocatori, portieri,
                                                             arbitri, palla)
      ──► 4. tracking + squadre ──► 5. proiezione sul campo 2D ──► 6. eventi
          (ID nel tempo, colori      (coordinate in metri)        (regole + modelli)
           maglia)
      ──► 7. interpretazione LLM ──► 8. revisione dell'analista
          (casi dubbi, descrizioni)    (coda "da confermare")
```

### 6.1 Preparazione
- Lettura con ffmpeg. Analisi a frequenza ridotta (es. 10 fps per i giocatori) con passaggi mirati a frequenza piena dove serve (palla, eventi veloci).
- Rilevamento dei **tagli e salti di inquadratura** (camera spenta o riavviata), per non collegare tracce tra scene diverse.
- **Ripresa TV:** classificazione di ogni inquadratura in *campo largo* / *campo medio* / *primo piano* / *replay* / *altro* (pubblico, panchine, grafiche). Solo campo largo e medio passano alla calibrazione e al tracking; i replay non vengono mai contati come azioni nuove.
- **Ripresa TV:** lettura del **tabellone** (cronometro di gioco e risultato) con OCR, per sincronizzare il minuto senza indicare il calcio d'inizio e per verificare i gol. Le grafiche fisse (tabellone, logo dell'emittente) vengono mascherate, così non disturbano il rilevamento.

### 6.2 Calibrazione del campo (camera mobile)
- Un modello di **rilevamento dei punti chiave del campo** (angoli, intersezioni dell'area, cerchio centrale, dischetti; circa 30 punti) e delle linee calcola per ogni fotogramma l'**omografia** immagine → campo **105×68 m**.
- **Stabilizzazione nel tempo**: si stima il movimento della camera tra fotogrammi consecutivi, si lisciano le omografie e si scartano quelle incoerenti.
- Fotogrammi con pochi punti visibili (zoom stretto): si usa il movimento stimato dall'ultimo fotogramma calibrato.
- **Alternativa manuale**: clic su 4 o più punti noti in alcuni fotogrammi chiave; l'app interpola. Serve anche a correggere l'AI dove sbaglia.
- Indicatore di **qualità della calibrazione** lungo la timeline, per sapere dove fidarsi.

### 6.3 Rilevamento
- Modello di riconoscimento oggetti (famiglia YOLO) **addestrato sul calcio**, con classi giocatore, portiere, arbitro e palla. Si parte da modelli e dataset pubblici, poi si affina se serve.
- **Palla** (la parte più difficile, perché piccola e spesso coperta):
  - analisi a tasselli ad alta risoluzione;
  - modello dedicato;
  - ricostruzione della traiettoria nei buchi (interpolazione e fisica semplice);
  - vincolo: la palla sta sul campo o in aria vicino ai giocatori.

### 6.4 Tracking, squadre e identità
- **Tracking multi-oggetto** (tipo ByteTrack / BoT-SORT) per mantenere l'ID di ogni giocatore nel tempo, con ricollegamento delle tracce interrotte tramite aspetto e posizione sul campo.
- **Squadra**: raggruppamento per colore e aspetto della maglia, guidato dai colori indicati nella pagina Gara. Portieri e arbitri sono riconosciuti a parte.
- **Identità**: i numeri di maglia raramente sono leggibili in camera tattica. Si prova a leggerli quando lo sono, ma lo strumento principale è un **assistente di associazione**: l'analista clicca un giocatore e sceglie il nome dalla formazione. L'app propaga l'associazione sulla traccia e sulle tracce ricollegate, e segnala le incertezze.
- La **formazione aiuta**: modulo e ruoli danno una posizione attesa a ciascun giocatore, quindi l'app può proporre l'associazione. I **cambi** dicono quando un giocatore esce ed entra un altro.

### 6.5 Proiezione 2D e dati derivati
Coordinate in metri per ogni giocatore e per la palla, che permettono di ricavare:
- **heat map** per giocatore, reparto e squadra, filtrabili per fase (possesso / non possesso) e per periodo;
- **posizioni medie** e **schieramento effettivo** (es. 4-4-2 in non possesso, 3-2-5 in possesso), confrontato con il modulo dichiarato;
- ampiezza, profondità, **compattezza**, distanza tra i reparti, altezza della linea difensiva;
- distanza percorsa e velocità, stimate e limitate alla porzione inquadrata (la camera tattica non vede sempre tutti i 22).

### 6.6 Riconoscimento eventi
Due livelli:

**a) Regole sui dati di tracking** (trasparenti e regolabili):

| Evento | Logica (semplificata) |
|---|---|
| Possesso | giocatore più vicino alla palla entro una certa distanza per un tempo minimo; il possesso di squadra si mantiene finché non lo prende l'avversario |
| Passaggio | la palla lascia un giocatore e arriva a un compagno |
| Recupero palla / palla persa | passaggio di possesso all'altra squadra (con contesto: contrasto, intercetto) |
| Transizione +/− | cambio di possesso, più la finestra dei secondi successivi |
| Costruzione / attacco posizionale / contropiede | zona del campo in cui inizia il possesso, numero di avversari dietro la palla, velocità di progressione |
| Pressing alto / blocco medio e basso | altezza della linea di chi difende (4 giocatori di movimento più arretrati) e giocatori avanti nel campo di chi ha palla; soglie modificabili (Analisi → Proposte → Regole) |
| Riaggressione | giocatori della squadra che ha perso palla vicini alla palla subito dopo la perdita |
| Ingresso in area / cross | traiettoria della palla rispetto alle aree |
| Tiro | palla veloce verso lo specchio della porta |
| Palla inattiva | palla ferma, posizione (bandierina → corner; linea laterale → rimessa; area piccola → rimessa dal fondo; altrove → punizione) e disposizione dei giocatori |
| Palla fuori | palla oltre le linee del campo calibrate |

I gol, i cambi e i cartellini recuperati dalla fonte servono da **punti di controllo** per verificare e correggere gli eventi rilevati.

**b) Modelli appresi (in un secondo momento)**: un modello di *action spotting* che impara dai tag confermati dall'analista. Ogni partita revisionata rende l'AI più precisa sul tuo tipo di video.

Ogni proposta ha **affidabilità** e **motivazione** (es. "cambio possesso a 34:12, palla recuperata dal n. 6 in zona centrale").

### 6.7 Ruolo dell'LLM
L'LLM **non analizza ogni fotogramma** (sarebbe lento e impreciso). Lavora su dati già strutturati:
- classifica i casi dubbi guardando una breve sequenza di fotogrammi chiave insieme ai dati di tracking (modello con visione);
- scrive le descrizioni delle azioni;
- risponde a domande ("da quale lato costruiscono?", "quante volte hanno perso palla nella loro trequarti?");
- scrive la sintesi del Report.

**Con 16 GB di RAM:**
- **Locale (Ollama)**: modelli da circa 7-8 miliardi di parametri in versione compressa, anche con visione. Bastano per descrizioni brevi e classificazione dei casi dubbi, ma sono meno affidabili su ragionamenti lunghi. Girano **dopo** la pipeline di visione, non insieme, per non esaurire la memoria.
- **Cloud (Claude), scelto per il Report**: molto più capace nel ragionare su tanti dati e nel leggere le immagini. È consigliato per la **sintesi del Report**, che richiede comunque internet, e come "seconda opinione" sui casi dubbi quando c'è connessione. È a consumo e richiede una chiave API.

Senza cloud l'app funziona comunque in modo completo: cambia solo la qualità dei testi generati.

### 6.8 Prestazioni attese
- Obiettivo: **completezza ed efficacia**, non tempo reale. Una partita (2×45') in **circa 10-15 minuti** sull'M1 Pro è un obiettivo da verificare con i prototipi; meno è meglio.
- Leve:
  - frequenza di analisi adattiva;
  - modelli ottimizzati per Apple Silicon;
  - elaborazione per segmenti;
  - cache dei risultati (non si rianalizza una partita già fatta, si ricalcolano solo gli eventi se cambiano le regole).
- Con 16 GB di RAM le fasi pesanti girano una alla volta.

### 6.9 Limiti noti
- La qualità degli eventi legati alla **palla** dipende dalla sua visibilità: da verificare più spesso all'inizio.
- La camera tattica potrebbe **non inquadrare tutti i giocatori**, quindi le heat map sono "dove sono stati quando inquadrati". L'app deve indicarlo.
- Lo zoom molto stretto riduce i punti del campo visibili e quindi la precisione della calibrazione.

---

## 7. Fonti dati (recupero gara e Report)

Ambito: **i 5 principali campionati europei**, che sono quelli meglio coperti dalle fonti aperte o gratuite.

**Scelta per il Report (novembre 2026):** **ESPN** per risultati, moduli, rose con minuti e gol, statistiche di squadra e loghi delle ultime 5 partite (servizio non ufficiale, vedi sopra), più Understat per xG e PPDA. **Prima scelta (ottobre 2026), ora fonte alternativa:** **football-data.co.uk** (risultati e statistiche di base per partita, CSV) e **Understat** (xG, xGA e PPDA per partita; nessuna API ufficiale: si legge lo stesso indirizzo che usa la pagina del campionato, `getLeagueData/<campionato>/<stagione>`, che risponde solo con le intestazioni di una richiesta del sito e in gzip; verificato il 25/10/2026 sulla stagione 2026/27. Può smettere di funzionare se il sito cambia: il report lo segnala e va avanti senza). L'indirizzo di football-data.co.uk con `www` rimanda a quello senza. Da gennaio 2026 **FBref** non ha più le statistiche avanzate (fine dell'accordo con Opta); **football-data.org** gratuito non dà statistiche né formazioni. I dati scaricati restano in `cache/opendata` e si riusano offline.

| Fonte | Cosa offre | Uso previsto | Licenza / note |
|---|---|---|---|
| **API-Football** (non open source) | partite, **stemmi**, **formazioni**, **cambi**, marcatori, cartellini, infortuni, statistiche | recupero automatico nella pagina Gara; probabili formazioni | piano gratuito con poche richieste al giorno, sufficiente per uso personale; da verificare |
| **football-data.org** | competizioni, calendari, risultati, classifiche, stemmi | alternativa per i dati base di gara | piano gratuito per i campionati principali; formazioni da verificare |
| **transfermarkt-datasets** (GitHub/Kaggle) | giocatori, club, partite, **distinte**, eventi, valori di mercato | rose, schede giocatore, storico formazioni | CC0; aggiornato periodicamente, non in tempo reale |
| **Understat** | xG di tiri e partite per i top 5 campionati | analisi del dato (xG, xA) | dati pubblici, nessuna API ufficiale |
| **StatsBomb Open Data** | eventi dettagliati (e 360) per alcune competizioni e stagioni | sviluppo e test delle analisi | gratuito con attribuzione; copertura limitata |
| **ClubElo** | rating Elo delle squadre | forma e forza relativa | API pubblica gratuita |
| **football-data.co.uk** | risultati e statistiche base (CSV) | storico e medie di campionato | gratuito |
| **FBref / Sofascore** | statistiche avanzate | eventuale arricchimento | nessuna API ufficiale; raccolta automatica soggetta ai termini d'uso, quindi solo uso personale e con prudenza |

Architettura: ogni fonte è un **connettore** con la stessa interfaccia (squadra, giocatori, partite, formazioni, statistiche). Una fonte professionale futura (Wyscout, StatsBomb, Opta) si aggiunge come connettore senza toccare il resto. I dati scaricati vengono salvati in locale con data e fonte.

---

## 8. Architettura tecnica

```
┌──────────────────── App (MatchMind.app: finestra nativa su macOS) ──────┐
│  Interfaccia web: React + TypeScript                                   │
│  - player (video HTML5 + canvas per le grafiche)                       │
│  - timeline Analisi / Editor (canvas, prestazioni con migliaia di      │
│    eventi)                                                             │
│  - motore grafico condiviso anteprima/export                           │
└───────────────▲─────────────────────────────────────────────────────────┘
                │ HTTP + WebSocket (localhost)
┌───────────────┴─────────────────────────────────────────────────────────┐
│  Motore Python (FastAPI)                                                │
│  - progetti, eventi, sequenze → SQLite                                  │
│  - job in background: proxy/miniature, pipeline AI, export              │
│  - visione: PyTorch (MPS), modelli YOLO, tracking, OpenCV               │
│  - video: ffmpeg (VideoToolbox sul Mac)                                 │
│  - LLM: Ollama (locale) / Claude API (facoltativo)                      │
│  - connettori dati (Gara, Report), generazione PDF                      │
└─────────────────────────────────────────────────────────────────────────┘
```

Scelte e motivazioni:
- **Interfaccia web + finestra nativa**: si sviluppa e si prova ovunque (anche in cloud). Sul Mac gira come app (`MatchMind.app`, novembre 2026, su richiesta dell'analista): `scripts/make-mac-app.sh` crea un'app con icona che usa la cartella del programma, prepara motore e interfaccia se serve e apre una finestra nativa (pywebview, cioè WKWebView, il motore di Safari: H.264 riprodotto direttamente) con il motore Python nello stesso processo; chiudere la finestra o ⌘Q ferma tutto. Scelta al posto di Tauri: niente Rust né un secondo strumento da installare, e gli aggiornamenti restano un `git pull`. Un'app autonoma da distribuire (Python, ffmpeg e modelli dentro, firmata) resta possibile più avanti, se servirà darla ad altri.
- **Python per il motore**: è il riferimento per visione artificiale e AI (PyTorch, OpenCV, modelli pubblici).
- **ffmpeg** per export, tagli e unioni: affidabile, e veloce sul Mac grazie all'accelerazione hardware.
- **Export delle grafiche**: le grafiche sono descritte come dati (JSON). L'interfaccia le disegna in anteprima; per l'export lo **stesso codice di disegno** genera le sovrimpressioni fotogramma per fotogramma, composte poi con ffmpeg. Questo evita differenze tra anteprima ed export.
- **Riproduzione**: MP4/MOV (H.264/HEVC) si riproducono subito. Per formati non supportati (es. MKV, AVI) si crea un proxy in background, oppure si rimuxa senza ricodifica quando possibile.
- **PDF del Report**: generato dal motore da un modello HTML, così l'impaginazione è curata e coerente.

Struttura del repository (prevista):

```
matchmind/
├── docs/            progettazione, decisioni, guide
├── app/             interfaccia (React + TypeScript)
├── engine/          motore Python
│   ├── api/
│   ├── vision/      calibrazione, rilevamento, tracking, proiezione
│   ├── events/      regole eventi, modelli appresi
│   ├── render/      export video e grafiche
│   ├── data/        connettori fonti (gara, report)
│   ├── report/      generazione report e PDF
│   └── llm/
├── models/          (scaricati, non nel repository) pesi dei modelli
├── scripts/make-mac-app.sh   MatchMind.app (engine/trama_match/desktop.py: motore + finestra)
└── samples/         (non nel repository) video di prova
```

---

## 9. Sviluppo in cloud e passaggio al Mac

- Si sviluppa in questo ambiente cloud. L'interfaccia si prova nel browser, il motore gira qui (su CPU: più lento, sufficiente per spezzoni brevi di prova).
- Il codice viene salvato su **GitHub** a ogni passo.
- App per Mac: `MatchMind.app` creata sul Mac da `scripts/make-mac-app.sh`. Più avanti, se servirà distribuirla: `.app` autonoma e firmata costruita su GitHub Actions (macchine macOS), con modelli ottimizzati per Apple Silicon.
- Anche prima della `.app` il progetto si potrà avviare sul Mac con un comando, per provarlo con la GPU dell'M1.
- **Accesso alla rete dell'ambiente cloud**: oggi sono bloccati YouTube, Google Drive, Kaggle e Hugging Face. Hugging Face serve comunque per scaricare i pesi dei modelli, Kaggle per alcuni dataset di prova. Vanno aggiunti ai domini consentiti nelle impostazioni dell'ambiente.

---

## 10. Fasi di sviluppo

Ogni fase si chiude con una verifica concreta su video reali.

| # | Fase | Risultato verificabile |
|---|---|---|
| 0 | **Fondamenta** | repository, struttura app + motore, schermata Progetti, import video con riproduzione immediata, salvataggio |
| 1 | **Gara + Analisi manuale** | pagina Gara (manuale), scelta squadra di riferimento, pulsantiera doppia con editor, timeline, evento selezionato, elenco eventi, annullamento, export XML/CSV. *Si tagga una partita intera senza intoppi e le clip valgono per entrambe le squadre* |
| 2 | **Editor + Export base** | bin delle clip taggate, sequenze, tagli e unioni, fermo immagine, grafiche base, export di sequenza e singole clip con grafiche |
| 3 | **Visione: campo e giocatori** | calibrazione (auto + manuale) su camera mobile, rilevamento, tracking, squadre, associazione giocatori, mini-campo 2D, **heat map** |
| 4 | **Eventi AI + revisione** | proposte di eventi da regole, coda "da confermare", misura della precisione rispetto ai tag manuali |
| 5 | **Recupero dati gara** | stemmi, competizione, formazioni, cambi ed eventi ufficiali recuperati in automatico, con posizionamento sulla timeline |
| 6 | **Grafiche avanzate** | faretto, linee di reparto, distanze, zone e frecce sul prato, linea del fuorigioco, mini-campo in sovrimpressione |
| 7 | **Report PDF** | connettori dati, schede giocatori, probabili formazioni, analisi del dato, dati dal video, sintesi LLM, PDF con link alle clip |
| 8 | **App Mac** | `.app` installabile, modelli ottimizzati per M1, prestazioni misurate su una partita intera |
| 9 | **AI che impara** | modello di eventi addestrato sui tag confermati dall'analista |

Le fasi 1-2 danno subito uno strumento utilizzabile. La fase 3 è la più incerta, quindi conviene avviare presto un **prototipo di visione** (calibrazione + rilevamento su un video reale) in parallelo alla fase 1, per scoprire presto i limiti.

---

### Stato delle fasi (aggiornato)

- **Fase 0, 1 e 2 completate.**
- **Lente d'ingrandimento** (fase 2, realizzata): si sposta dal punto ingrandito, da 1,5× a 4×, segue il giocatore e resta in primo piano.
- **Editor allineato a Barbis Clone** (novembre 2026, richiesta dell'analista): movimento delle grafiche nel tempo e aggancio ai giocatori (a mano o automatico), zona collegata, anello, luce che ruota, faro 3D, flash, etichette, rotazione, cartelli titolo, export leggero. Resta fuori di proposito il pannellino sulla timeline (colore ed elimina stanno già nell'inspector). La rotazione si regola solo dall'inspector: la maniglia sul video è stata tolta su richiesta dell'analista.
- **Clip esterne** (decisione cambiata, richiesta dell'analista): oltre alle clip taggate di §3.3 il montaggio accetta file video esterni, con tutte le operazioni. Non entrano nelle parti di gara né nei dati.
- **Grafiche sotto i giocatori**: i disegni a terra stanno tra prato e giocatori, usando i box della pre-analisi.
- **Grafiche sul campo in 3D** (richiesta dell'analista: "scollegate dal video"): zone, frecce, linee, anelli e faretti sono sdraiati sul prato in prospettiva e restano fermi sul terreno quando la telecamera si muove. Copre "zone sul prato" e "frecce sul terreno" di §3.3.
- Le grafiche appartengono a una singola clip: si spostano con lei quando si riordina il montaggio.
- **Fase 3, prima parte completata** (provata sulla clip TV Napoli–Frosinone, 55 s):
  - modelli: rilevamento `mobadam/football-player-detection` (Apache-2.0: giocatori, portieri, arbitri, pallone) e punti del campo `Adit-jain/Soccana_Keypoint` (29 punti); installati con `scripts/install-ai.sh`, convertiti in ONNX, Core ML sul Mac;
  - pipeline a 5 campioni al secondo su fotogrammi 1280×720: cambi di inquadratura, tipo di inquadratura (campo largo / medio / primo piano / altro), omografia con RANSAC e controlli di plausibilità, compensazione del movimento di camera, propagazione della calibrazione in avanti (fino a 8 s) e all'indietro, tracking, squadre dai colori delle maglie (l'erba si toglie con il suo colore in quel fotogramma, non con una gamma fissa di verdi: con la gamma fissa le maglie gialle e verde scuro in notturna restavano senza colore, Frosinone-Sassuolo: 9% dei giocatori con una squadra, ora 95%, con tolleranza sull'erba stretta (1,5 volte la sua dispersione, 8-12) per non mangiare le maglie verde scuro; provato anche SigLIP, ma con giocatori alti 30-60 px raggruppa per posa e non per maglia);
  - risultato sulla clip: campo riconosciuto nel 96% dei campioni di gioco, 96% dei giocatori posizionati in metri, pallone nell'87%;
  - interfaccia: scheda AI in Analisi con avanzamento, affidabilità, maglie → squadre (scambiabili), direzione d'attacco (stimata campione per campione confrontando le due squadre: chi ha i giocatori di movimento più vicini a una porta la difende; confermabile con un clic), rilevamenti sopra il video, mini-campo sincronizzato, heat map per squadra con PNG.
  - Limiti noti: il portiere viene spesso visto come giocatore e l'arbitro talvolta finisce in una squadra; i replay non sono ancora riconosciuti; la velocità sul M1 Pro va misurata (in cloud, 4 core CPU: circa 4 minuti per 55 s di video).
- **Palloni di riserva** (segnalato dall'analista): i palloni fermi a bordo campo per le rimesse vengono rilevati come quello in gioco. Il rilevatore ora tiene fino a 5 candidati e la pipeline sceglie quello in gioco: scarta i palloni oltre 1 m dalle linee e quelli fermi da più di 1,5 s entro 2 m dalle linee (non vicino alle bandierine, per non perdere i calci d'angolo), e preferisce la continuità con la posizione precedente. Sulla clip Napoli–Frosinone un pallone fermo 4,5 m oltre la linea laterale veniva preso per buono in circa 48 campioni. Limite: un pallone alto in aria si proietta fuori dal campo e in quei momenti viene perso.
- **Vista dall'alto** (decisa con l'analista): in Analisi, oltre al video, le viste "Dall'alto" (al posto del video) e "Affiancati" (video e campo uno accanto all'altro) mostrano il campo 2D animato e sincronizzato col video (anche durante la riproduzione delle clip taggate): pallini interpolati tra i campioni e leggermente levigati, scia degli ultimi 2 s interrotta dove il salto è impossibile (oltre 11 m/s per un giocatore: errore di tracciamento), pallone, giocatori fuori inquadratura sfumati per 4 s. Facoltativo: squadra analizzata sempre verso destra. **Niente export video** della vista 2D e **niente grafiche** sopra: solo **fermo immagine PNG** (2000 px, con squadre e minuto) da inserire nelle relazioni.
- **Calibrazione sulle linee** (dopo la prova sulla clip in camera tattica Dortmund–Bayern, 720p): con la camera sul cerchio centrale i punti chiave stanno quasi tutti su due rette e l'omografia sbagliava di molti metri verso aree e linee laterali. Ora, dopo i punti chiave, la calibrazione viene adattata a tutte le linee bianche visibili (rilevate sull'erba, escludendo cartelloni e tribune), da grossolano a fine; tra un fotogramma e l'altro si riparte dalla calibrazione precedente e la rete dei punti chiave gira una volta al secondo. Risultato: linee allineate nel 98,7% dei fotogrammi della clip tattica (84% sulla clip TV), 0,2% di giocatori fuori dal campo, analisi più veloce (2 min di video in circa 4,5 min sul server cloud). Limiti: durante le panoramiche veloci la scala lontano dal centro può sbagliare di 1-2 m; su alcune inquadrature TV a centrocampo la calibrazione resta sbagliata.
- **Arbitri, portieri, video 720p** (richieste dell'analista):
  - i video possono essere a 720p: per il pallone, se non si vede nel fotogramma intero, si cerca di nuovo su due riquadri sovrapposti a risoluzione quasi doppia (clip tattica: pallone dal 58% al 66% dei momenti; costo: analisi circa +60% di tempo sul server cloud, da misurare sul Mac);
  - arbitri tolti da vista dall'alto, mini-campo e fermi immagine (restano nei rilevamenti sul video, per controllo). Arbitro o giocatore si decide **a tratti** lungo ogni traccia (finestra di ~3 s) unendo classe del rilevatore e maglia; dove il tracking scambia arbitro e giocatore la traccia viene divisa. Assistenti e staff: maglia diversa dalle squadre e fuori dalla linea laterale. Portieri: maglia diversa e quasi sempre in un'area, assegnati alla squadra che difende quella porta (stima dalle posizioni medie, oppure dalla direzione d'attacco confermata dall'analista);
  - nella vista dall'alto due pallini della stessa squadra a meno di 1 m sono lo stesso giocatore (uno resta), e un pallino sfumato vicino (4 m) a un compagno visibile viene tolto; nel fermo immagine solo le due squadre.
- **Heat map per fase**: filtro per FP / FNP / TP / TN / PI letti dalla parte della squadra analizzata, e per singolo momento (es. "Pressing alto"), con il tempo considerato.
- **Replay** (ripresa TV): le grafiche fisse si trovano dai bordi che restano fermi mentre la camera si muove; un tratto di 2-60 s in cui manca un tabellone di solito presente è un replay e non viene analizzato (niente posizioni, heat map, proposte). Loghi sempre presenti e filigrane semitrasparenti non contano. Clip Napoli-Frosinone: replay 40,4-48,8 s riconosciuto; nessun falso replay sulla clip tattica. Le grafiche si imparano dai primi 3 minuti. Un tratto senza tabellone all'inizio o alla fine del video non è un replay (il tabellone compare qualche secondo dopo l'inizio della trasmissione), e un replay deve iniziare e finire con uno stacco di regia (entro 1,5 s): la camera tattica che allarga e perde di vista un bordo dello stadio scambiato per grafica non ha stacchi (Frosinone-Sassuolo: prima 19 s di gioco vero su 120 marcati come replay, ora nessuno).
- **Fase 4, prima parte: proposte di tag** (regole della §6.6, nella scheda **Proposte** di Analisi):
  - possesso di squadra: giocatore più vicino alla palla entro 1,5 m; il possesso cambia solo con almeno 2 tocchi dell'altra squadra in 1,2 s; si interrompe a ogni taglio o tratto non di gioco (replay, primi piani) oltre 2 s, un cambio di possesso visto solo dopo che la palla è sparita per oltre 3 s non è un recupero (può essere uscita); la palla che viaggia oltre 12 m/s (passaggio, tiro) non fa tocco; un possesso sotto i 3 s in mezzo a due dell'altra squadra si ignora, così un'azione non viene proposta due volte con un finto recupero in mezzo;
  - calibrazione (verificata su Frosinone-Sassuolo, camera tattica in notturna con zoom variabile): l'affinamento sulle linee non può restringere o allargare più di 2 volte l'area di erba inquadrata, e i punti chiave pesano come gruppo; senza questi vincoli il fit "perfetto" schiacciava il campo su una sola linea (posizioni credibili solo nel 24% dei campioni);
  - provato PnLCalib (SoccerNet, pesi CC BY 4.0) fotogramma per fotogramma sulla stessa clip: giusto in 4 casi su 6, uno sbagliato e uno senza soluzione, circa 6 s a fotogramma su CPU; la nostra calibrazione con continuità tra fotogrammi li aveva tutti giusti, quindi non è integrato;
  - provato T-DEED (vincitore SoccerNet 2024, 12 azioni col pallone, pesi ufficiali) sulla stessa clip: 28 eventi in 2 minuti, ma le due "rimesse laterali" più sicure erano gioco a centrocampo e servono ~21 minuti di calcolo per 2 minuti di video su CPU; addestrato su riprese TV, sulla camera tattica non è affidabile, quindi non è integrato;
  - solo dati credibili: i campioni con calibrazione impossibile non contano, il possesso si interrompe se la palla manca per oltre 8 s, e le proposte con affidabilità sotto il 50% non si mostrano;
  - eventi dalla traiettoria del pallone: **tiro** (palla oltre 15 m/s verso lo specchio, da meno di 35 m, che poi resta dov'è arrivata o sparisce vicino alla porta), **cross** (dalla fascia negli ultimi 30 m dentro l'area entro 1,6 s), **ingresso in area** (la palla della squadra in possesso entra nell'area avversaria e ci resta); sempre partendo dai piedi di un giocatore (entro 3 m) con un movimento credibile, mai da un rilevamento sul bordo dell'immagine. Verificato: sulla clip Frosinone-Sassuolo trova il gol del 3-2 (36:37) e i due ingressi in area che lo precedono; sulla clip Dortmund-Bayern nessun falso;
  - **Qualità AI** (scheda Proposte): ogni proposta ricorda com'era in origine; per tipo si contano giuste (inizio e fine entro 2 s), con tempi corretti, cambiate, scartate, da rivedere e "non proposte" (taggate a mano dove l'AI non aveva proposto nulla), con la precisione;
  - **gioco fermo** (segnalazione dell'analista: palla ferma letta come ripiegamento, sviluppo alto, blocco medio): pausa quando i giocatori di movimento camminano (velocità mediana sotto 1,5 m/s) e la palla resta entro 2 m o non si vede, per almeno 4 s. Durante una pausa non si propone nulla, il possesso si interrompe e la ripresa non è un recupero (niente transizione: è una palla inattiva). Su Frosinone–Sassuolo prende 54 delle 58 interruzioni della cronaca ESPN (falli, fuorigioco, cambi, gol, ritardi, corner) e solo 2 dei 35 tiri cadono in una pausa; trova il cuore delle interruzioni, circa un quinto della partita (la palla non viene mai vista oltre le linee, quindi i primi secondi dopo un'uscita restano scoperti). Le clip tattiche passano da 90 a 59 minuti, vicino ai circa 55 di palla in gioco reale;
  - transizione: clip da 3 s prima del recupero (si vede come è stata vinta la palla, senza mai entrare in un tag dell'analista) a 10 s dopo (meno se l'avversario riprende palla o c'è un taglio), anche se nel frattempo la regia perde il pallone; se il possesso finisce entro 8 s dopo la clip, la clip lo include (al massimo 18 s); contropiede (clip fino a 4 s dopo l'arrivo nell'ultimo terzo, al massimo 15 s) se, da un recupero fuori dall'ultimo terzo, la palla avanza di almeno 20 m e arriva nell'ultimo terzo entro 9 s (letta sul percorso plausibile della palla; se la palla non si vede, i 3 giocatori più avanzati salgono di almeno 25 m) — tarato su una partita intera di Serie A contro i "fast break" della cronaca ESPN: circa 30 contropiedi a partita invece di 120; consolidamento solo se la squadra tiene palla per almeno 6 s, altrimenti nessuna proposta; un secondo recupero della stessa squadra entro 15 s è la stessa azione e non genera un'altra transizione; per chi l'ha persa riaggressione se in media almeno 2 giocatori sono entro 6 m dalla palla nei primi 2 s, altrimenti ripiegamento;
  - fase per zona della palla (rispetto alla direzione d'attacco, con tratti di almeno 4 s): costruzione bassa / sviluppo medio / sviluppo alto (un cambio di zona conta solo se la palla ci resta almeno 10 s; nessuna clip tattica sotto gli 8 s: su richiesta dell'analista, che con clip più corte non riusciva a leggere l'azione) e, per chi difende, pressing alto (almeno 3 giocatori nei primi 40 m avversari) o blocco medio / blocco basso;
  - ogni proposta ha **affidabilità** (palla vista, qualità della calibrazione, chiarezza del possesso) e **motivazione** in parole; schema v5 (`ai_score`, `ai_reason`);
  - le proposte non contano come tag finché non le accetti (né nell'esclusività dei momenti, né in elenco, export, editor); stanno in una riga tratteggiata della timeline;
  - coda: ← → scorri, **A** accetta, **E** accetta e modifica, **X** scarta, Invio riproduci; "Accetta tutte ≥ 70%"; un momento accettato prevale sui momenti con cui si sovrappone; ogni azione è un passo di annulla;
  - non si propone dove hai già taggato o dove hai scartato una proposta; "Rifai le proposte" sostituisce solo quelle in attesa;
  - **taratura su Frosinone–Sassuolo (novembre 2026, partita intera, telecamera tattica)** contro la cronaca ESPN: la direzione d'attacco stimata dalle posizioni medie rispetto alla metà campo dava "destra" a entrambe le squadre (sulla partita intera tutte e due stanno in media vicino al centro), quindi tutto il Frosinone era letto al contrario; ora si confrontano le due squadre (91% dei campioni concordi). Il percorso della palla scarta i salti impossibili (> 35 m/s: palloni di riserva, rilevamenti sbagliati) prima di cercare tiri, cross e ingressi in area; il tiro non richiede più il possesso già assegnato. Tiri: 15 giusti su 24 proposti, 15 dei 35 reali trovati (prima 6 su 12, 5 trovati); ingressi in area 42 invece di 134. I cross restano deboli (5 trovati su 24 reali): con 5 campioni al secondo la palla in aria si perde spesso.
- **Formazioni automatiche nella pagina Gara** (richiesta dell'analista): "Cerca formazioni" nel pannello Rose trova la partita tra le due squadre nei dati di Understat (campionato dedotto dalla competizione, data della gara, nomi confrontati in entrambi gli ordini) e importa le due rose: 11 titolari in ordine di schieramento con ruolo P/D/C/A, poi i subentrati con il ruolo del giocatore sostituito. Limiti della fonte: niente numeri di maglia né panchinari non entrati, solo partite di campionato già giocate. Fonte più completa da valutare: i dati pubblici di ESPN (numeri e panchina intera).
- **Prossimi passi**: altri eventi dalle regole (tiro, ingresso in area, cross, palla inattiva, palla fuori), misura della precisione rispetto ai tag manuali, misura dei tempi sul Mac.

## 11. Rischi principali

| Rischio | Impatto | Mitigazione |
|---|---|---|
| Palla poco visibile in camera tattica | eventi legati alla palla imprecisi | modello dedicato, alta risoluzione a tasselli, interpolazione, revisione dell'analista |
| Camera mobile con zoom stretto | calibrazione instabile | stabilizzazione temporale, fotogrammi chiave manuali, indicatore di qualità |
| Identità dei giocatori | heat map individuali errate | assistente di associazione, aiuto da formazione e cambi, segnalazione delle incertezze |
| Prestazioni su M1 Pro con 16 GB | analisi più lunga di 15', memoria insufficiente | analisi adattiva, modelli ottimizzati, fasi pesanti una alla volta; misurare presto |
| LLM locale limitato con 16 GB | testi del Report meno curati | LLM cloud facoltativo per il Report; testo sempre modificabile |
| Fonti dati gratuite con limiti | dati mancanti o richieste esaurite | connettori intercambiabili, cache locale, inserimento manuale |
| Termini d'uso delle fonti web | blocchi o problemi legali | preferire dataset con licenza aperta e API ufficiali |

---

## 12. Fuori ambito (per ora)

- Tagging dal vivo durante la partita (si può aggiungere: la pulsantiera è già pensata per farlo).
- Più utenti e condivisione in rete.
- Telecamere multiple sincronizzate (da valutare in futuro).
- Riconoscimento di giocatori da volto o numero come metodo principale.
- Report su campionati diversi dai top 5 europei.

---

## 13. Decisioni

### Chiuse

| # | Decisione | Esito |
|---|---|---|
| 1 | Nome dell'app | **MatchMind** (app e repository) |
| 2 | Analisi | una squadra di riferimento per volta, con **tagging a doppia prospettiva** |
| 3 | Pagine | Gara · Analisi · Editor · Export · Report |
| 4 | RAM del Mac | **16 GB** |
| 5 | Campionati del Report | i **5 principali europei** |
| 6 | Formato del Report | **PDF** sul modello dell'analista (copertina + 5 sezioni, senza limite di pagine), con link/QR alle clip esportate |
| 7 | Dimensioni del campo | **105×68 m** fisse |
| 8 | Stile grafico | da definire **in un secondo momento** |
| 9 | Video di prova | si parte **senza**: le fasi 0-2 si sviluppano con video generati; per la fase 3 servono video reali |
| 10 | Pulsantiera predefinita | **approvata la v1** ([PULSANTIERA.md](PULSANTIERA.md)), da rivedere con l'uso |
| 11 | LLM cloud | **sì, per il Report** (Claude, con chiave API); in locale resta Ollama per le funzioni offline |
| 12 | Repository | **github.com/PietrarelliStefano/trama-match** (privato; si chiamava MatchMind fino al 22/11/2026, GitHub reindirizza il vecchio indirizzo) |

### Aperte

1. **Video reali** prima della fase 3: li carichi tu, oppure si sbloccano YouTube/Google Drive/Kaggle/Hugging Face nella rete dell'ambiente (sezione 9).

---

## 14. Trama Match 3 (piano in `docs/PIANO_MATCH_3.md`)

Le specifiche estese dei blocchi del piano, una per blocco, scritte prima del codice e approvate dall'analista.

### 14.A0 Schermata del Report vuota (corsia 1, 17/12/2026)

**Obiettivo.** Lo script delle schermate (`scripts/schermate.mjs`) deve fotografare il Report vero, con il modulo e l'anteprima. Deve anche accorgersi da solo quando una pagina non si vede, così le PR della fase A non portano più schermate nere senza che nessuno se ne accorga.

**Causa trovata (17/12, su `main` `5b00c74`).** La colpa non è dell'attesa né del worker: è la **pagina**, che si rompe.
- Lo script crea il report con `POST /api/reports {"name": …}`, senza squadra. Il motore lo salva così: `reports.normalize` dà un valore a `matches`, `cover`, `sections`… ma non a `name` e `team`. Così `GET /api/reports` restituisce `"team": null`.
- In Report, `ReportList` chiama `listing.visibleReports` → `names.sameTeam(null, …)` → `normalise(null)` → `TypeError: Cannot read properties of null (reading 'normalize')`. L'errore non è intercettato e React smonta tutta l'applicazione: resta lo sfondo, barra in alto compresa. Lo stesso succederebbe con `displayName` (`r.name.trim()`) se mancasse il nome.
- L'interfaccia crea i report sempre con squadra e nome, quindi in uso normale non capita. Capita però con un `report.json` scritto prima che esistesse `team`, scritto a mano o rovinato: un solo file così rende inutilizzabile la pagina Report di **tutte** le gare.
- Anche con la squadra a posto, lo script fotograferebbe l'**elenco** dei report, non il modulo: l'apertura del report e i dati per l'anteprima mancano.

**Requisiti.**
1. *Motore*: `reports.normalize` garantisce `name` e `team` come stringhe (`""` se mancano o non sono testo) e `ReportStore.list` li restituisce sempre come stringhe, anche dai file vecchi che non passano da `normalize`.
2. *Interfaccia*: `report/model.normalizeDoc` fa lo stesso (resta allineato con `reports.normalize`, regola di `CLAUDE.md`). `names.normalise` / `sameTeam` e `listing.displayName` / `visibleReports` accettano un nome vuoto o mancante senza rompersi: un report senza squadra si vede con «Tutti i report» e ha il nome automatico «Team Report».
3. *Pagina*: un errore imprevisto dentro una pagina non porta più via tutta l'applicazione. Un confine d'errore (`components/PageErrorBoundary.tsx`) attorno alla pagina del lavoro (`Workspace`) mostra «Questa pagina ha avuto un problema» con «Riprova» (rimonta la pagina) e il testo dell'errore piccolo, per segnalarlo; la barra in alto resta, quindi si può cambiare pagina o gara. L'errore finisce anche nel log del browser. Si azzera cambiando pagina o gara.
4. *Script delle schermate*:
   - il report di prova si crea con squadra (`team: "Frosinone"`); lo script lo apre e lo collega alla gara di prova con «Usa le gare in Trama Match», poi aspetta la prima pagina dell'anteprima (`PagedPreview`, al massimo 20 s), senza rete: niente ESPN né FotMob;
   - nuove schermate `07-report-<larghezza>.png` (modulo + anteprima) e `07b-report-elenco-<larghezza>.png` (l'elenco di prima, da non perdere);
   - **tutte** le pagine anche a **1440×900** (oggi solo Gare), come chiede il piano; 1280 e 390 restano;
   - **controlli**: lo script finisce con un errore (codice di uscita 1 e l'elenco delle schermate sbagliate) se (a) una pagina lancia un errore non intercettato (`pageerror`) o mostra il riquadro del punto 3, oppure (b) una schermata è quasi tutta di un colore: oltre il **99,5%** dei pixel nello stesso colore, con i canali ridotti a 16 livelli. Il conteggio si fa nel Chromium dello script, da un `<canvas>`, senza librerie nuove. Le schermate si scrivono comunque, per poterle guardare.

**Modello dati.** Nessuna migrazione. Nel JSON dei report `name` e `team` diventano sempre stringhe; i file vecchi si leggono come prima.

**API.** Nessuna rotta nuova. `GET /api/reports` dà `name` e `team` sempre come stringhe (oggi possono essere `null`); `POST /api/reports` e `PUT /api/reports/{id}` salvano con `normalize`, come oggi.

**Casi limite.**
- `report.json` senza `team`, con `team: null` o con un numero al posto del testo → elenco e apertura funzionano, squadra vuota.
- Report senza nome → nome automatico, come per un nome vuoto.
- Errore in una sola pagina → le altre pagine e la testata restano usabili; tornando sulla pagina si riprova.
- Errore fuori dalla pagina (testata, finestre globali) → resta fuori da questo blocco: il confine copre il contenuto della pagina, che è dove stanno i calcoli sui dati.
- Anteprima lenta (prima esecuzione di pypdfium2) → lo script aspetta fino a 20 s, poi scatta lo stesso e il controllo del colore decide.
- Schermate di pagine legittimamente spoglie: su `main` la più uniforme era Export al 95% (misurato il 17/12); i due report neri sono al 100,0%. La soglia era stata scritta al 98%, ma l'elenco dei report con un solo report a 1440 px, schermata nuova di questo blocco, arriva al 98,3% ed è giusto così: portata al **99,5%** in fase di implementazione. Il controllo del colore prende le pagine vuote; le pagine rotte le prendono già `pageerror` e il riquadro del confine. Se una pagina futura supera la soglia senza essere rotta, la soglia si rivede qui, non si spegne il controllo.
- Rete assente (cloud, CI): nessun passo dello script ne ha bisogno. Oggi la pagina Gara prova FotMob e riceve un 403 in cloud senza conseguenze; resta così.

**Criteri di accettazione.**
- `07-report-1280.png` e `07-report-1440.png` mostrano modulo e anteprima con la copertina.
- Lo script, lanciato su `main` prima della correzione, termina con errore e nomina `07-report-*`; dopo la correzione termina senza errori.
- Test nuovi: motore (`normalize` e `list` con `team`/`name` mancanti o `null`), interfaccia (`normaliseName`/`sameTeam`/`visibleReports`/`displayName` con valori mancanti, `normalizeDoc` senza squadra, confine d'errore che mostra il riquadro e si riprende con «Riprova»).
- `npm run lint`, `npm test`, `npm run build`, `pytest -q engine`, `ruff check .` verdi; `npm audit` pulito.

**Prima → dopo.** Nessuna funzione si sposta. Cambiano solo le schermate prodotte:

| Prima | Dopo |
|---|---|
| `07-report-1280/390.png` (nere) | `07-report-1280/1440/390.png` (modulo + anteprima) |
| — (l'elenco dei report non era fotografato) | `07b-report-elenco-1280/1440/390.png` |
| Solo `01-gare-1440.png` a 1440 px | Tutte le pagine anche a 1440 px (`<nome>-1440.png`); il vecchio `01-gare-1440.png` resta con lo stesso nome |
| Lo script finisce sempre bene | Fallisce con errori di pagina o schermate di un colore solo |

Fatto il 17/12/2026 (PR #65). In fase di implementazione la soglia è passata dal 98% al 99,5%: vedi i casi limite qui sopra.

### 14.A1 Quattro passi: Prepara · Analisi · Montaggio · Report (corsia 1, 17/12/2026)

**Obiettivo.** La barra in alto segue il lavoro dell'analista (preparo la gara, la analizzo, monto le clip, scrivo il report), non l'elenco dei moduli. Export smette di essere una pagina: è un passo del Montaggio, e ciò che esporta si segue nel centro lavori come la pre-analisi e le importazioni.

**Requisiti.**

1. *Barra delle pagine*: quattro schede **Prepara · Analisi · Montaggio · Report**, con ⌘1…⌘4. Cambiano solo le etichette e le icone: gli id interni e gli indirizzi restano `gara`, `analisi`, `editor`, `report` (`#/p/<id>/gara`…), così non cambiano i salvataggi locali (`garaTabs`, `analisiView`, montaggio aperto) né i test del motore. ⌘5 non fa più nulla. Il pallino «export in corso» passa dalla scheda Export a quella Montaggio.
2. *Finestra di export* (`editor/ExportDialog.tsx`, finestra da 880 px come le altre `Dialog`): contiene tutto ciò che oggi sta in «Cosa esportare» e «Formato e destinazione» della pagina Export, con gli stessi valori predefiniti e gli stessi testi: montaggio completo, una clip per elemento, clip dai tag (codice, «Solo segnalati»); nome del file, qualità, risoluzione (con il formato 9:16 / 1:1 del montaggio), formato H.264/HEVC, audio, cartella con «Scegli…»; «Esporta» (ambra) e «Metti in coda». Si apre da:
   - «Esporta…» nella barra del Montaggio (oggi porta alla pagina Export);
   - il comando `editor:export` (menu Montaggio › «Esporta il montaggio…», ⇧⌘E, paletta);
   - l'indirizzo `#/p/<id>/export` (vecchi segnalibri, «prossimo passo» «Esporta il montaggio» delle schede in Gare): apre il Montaggio con la finestra aperta e riscrive l'indirizzo in `#/p/<id>/editor`;
   - Analisi › Rivedere (punto 5), già impostata su «Clip dai tag».

   Il montaggio scelto è quello aperto nel Montaggio (oggi: l'ultimo aperto), e il salvataggio in corso si aspetta prima di leggerlo (`whenSaved`, come oggi). Con «Esporta» o «Metti in coda» la finestra si chiude subito e il lavoro si segue nel centro lavori; un errore che arriva prima dell'avvio (cartella non scrivibile) lascia la finestra aperta con l'avviso.
3. *Preparazione delle grafiche fuori dalla pagina* (`editor/exportRunner.ts`): oggi le grafiche si disegnano nella pagina Export prima di mandare il lavoro al motore, e si perdono se si cambia pagina. Il disegno passa in un modulo che non dipende da nessuna finestra o pagina: continua se si chiude la finestra, si cambia pagina o si cambia gara (non se si chiude l'app). Mentre disegna compare nel centro lavori come «Export · <nome> · Preparo le grafiche 40%», con «Annulla» (stesso esito di oggi: nessun file scritto). È la stessa logica di `ExportPage.start`, spostata senza cambiarla.
4. *Centro lavori* (`JobsIndicator`, `lib/jobs.ts`):
   - gli export della gara aperta: in preparazione (punto 3), in coda della notte (F7: «In coda per la notte», «Annulla» lo toglie dalla coda come oggi), in attesa, in corso con avanzamento e passo («Clip 3 di 8»), finiti, non riusciti con il motivo, annullati;
   - su un export finito: «Mostra nel Finder» e i file scaricabili (fino a 4, poi «e altri N file», come oggi nella pagina Export); «Togli» lo leva dall'elenco (i file restano);
   - **export delle altre gare**: in un gruppo «Altre gare», con il nome della gara, quelli in preparazione, in coda, in attesa o in corso, e quelli finiti da meno di un'ora; «Apri la gara» al posto di «Apri Montaggio»;
   - «Tutti gli export…» in fondo apre la finestra **Export fatti** della gara: l'elenco completo che oggi sta nella terza colonna della pagina Export (il centro lavori ne tiene solo gli ultimi 3, come per gli altri lavori). Stesse righe e stessi pulsanti.
   - Il pulsante «Apri …» di un export porta al Montaggio (non più alla pagina Export).
5. *Clip dai tag da Analisi › Rivedere*: pulsante «Clip dai tag…» nella barra dei filtri di Rivedere. Apre la finestra di export su «Clip dai tag» con l'elenco già scelto: i **tag confermati** visibili col filtro attivo (momento, evento, codice, segnalati, ricerca; le proposte non contano mai, `isConfirmed`), con il numero («14 tag dal filtro di Rivedere»). Se è selezionato un tag confermato, la finestra offre anche «Solo il tag selezionato». Dalla finestra si può tornare a scegliere per codice come da Montaggio. Senza nessun tag confermato nel filtro il pulsante è disattivato con il motivo nel suggerimento.
6. *Comandi, menu e paletta* (`lib/commands.ts`, `menus.py`, un test li confronta):
   - `go:export` esce da `COMMANDS` dei due lati; `go:gara` diventa «Vai a Prepara» (⌘1), `go:editor` «Vai al Montaggio» (⌘3), `go:report` passa a ⌘4;
   - menu Vai: Prepara ⌘1, Analisi ⌘2, Montaggio ⌘3, Report ⌘4; menu File: «Vai all'export del montaggio» diventa «Esporta il montaggio…» (`editor:export`, lo stesso del menu Montaggio);
   - `editor:export` con il montaggio vuoto apre la finestra su «Clip dai tag» invece dell'avviso «Il montaggio è vuoto»;
   - finestra delle scorciatoie («?»): «⌘1 … ⌘4 · Prepara, Analisi, Montaggio, Report».
7. *Parole*: «Prepara» e «Montaggio» come nomi delle pagine in tutti i testi dell'interfaccia e del motore che oggi dicono «pagina Gara», «in Gara», «Gara › …», «nell'Editor», «pagina Editor», «pagina Export» (35 testi in 18 file dell'interfaccia, 2 nel motore). `GLOSSARIO.md`: nuova voce «pagine» (Prepara, Analisi, Montaggio, Report; «gara» resta l'oggetto) e «export» senza «pagina Export». `PROVA_MAC.md`: passi per il menu Vai e File.

**Modello dati.** Nessuna migrazione. Nel motore nulla cambia per gli export di una gara.

**API.** Una rotta nuova: `GET /api/exports?recent_s=3600` → export di **tutte** le gare in preparazione nel motore, in coda, in attesa o in corso, più quelli finiti negli ultimi `recent_s` secondi; ogni voce è quella di `GET /api/projects/{id}/exports` con in più `project_id` e `project_name`. Legge le gare come `list_projects` e si chiede solo mentre il centro lavori ha qualcosa in corso o è aperto (stessi tempi di `lib/jobs.ts`: 1,5 s con lavori in corso, 6 s senza). Gli export in preparazione nell'interfaccia (punto 3) non sono ancora nel motore: li aggiunge `exportRunner` dal lato interfaccia, con il nome della gara.

**Casi limite.**
- Export in corso mentre si cambia gara: resta nel centro lavori della nuova gara sotto «Altre gare», con il nome della gara; «Annulla» funziona da lì.
- Grafiche in preparazione mentre si cambia gara o pagina: il disegno continua (punto 3). Chiudere l'app lo interrompe come oggi: nessun file scritto.
- Montaggio vuoto o nessun montaggio: «Esporta…» resta attivo e la finestra offre solo «Clip dai tag» (le altre due voci disattivate con il motivo). Né montaggio né tag confermati: «Esporta…» disattivato.
- Export accodati dalla coda della notte (F7): nel centro lavori come «In coda per la notte», con «Annulla»; quando la coda li avvia diventano la stessa voce, in corso. «Gare › Coda» resta dov'è.
- `#/p/<id>/export` con la gara senza video: il Montaggio si apre come oggi senza video, la finestra offre ciò che c'è.
- Due export avviati di fila: il secondo aspetta il primo nel motore (un lavoro alla volta, come oggi) e il centro lavori lo dice («In attesa»).
- Fine di un export mentre si è altrove: l'avviso di oggi resta, con l'azione «Mostra nel Finder» se è finito e «Apri i lavori» se non è riuscito (oggi «Vai a Export»).

**Criteri di accettazione.**
- Tabella «prima → dopo» qui sotto completa: ogni funzione della pagina Export ha il suo posto nuovo.
- Test: router (`#/p/<id>/export` → Montaggio con la finestra), `COMMANDS` uguali nei due lati senza `go:export`, scorciatoie ⌘1…⌘4, `collectJobs` con export in preparazione, in coda della notte e di altre gare, elenco dei tag di Rivedere per «Clip dai tag» (solo confermati, filtro, selezione), `exportRunner` (annulla durante la preparazione, la finestra chiusa non lo ferma), rotta `GET /api/exports` (più gare, finiti recenti, una gara rovinata non blocca le altre).
- Schermate (`scripts/schermate.mjs`, 1280 e 1440): Montaggio con la finestra di export aperta, centro lavori con un export in corso, Rivedere con «Clip dai tag…»; la vecchia `06-export` diventa `06-export-finestra`.
- Lint, test, build, `pytest`, `ruff`, `npm audit` verdi; nessun test di `analysis/`, `ai/`, `editor/` e `report/` cambiato, salvo quelli della navigazione.

**Prima → dopo.**

| Funzione | Prima | Dopo |
|---|---|---|
| Pagina Gara | scheda «Gara», ⌘1 | scheda **Prepara**, ⌘1 (stessa pagina) |
| Pagina Editor | scheda «Editor», ⌘3 | scheda **Montaggio**, ⌘3 (stessa pagina) |
| Pagina Report | ⌘5 | ⌘4 |
| Pagina Export | scheda «Export», ⌘4, `#/p/<id>/export` | finestra di export: «Esporta…» del Montaggio, ⇧⌘E, paletta, `#/p/<id>/export` |
| Montaggio completo / una clip per elemento | Export › Cosa esportare | finestra di export |
| Clip dai tag (codice, solo segnalati) | Export › Cosa esportare | finestra di export, e da Analisi › Rivedere «Clip dai tag…» sul filtro o sul tag selezionato |
| Nome, qualità, risoluzione, formato, audio, cartella | Export › Formato e destinazione | finestra di export |
| Esporta / Metti in coda | Export | finestra di export |
| Avanzamento delle grafiche in preparazione | prima riga di «Export fatti» (si perde lasciando la pagina) | centro lavori, continua lasciando la pagina |
| Avanzamento, passo, Annulla di un export | «Export fatti» e centro lavori | centro lavori |
| File scaricabili, «Mostra nel Finder», «Togli» | «Export fatti» | centro lavori (ultimi 3) e finestra «Export fatti» (tutti) |
| Elenco completo degli export della gara | «Export fatti» | «Tutti gli export…» nel centro lavori → finestra «Export fatti» |
| Export di un'altra gara in corso | non visibile fuori da quella gara | centro lavori › «Altre gare» |
| Export accodati per la notte | solo Gare › Coda | Gare › Coda e centro lavori |
| Pallino «export in corso» | scheda Export | scheda Montaggio e anello del centro lavori |
| Avviso a export finito | azione «Vai a Export» | «Mostra nel Finder» (finito) / «Apri i lavori» (non riuscito) |
| Nota «I dati dei tag si esportano da Analisi» | Export › Export fatti | finestra di export, sotto «Clip dai tag» |
| Menu Vai | Gara ⌘1, Analisi ⌘2, Editor ⌘3, Export ⌘4, Report ⌘5 | Prepara ⌘1, Analisi ⌘2, Montaggio ⌘3, Report ⌘4 |
| Menu File › «Vai all'export del montaggio» | `go:export` | «Esporta il montaggio…» (`editor:export`) |
| `editor:export` col montaggio vuoto | avviso «Il montaggio è vuoto» | finestra su «Clip dai tag» |
| Prossimo passo «Esporta il montaggio» | apre la pagina Export | apre il Montaggio con la finestra |

**Decisioni da confermare** (casi che il piano non copre):
1. Le grafiche in preparazione continuano anche chiudendo la finestra o cambiando pagina/gara (punto 3). L'alternativa è tenere la finestra aperta fino all'avvio nel motore, ma con montaggi lunghi vuol dire minuti di attesa, e oggi lasciare la pagina perde il lavoro senza dirlo.
2. Il centro lavori tiene gli ultimi 3 export, e l'elenco completo resta nella finestra «Export fatti» (punto 4), così la cronologia degli export e i file da scaricare non si perdono.
3. Gli id e gli indirizzi delle pagine restano `gara` / `editor`: cambiano solo i nomi visibili (punto 1).
4. Rotta nuova `GET /api/exports` nel motore per gli export di tutte le gare (API); senza, un export lasciato in corso su un'altra gara non si vedrebbe.

---

## Appendice A: pulsantiera predefinita

La pulsantiera è definita in un documento dedicato: **[PULSANTIERA.md](PULSANTIERA.md)**.

In sintesi:
- **momenti di gioco a durata ed esclusivi**: FP (Q-T), FNP (A-G), TP (Z-X), TN (C-B), palle inattive (Y-P, ⇧ = contro), gioco fermo (H);
- **eventi istantanei** sui tasti numerici (⇧ = avversario);
- **descrittori contestuali** con ⌥ + cifra;
- **zona** con un clic su un mini-campo 3×5;
- **giocatore** con `/`.

### 14.A2 Prepara come lista di preparazione (corsia 1, 17/12/2026)

**Obiettivo.** Prepara si usa una volta per gara: deve dire in un colpo d'occhio cosa manca e far fare la cosa successiva, poi farsi da parte. Oggi apre su quattro schede uguali (Video · Rose · Dati esterni · Trama), con il modulo «Dati gara», l'elenco dei video, il player e due riquadri del calcio d'inizio, ognuno con la sua spiegazione lunga e il suo pulsante ambra (tre azioni ambra nella stessa schermata).

**Requisiti.**

1. *Impianto della pagina*: a sinistra (colonna di 340 px) la **lista di preparazione**; a destra il **pannello della voce scelta**. La lista sostituisce le schede in alto: ogni voce si apre con un clic e mostra il suo pannello. All'apertura è scelta la prima voce non fatta (o quella chiesta dal «prossimo passo» della gara, che oggi apre una scheda).
2. *Le voci, in ordine*; ognuna ha un segno di stato (fatto, da fare, avviso, in corso), una riga che dice lo stato e al massimo un'azione:

   | # | Voce | Fatta quando | Riga di stato (esempi) | Azione | Pannello |
   |---|---|---|---|---|---|
   | 1 | **Video** | almeno un video della partita, tutti con il file al suo posto e pronti | «2 video · 1° e 2° tempo» · «In preparazione 40%» · «1 video da ritrovare» | «Aggiungi video» · «Trova il file…» · «Riprova» | elenco dei video + player (come la scheda Video di oggi, senza «Dati gara») |
   | 2 | **Calcio d'inizio** | ogni video della partita ha il calcio d'inizio e quello della partita intera anche l'inizio del 2° tempo | «00:02 · 2° tempo 47:15» · «Manca nel 2° tempo» | «Imposta qui» (sul video aperto nel player) | lo stesso pannello del video: player e righe dei segni |
   | 3 | **Partita e rose** | rose di entrambe le squadre non vuote | «ESPN · rose 25 + 23» · «FotMob (posti) · rose 25 + 23» · «Nessuna fonte · rose vuote» | «Cerca la partita» | modulo «Dati gara» (squadre, competizione, data, stadio) e le due rose con la ricerca ESPN (la scheda Rose di oggi) |
   | 4 | **Loghi e colori** | sempre (non blocca): dice cosa c'è | «Loghi da ESPN · giallo e verde» · «Solo colori: i loghi arrivano con la partita ESPN» | — | colori delle maglie (oggi in «Dati gara») e i due loghi |
   | 5 | **Facoltativi** | non entra nel conteggio | «Dati esterni: Metrica · Sportscode: 120 tag · Trama: collegato» | — | tre schede: Dati esterni (con Sportscode, come oggi), Trama |

   Bloccano «Pronta» solo le voci 1 e 2: senza video e calcio d'inizio non si analizza. La 3 senza rose è un avviso (triangolo, `--warn`) e non blocca (caso limite del piano); la 4 e la 5 informano soltanto.
3. *Fonte della partita* (voce 3, serve anche alla fase D): «ESPN» se `espn_event` è impostato, «FotMob (posti)» se c'è solo `fotmob_event` (diverso da «none»), «Dati esterni» se le rose vengono da un'importazione, altrimenti «Nessuna fonte». La corsia 2 (D4) aggiungerà qui «Rileggi dalla fonte»: la riga ha già il posto per un'azione.
4. *Calcio d'inizio*: si imposta dal player come oggi («Imposta qui» sul fotogramma, avviso con «Annulla»). I due riquadri con la spiegazione diventano **righe** sotto il player: «Calcio d'inizio · Partita intera  00:02.12  Vai  Imposta qui»; la spiegazione va nel «?» accanto al titolo (come `EditorHelp` del Montaggio). Il secondo tempo compare solo sulla partita intera, come oggi.
5. *Una sola azione ambra per stato*: è l'azione della prima voce bloccante non fatta («Aggiungi video», «Trova il file…» o «Imposta qui» del segno mancante). Tutte le altre sono pulsanti normali. A lista completa nessuna azione ambra nella pagina: il «prossimo passo» in testata porta ad Analisi.
6. *Riepilogo*: con le voci 1 e 2 fatte la lista si chiude in un riquadro di riepilogo in cima alla colonna: «**Pronta** · 2 video · calcio d'inizio 00:02 · rose 25 + 23 · ESPN» (avviso se mancano le rose), con «Modifica» che riapre la lista. Sotto il riepilogo restano i collegamenti **Video · Rose · Dati esterni · Trama**, che aprono gli stessi pannelli di oggi (le schede di `garaTabs`, ricordate tra un avvio e l'altro). Se una voce bloccante torna da fare (video tolto, file spostato) la lista si riapre da sola.
7. *Prossimo passo della gara* (`screens/workStatus.nextStep`, testata e schede in Gare): resta video → calcio d'inizio → pre-analisi…; il passo «Importa le rose» esce dalla catena (le rose non bloccano più: l'avviso resta nella lista e nel riepilogo). Un passo di Prepara apre la voce giusta (oggi apre la scheda: `tab: "video" | "rose"`).

**Modello dati.** Nessuna migrazione, nessun campo nuovo. Lo stato delle voci è logica pura in `workspace/pages/prepareList.ts` (`prepareItems(project, rosters, extras)` → voci con stato, riga, azione; `isReady`), testata. I numeri delle rose vengono da `GET /api/projects/{id}/players` (già usata dai pannelli delle rose), lo stato di Trama da `GET /api/trama/status`, le importazioni da `GET …/external/jobs`.

**API.** Nessuna rotta nuova.

**Casi limite.**
- Gara importata (F8) con video da ricollegare: la voce 1 è «1 video da ritrovare» con «Trova il file…» ambra; il pannello mostra il video con il suo «Trova il file…» come oggi.
- Video in preparazione: voce 1 «In corso» con la percentuale; il calcio d'inizio si può impostare solo a video pronto (come oggi) e la voce 2 lo dice.
- Gara senza rose: avviso nella voce 3 e nel riepilogo; «Pronta» comunque.
- Clip esterne (`part = "CLIP"`): non contano come video della partita (sono fuori da `project.videos`), non compaiono nella lista.
- Partita in due video con un solo calcio d'inizio: voce 2 «Manca nel 2° tempo», «Imposta qui» apre quel video nel player.
- Video trascinato dal Finder sulla finestra: si aggiunge come oggi e si apre la voce 1.
- Importazione finita in background (dati esterni con rose): la voce 3 si aggiorna (come oggi `dataVersion`).
- Larghezza stretta (sotto 900 px): lista sopra, pannello sotto.

**Criteri di accettazione.**
- La gara di prova di `scripts/schermate.mjs` a 1280×800 mostra lista e player senza scorrere, e una volta impostato il calcio d'inizio arriva a «Pronta» senza scorrere.
- Una sola azione ambra per stato (controllo nello script: al massimo un `.btn.primary` visibile nella pagina Prepara).
- Test: `prepareList` (ordine, stati, una sola azione principale, fonti, gara importata, rose vuote non bloccanti, clip esterne escluse), `workStatus.nextStep` senza il passo delle rose.
- Schermate prima e dopo (1280 e 1440): lista da fare, gara senza calcio d'inizio, gara importata con video da ritrovare, riepilogo «Pronta».
- Lint, test, build, `pytest`, `ruff`, `npm audit` verdi; nessun test di `analysis/`, `ai/`, `editor/`, `report/` cambiato.

**Prima → dopo.**

| Funzione | Prima | Dopo |
|---|---|---|
| Schede Video · Rose · Dati esterni · Trama | in alto nella pagina | voci della lista; a gara pronta collegamenti sotto il riepilogo |
| Dati gara (squadre, competizione, data, stadio) | scheda Video, colonna sinistra | voce «Partita e rose» |
| Colori delle maglie | Dati gara | voce «Loghi e colori» |
| Aggiungi video, parte, Togli, Riprova, Trova il file… | scheda Video | voce «Video» (stessi pulsanti) |
| Calcio d'inizio e 2° tempo (Vai, Imposta qui) | riquadri con spiegazione sotto il player | righe sotto il player, spiegazione nel «?» |
| Rose e ricerca ESPN | scheda Rose | voce «Partita e rose» |
| Dati esterni e Sportscode | scheda Dati esterni | voce «Facoltativi» › Dati esterni |
| Collegamento a Trama | scheda Trama | voce «Facoltativi» › Trama |
| «Importa le rose» come prossimo passo | testata, prima della pre-analisi | avviso nella voce 3 e nel riepilogo |

**Da decidere con l'analista (il piano non lo dice).**
1. Il 2° tempo della partita intera blocca «Pronta»? Proposta: sì (oggi è facoltativo, ma senza l'analisi AI non sa del cambio di campo).
2. Le rose escono dal «prossimo passo» in testata? Proposta: sì, come dice il piano («a lista completa il prossimo passo porta ad Analisi»); restano come avviso.
3. «Loghi e colori» non blocca mai (i loghi vengono solo da ESPN). Proposta: sì, è informativa.
4. Impianto lista a sinistra + pannello a destra al posto delle schede in alto. Proposta: sì; le schede restano come collegamenti sotto il riepilogo.

### 14.A3 Pulsantiera e sottofasi leggibili (corsia 1, 17/12/2026)

**Obiettivo.** Si tagga dal primo giorno senza imparare la pulsantiera, e la sottofase si sceglie senza cercarla. Oggi (dopo la PR #64) la pulsantiera ha i quattro momenti con un tasto, ma in vista ci sono anche dieci eventi con il loro «contro», segnaposto e cinque palle inattive; i nomi lunghi si tagliano («Fase di posses…», «Transizione …») perché ogni momento sta in una colonna da un quarto; le sigle FP, FNP, TP, TN, PI, EV, GF si spiegano solo nel suggerimento del titolo; la sottofase mancante di un tag si vede solo aprendo la clip.

**Requisiti.**

1. *Due livelli di vista* della pulsantiera, **Essenziale** e **Completa**, con un interruttore a due voci in cima alla pulsantiera (in «Taggare»). La scelta si ricorda tra un avvio e l'altro (`trama-match.pulsantiera.livello`); il predefinito è **Essenziale**.
   - *Essenziale*: i quattro momenti (FP Q, FNP A, TP Z, TN X); gli eventi Tiro (1), Gol (2), Ingresso in area (4), ognuno con il suo «contro» (⇧); le cinque palle inattive a favore e contro (Y U I O P, ⇧); Gioco fermo (H).
   - *Completa*: tutto ciò che c'è oggi (tutti gli eventi, segnaposto) più le sottofasi a cui è stato dato un tasto in «Personalizza».
   - I codici sono gli stessi nei due livelli e **tutti i tasti funzionano in tutti e due**: il livello cambia solo i pulsanti in vista (un tasto di un codice nascosto tagga come sempre e il tag compare in «Ultimi tag»). Import ed export Sportscode, regole delle proposte, ordine per importanza, qualità e report non leggono il livello.
   - Descrittori nel riquadro della clip: in Essenziale si vedono Sottofase, Esito, Zona, Giocatori, Segnala e Nota; gli altri gruppi di descrittori stanno sotto «Altri descrittori (N)», chiuso. ⌥ + cifra e Tab funzionano come oggi: se Tab arriva a un gruppo chiuso, «Altri descrittori» si apre. In Completa tutto è aperto come oggi.
2. *Nomi interi*: nessun «…» nei pulsanti della pulsantiera. Un momento da solo nella sua riga occupa tutta la larghezza; un nome che non sta va a capo su due righe (il pulsante si alza). Se la colonna è stretta si riducono prima la legenda e le colonne degli eventi, mai il nome.
3. *Legenda delle sigle* FP, FNP, TP, TN, PI, EV, GF: al passaggio del mouse su ogni sigla (titoli della pulsantiera, chip di «Ultimi tag», di «Rivedere» e della timeline) col nome intero, e una sezione «Sigle» nella guida delle scorciatoie («?» in testata). Un solo elenco (`MOMENTO_INFO` più EV) da cui leggono tutti.
4. *Sottofase nel riquadro della clip* (PR #64): il gruppo «Sottofase» resta il primo, con le sottofasi del momento come pulsanti. Quella proposta dall'AI (da `ai_original`) ha il segno «AI»; se l'analista ne sceglie un'altra, il segno resta su quella dell'AI.
5. *Sottofase da «Ultimi tag»*: un momento senza sottofase dice «TN · sottofase da scegliere». Sulla riga più recente le sottofasi compaiono subito come pulsanti piccoli sotto il nome (un clic sceglie, come nel riquadro della clip, ed è un passo da annullare); sulle altre righe «sottofase da scegliere» è un pulsante che le mostra. Le palle inattive, il gioco fermo e gli eventi non hanno sottofasi e non cambiano.
6. *Documenti*: `PULSANTIERA.md` §7 (vista d'insieme) e §8 (livelli); `GLOSSARIO.md` («Essenziale», «Completa», «sottofase»).

**Modello dati.** Nessuna migrazione. Il livello è una preferenza dell'interfaccia (`localStorage`), non sta nella pulsantiera salvata (`Dati/pulsantiera…`) né nella gara. Logica pura in `analysis/padLevel.ts`: `padCodes(book, level)` → i codici in vista; `isEssentialGroup(groupId)`; test.

**API.** Nessuna rotta nuova.

**Casi limite.**
- Un codice nascosto premuto col tasto: tagga come sempre; il pulsante non lampeggia (non c'è), il tag appare in «Ultimi tag».
- Un evento personalizzato (Personalizza › eventi nuovi) o una sottofase con tasto: solo in Completa; il tasto funziona anche in Essenziale.
- Un momento registrato da un tasto nascosto: il riquadro della registrazione lo dice come oggi.
- Tag di Sportscode o dell'AI con sottofase: «Ultimi tag» mostra la sottofase, nessun «da scegliere».
- Riquadro della clip di un evento (non un momento): niente gruppo «Sottofase», come oggi.
- Colonna stretta (finestra piccola): i pulsanti vanno a capo, la pulsantiera scorre solo se non c'è altro modo.

**Criteri di accettazione.**
- A 1280×800, in «Taggare» con le formazioni aperte, la pulsantiera Essenziale sta tutta senza scorrere (controllo nello script delle schermate) e nessun nome finisce con «…».
- Test: i tasti sono gli stessi nei due livelli (stessa mappa tasto → codice); `padCodes` Essenziale contiene esattamente i codici dell'elenco; import/export Sportscode e `propose` danno lo stesso risultato con i due livelli (non lo leggono); la sottofase scelta da «Ultimi tag» produce le stesse ops del riquadro della clip.
- Schermata: transizione negativa appena taggata con la scelta della sottofase in «Ultimi tag»; pulsantiera Essenziale e Completa a 1280 e 1440.
- Lint, test, build, `pytest`, `ruff`, `npm audit` verdi; nessun test di `ai/`, `editor/`, `report/` cambiato.

**Prima → dopo.**

| Funzione | Prima | Dopo |
|---|---|---|
| Eventi 3, 5, 6, 7, 8, 9, 0 e segnaposto M | pulsanti sempre in vista | pulsanti in Completa; tasti sempre attivi |
| Sottofasi con tasto (Personalizza) | pulsanti in vista | pulsanti in Completa; tasti sempre attivi |
| Descrittori oltre Esito e Zona | sempre aperti | Completa: aperti; Essenziale: sotto «Altri descrittori», ⌥/Tab li raggiungono |
| Nomi dei momenti | tagliati con «…» | interi, su due righe se serve |
| Sigle | suggerimento sul titolo | suggerimento su ogni sigla e sezione «Sigle» nella guida «?» |
| Scelta della sottofase | solo nel riquadro della clip | anche da «Ultimi tag» |

**Da decidere con l'analista (il piano non lo dice).**
1. Descrittori in Essenziale: Sottofase, Esito, Zona, Giocatori, Segnala e Nota in vista, gli altri sotto «Altri descrittori». Proposta: sì.
2. Segnaposto (M) solo in Completa? Il piano non lo elenca in Essenziale. Proposta: sì, il tasto resta attivo.
3. Livello predefinito per tutti Essenziale, anche per chi tagga già da tempo (un clic per tornare a Completa, e resta). Proposta: sì.
4. In «Ultimi tag» le sottofasi in vista solo sulla riga più recente, sulle altre dietro un clic. Proposta: sì (sei sottofasi di FP su cinque righe affollerebbero il riquadro).

### 14.A6 Coerenza con `@trama/ui`: Select e una sola azione ambra (corsia 1, 17/12/2026)

**Obiettivo.** Le scelte da un elenco si comportano allo stesso modo in tutta l'app e come nella suite, e ogni schermata ha una sola azione principale ambra. Oggi ci sono 46 `<select>` nativi in 19 file: nella finestra del Mac aprono il menu di sistema (altro aspetto, nessun gruppo con lo stile dell'app, ricerca per lettera diversa da Chrome) e non si possono rendere uguali alla paletta e ai menu della suite. L'ambra è già una sola nelle pagine (controllo di A2 su Prepara), ma la misura su tutte le schermate dello script dà 2 o 3 pulsanti ambra in vista in sei casi:

| Schermata | Ambra in vista oggi |
|---|---|
| Nuova gara | «Nuova gara» (pagina sotto), «Scegli il video…», «Crea gara» (disattivato) |
| Esporta / Importa una gara, Coda › Più gare | «Nuova gara» (pagina sotto) + il pulsante della finestra (anche disattivato) |
| Montaggio › finestra Esporta | «Esporta…» (pagina sotto) + «Esporta» |
| Report | «Esporta PDF» + «Carica da ESPN…» (disattivato) |

Nel codice altri casi che lo script non fotografa: Montaggio («Traccia i giocatori» / «Segui il giocatore» negli avvisi accanto a «Esporta…»), Rose («Cerca» e «Aggiungi» dell'incolla), Trama (salva il collegamento e invia il riepilogo nella stessa scheda), Rivedere («Accetta (A)» della proposta accanto ad altri pulsanti principali), Impostazioni AI.

**Requisiti.**

1. *Componente `Select`* (`components/Select.tsx`, stile in `components/Select.css`) sulla specifica di `@trama/ui` per i menu (come la paletta `tu-command` già fatta in EM3):
   - Chiuso: un pulsante con l'aspetto dei campi (`--panel-2`, bordo `--line`, `--r-control`, altezze 30/26 px con `sm`), il testo della voce scelta e un'icona `ChevronDown` di lucide a destra.
   - Aperto: un elenco sotto il pulsante (sopra se sotto non c'è posto), largo almeno quanto il pulsante, alto al massimo 320 px con scorrimento, a spigolo vivo, fondo `--panel`, bordo `--line`; voce attiva `--panel-3` con il segno color testo a sinistra (come la paletta), voce scelta con l'icona `Check`; gruppi come intestazioni piccole in `--muted` (gli `<optgroup>` di oggi); voci disattivate in `--faint`, saltate dalla tastiera. Sta in un portale sul `body`, così non lo taglia una finestra o un pannello che scorre.
   - Tastiera (accessibilità come la «select-only combobox» di WAI-ARIA, `role="combobox"` + `role="listbox"` / `option`):
     - chiuso: Invio, Spazio, ↓, ↑, ⌥↓ aprono sulla voce scelta; una lettera (o più lettere scritte di fila, entro 0,5 s) sceglie la prima voce che comincia così, senza aprire, come il menu del Mac;
     - aperto: ↑ ↓ spostano la voce attiva, Home / Fine la prima e l'ultima, Pag↑ / Pag↓ di dieci; le lettere cercano allo stesso modo (ripetendo la stessa lettera si passa alla voce successiva con quell'iniziale); Invio o Spazio scelgono e chiudono; Esc chiude senza cambiare (e non chiude la finestra sotto); Tab sceglie la voce attiva e va avanti; un clic fuori chiude senza cambiare.
     - La voce attiva resta sempre in vista mentre si scorre; il fuoco torna al pulsante alla chiusura.
   - Interfaccia: `<Select value onChange options size? disabled? aria-label? id? title? placeholder?>` con `options` = voci `{ value, label, disabled?, title? }` o gruppi `{ group, options }`; `value` è una stringa (chi usa numeri converte, come oggi con `e.target.value`). Una voce non tra le opzioni mostra `placeholder` (o «—»).
   - Logica pura e testata in `components/selectModel.ts`: voci in ordine piatto, voce successiva / precedente saltando le disattivate, ricerca per lettere (con ripetizione), pagina.
2. *I 46 `<select>` diventano `Select`*, con le stesse voci, gli stessi valori e le stesse etichette; le `<label>` che li nominano restano collegate (`id` / `aria-labelledby`).
3. *Mai `<select>` nativo*: regola ESLint (`no-restricted-syntax` su `JSXOpeningElement[name.name='select']`) in tutto `app/src`, tranne `components/Select.tsx` se gli serve; messaggio: «Usa components/Select.tsx».
4. *Tasti globali*: con l'elenco aperto le lettere e le frecce vanno al `Select`, non alla pulsantiera, al player (J K L, frecce) o all'editor: `lib/keys.isTyping` considera «si sta scrivendo» anche il `Select` aperto o con la ricerca per lettere in corso, e la pulsantiera (che ascolta in fase di cattura su `window`) lo rispetta.
5. *Una sola azione ambra in vista per schermata*:
   - Un pulsante ambra **disattivato non è ambra**: regola globale in `global.css` (`.btn.primary:disabled` con l'aspetto di `.btn` disattivato, niente taglio «Regia»). Vale per «Esporta…», «Crea gara», «Carica da ESPN…» e ogni altro.
   - Con una finestra aperta conta solo la finestra: la pagina sotto è oscurata e non si usa (vedi la domanda 1).
   - Nuova gara: resta ambra solo «Crea gara»; «Scegli il video…» e la partita scelta tra i candidati diventano neutri (la partita scelta con `.on`, bordo color testo, come nella suite).
   - Report: «Carica da ESPN…» è ambra solo finché non ci sono dati (quando «Esporta PDF» è disattivato); dopo è neutro.
   - Montaggio: «Traccia i giocatori» e «Segui il giocatore» negli avvisi sono neutri (l'ambra resta a «Esporta…»).
   - Rose: «Cerca» neutro; nell'incolla «Aggiungi» resta ambra solo dentro quel riquadro mentre è aperto, e l'altro torna neutro.
   - Trama: ambra solo il passo da fare (collegare finché non c'è collegamento, poi «Invia il riepilogo»).
   - Rivedere: «Accetta (A)» resta l'unica ambra della proposta aperta; «Proponi i tag» / «Impostazioni AI…» della coda vuota sono ambra solo quando la coda è vuota (già così: lo controllo).
   - Impostazioni AI: ambra solo il primo passo che manca (pre-analisi, poi proposte), come oggi; lo controllo.
6. *Controllo nello script delle schermate*: per ogni schermata conta i `.btn.primary` in vista e attivi nello strato in alto (la finestra aperta, se c'è, altrimenti la pagina) e fallisce sopra 1, con nome della schermata e testi dei pulsanti. Sostituisce il controllo di A2 limitato a Prepara. In più una schermata con un `Select` aperto (filtro di «Rivedere») a 1280 e 1440.
7. *Documenti*: `CLAUDE.md` (regola: `Select`, mai `<select>`, una sola ambra, disattivato non ambra), `GLOSSARIO.md` se cambia una parola (no, credo), `PROVA_MAC.md` (prova 14e: tastiera del `Select` nella finestra del Mac, dove oggi c'è il menu di sistema).

**Modello dati.** Nessuno: nessuna migrazione, nessuna preferenza nuova.

**API.** Nessuna rotta nuova.

**Casi limite.**
- Elenchi lunghi (giocatori nel montaggio, codici di Sportscode con gruppi, regole): ricerca per lettere e voce attiva sempre in vista; il primo gruppo non perde l'intestazione scorrendo.
- `Select` dentro una finestra (`Dialog`) o in un pannello che scorre: l'elenco sta nel portale e si chiude se la pagina scorre o la finestra si ridimensiona.
- Esc con l'elenco aperto dentro una finestra con modifiche non salvate (`useCloseGuard`): chiude solo l'elenco.
- Voci con segni dentro il testo (⇧, ⌘, «×»): restano testo come nelle `<option>` di oggi.
- Valore che non è tra le voci (gara vecchia, codice tolto): mostra il segnaposto e non cambia nulla finché l'analista non sceglie.
- `Select` disattivato: non si apre, nessuna lettera lo cambia.
- Velocità del player (1×) e scelte che cambiano mentre il video va: la scelta non ferma il video e i tasti del player tornano a funzionare appena l'elenco si chiude.
- Finestra del Mac (WKWebView) e Chromium danno lo stesso comportamento (niente API di una sola delle due).
- Una schermata senza nessuna azione ambra va bene (il controllo vuole al massimo una).

**Criteri di accettazione.**
- Zero `<select` in `app/src` (la regola ESLint fallisce se ne torna uno).
- Controllo dell'ambra verde su tutte le schermate dello script, a 1280, 1440 e 390 px.
- Test di `selectModel` (frecce che saltano le disattivate, Home/Fine, pagina, ricerca per lettere con ripetizione e tempo) e del componente (apertura, scelta con Invio, Esc senza cambiare, Tab, lettere a elenco chiuso, gruppi, valore fuori elenco); test di `isTyping` con il `Select` aperto.
- Schermate prima/dopo delle pagine con `Select` (Rivedere, Montaggio, Prepara › Rose e Dati esterni, Report, finestra Esporta) e dei sei casi della tabella, a 1280 e 1440.
- Lint, test, build, `pytest`, `ruff`, `npm audit` verdi; nessun test di `ai/`, `editor/` (logica), `report/` (calcolo) cambiato.

**Prima → dopo.**

| Funzione | Prima | Dopo |
|---|---|---|
| 46 scelte da elenco (filtri, velocità, formato, squadra, giocatore, codici, regole…) | `<select>` nativo, menu di sistema | `Select` dell'app, stesse voci, tastiera completa e ricerca per lettere |
| Pulsante ambra disattivato | ambra sbiadito | neutro disattivato |
| «Scegli il video…» e partita scelta in Nuova gara | ambra | neutri (la scelta con il bordo color testo) |
| «Carica da ESPN…» nel Report | sempre ambra | ambra solo senza dati |
| «Traccia i giocatori», «Segui il giocatore» | ambra | neutri |
| «Cerca» nelle Rose, passo già fatto in Trama | ambra | neutri |
| Controllo dell'ambra nello script | solo Prepara | tutte le schermate, finestra aperta compresa |

Nessuna funzione tolta.

**Note dell'implementazione.** Il `Select` accetta le voci anche come figli `<option>` / `<optgroup>`, così ogni `<select>` è diventato un `Select` con le stesse righe; nelle Rose «Aggiungi» dell'incolla resta ambra come da specifica (il riquadro non è fotografato dallo script).

**Da decidere con l'analista (il piano non lo dice).** Approvate il 17/12/2026 con le proposte.
1. Con una finestra aperta (Nuova gara, Esporta, Coda…) conta solo la finestra, e l'ambra della pagina sotto resta così com'è (oscurata dallo sfondo della finestra). Proposta: sì. L'alternativa è spegnere l'ambra della pagina mentre la finestra è aperta, ma la pagina sotto non si usa comunque.
2. La specifica dei menu di `@trama/ui` sta nel repo `trama`, che da questa sessione non posso leggere: il `Select` sopra segue la paletta già portata in EM3 e lo standard WAI-ARIA. Proposta: va bene così; se vuoi che sia identico a un componente preciso della suite, incollami la sua specifica (o il file `Select` di `@trama/ui`) e la seguo.
3. Lettere a elenco chiuso: scelgono subito la voce (come il menu del Mac e i `<select>` di oggi). Proposta: sì. L'alternativa è che aprano l'elenco sulla voce trovata, senza sceglierla.

### 14.A5 Modalità «Disegna» nel Montaggio (corsia 1, 25/12/2026)

**Obiettivo.** Si disegna su un fermo immagine guardando solo il video: niente bin, inspector e timeline intorno, gli strumenti a portata di tasto e le poche modifiche subito sopra il disegno. Assorbe U6, U9 e U17 di `ANALISI_UX_ALGORITMO.md`.

**Cosa c'è già (verificato nel codice di oggi).** Molto del piano è arrivato con i blocchi precedenti; qui lo si controlla e lo si fissa con un test:
- tasti degli strumenti (`editor/shortcuts.ts`, `TOOL_KEYS`), strumento bloccato con ⇧ + lettera o doppio clic fino a Esc (`toolLocked`, lucchetto sul pulsante);
- maniglie da 12 px con presa da 22 px (`Viewer.tsx`, `HANDLE_HALF_PX` / `HANDLE_GRAB_PX`) e cursore secondo cosa c'è sotto (`cursorAt`);
- dopo «Fermo immagine» (F) la testina va dentro il fermo (`setLandOn`) e una grafica nuova sul fermo dura tutto il fermo (`graphics.newTiming`);
- barra rapida sopra la grafica selezionata (`GraphicBar.tsx`: colore, spessore, segui, «Tutto il fermo» / «Fino a qui», elimina).

**Requisiti.**

1. *Entrare in Disegna*: tasto **D**, pulsante «Disegna» nella barra degli strumenti, e da sé dopo «Fermo immagine» (F o pulsante). Entrando il video si ferma e la testina resta dov'è. Con il montaggio vuoto, o durante «Presenta», non si entra.
2. *Cosa si vede in Disegna*: il video a tutta larghezza e altezza della pagina; a sinistra (o sopra, sotto 1280 px) la striscia degli strumenti con Annulla / Ripeti, «Dettagli» ed «Esci (Esc)»; sopra la grafica selezionata la barra rapida di oggi con in più **«Sotto i giocatori»** (interruttore, come nell'inspector) e **«Dettagli»**. Bin, colonna destra (inspector), timeline, avvisi di tracciamento in alto restano nascosti (gli avvisi «Traccia i giocatori» / «Segui il giocatore» compaiono in basso sul video). In alto a sinistra una riga piccola dice dove si sta disegnando: «Fermo immagine 2 · 0:03» o «Clip 4 · 1:12».
3. *Dettagli*: «Dettagli» (o il tasto, vedi domanda 1) apre l'inspector completo della grafica selezionata come pannello a destra sopra il video; si chiude con lo stesso tasto, con «Chiudi» o con Esc. Senza grafica selezionata mostra l'elemento (fermo o clip), come la colonna destra di oggi.
4. *Esc*, in quest'ordine: chiude «Dettagli» se aperto → lascia lo strumento (anche bloccato) → esce da Disegna. La testina resta dov'era e la grafica selezionata resta selezionata, così fuori da Disegna l'inspector la mostra.
5. *Disegnare su una clip in movimento*: consentito; il video resta fermo mentre si disegna e la grafica nasce con la durata di oggi su una clip (`newTiming`, 4 s).
6. *Formato 9:16 e 1:1*: la finestra di ritaglio si vede in Disegna come nell'anteprima normale.
7. *Annulla e Ripeti* identici dentro e fuori Disegna (stessi passi, stesse etichette); entrare e uscire da Disegna non è un passo da annullare.
8. *Barre delle grafiche sulla timeline* da 22–24 px senza testo troncato (resto di U17), fuori da Disegna.
9. *Documenti*: `EDITOR_SHORTCUTS` (D, il tasto di «Dettagli», ordine di Esc) e quindi la guida delle scorciatoie; `EditorHelp` (il «?» del montaggio); `GLOSSARIO.md` («Disegna», «Dettagli»); `CLAUDE.md`; `PROVA_MAC.md` (prova 14g).

**Modello dati.** Nessuno: Disegna è uno stato dell'interfaccia (`EditorPage`, non salvato, non nel documento del montaggio). Logica pura in `editor/drawMode.ts`: chi gestisce Esc (`escapeStep(state)` → `details | tool | leave | deselect`), se si può entrare (`canDraw`), la riga «dove si disegna» (`drawingWhere(item, index, local)`); test.

**API.** Nessuna rotta nuova.

**Casi limite.**
- D con il fuoco in un campo di testo (nome del montaggio, testo di una grafica): scrive la lettera, non entra.
- D durante il tracciamento in corso o la scelta dei punti da seguire: si entra, l'avviso resta in basso sul video.
- Fermo immagine dentro Disegna (F): ne inserisce un altro, la testina ci va dentro, si resta in Disegna.
- Strumento Testo in Disegna: il campo di scrittura sopra il video riceve le lettere (D e gli strumenti non scattano mentre si scrive).
- Cartello (titolo, formazione) sotto la testina: si entra, si disegna sul cartello come oggi.
- Finestra stretta (390 px): la striscia degli strumenti va in alto e scorre in orizzontale; la barra rapida va a capo.
- Elemento eliminato mentre si è in Disegna (⌘Z che toglie il fermo): si resta in Disegna sull'elemento che ora sta sotto la testina; se il montaggio diventa vuoto si esce.
- Export durante Disegna (⇧⌘E): apre la finestra Esporta come oggi; chiudendola si torna a Disegna.

**Criteri di accettazione.**
- Prova nello script delle schermate (l'«e2e» del piano, con Playwright sulla gara di prova): aggiunge una clip al montaggio, F (entra in Disegna da sé), ⇧A, cinque frecce di fila senza toccare la barra, Esc (lascia lo strumento), Esc (esce): il montaggio salvato (`GET …/sequences/{id}`) ha cinque frecce sul fermo, testina dentro il fermo; poi export di prova in qualità «leggera» dalla finestra Esporta e controllo che il lavoro finisca con il file (lavoro e file nella cartella temporanea dello script).
- Test di `drawMode` (ordine di Esc, quando si entra, riga «dove si disegna») e di `newTiming` sul fermo (dura tutto il fermo); test che D non sia la lettera di uno strumento né riservata (`shortcuts.test`).
- Schermate a 1280 e 1440: Disegna su un fermo con una freccia selezionata (barra rapida), con «Dettagli» aperto, e con il formato 9:16; Montaggio normale prima/dopo (pulsante «Disegna», barre della timeline).
- Una sola azione ambra in vista anche in Disegna (controllo di A6).
- Lint, test, build, `pytest`, `ruff`, `npm audit` verdi; nessun test di `editor/graphics`, `plan`, `render` cambiato (Disegna non tocca il disegno né l'export).

**Prima → dopo.**

| Funzione | Prima | Dopo |
|---|---|---|
| Disegnare su un fermo | nel Montaggio con bin, inspector e timeline intorno | anche in Disegna (D, o da sé dopo F): video grande, strumenti e barra rapida |
| «Sotto i giocatori» | solo nell'inspector | anche nella barra rapida |
| Inspector della grafica | sempre nella colonna destra | fuori da Disegna come oggi; in Disegna con «Dettagli» |
| Avvisi «Traccia i giocatori» / «Segui il giocatore» | in alto sul video | uguali; in Disegna in basso sul video |
| Esc | lascia lo strumento, poi toglie la selezione | uguale fuori da Disegna; in Disegna: Dettagli → strumento → esce |
| Barre delle grafiche sulla timeline | 18 px, testo troncato | 22–24 px |

Nessuna funzione tolta: bin, timeline e inspector restano dove sono fuori da Disegna.

**Da decidere con l'analista (il piano non lo dice, o lo dice in modo che non si può fare).**
1. Il piano apre l'inspector completo con **I**, ma I è già lo strumento **Linea** (`TOOL_KEYS`). Proposta: «Dettagli» con **⌘I** (come «Informazioni» sul Mac), senza voce nel menu; I resta Linea. L'alternativa è spostare Linea su un'altra lettera, ma cambierebbe un tasto che usi già.
2. Esc in Disegna con una grafica selezionata e nessuno strumento: esce da Disegna lasciando la selezione (proposta), invece di togliere prima la selezione e uscire al secondo Esc.
3. «Fermo immagine» porta sempre in Disegna, anche dal pulsante fuori dalla barra degli strumenti. Proposta: sì, come dice il piano; chi vuole solo inserire fermi esce con Esc.
4. L'export di prova dell'accettazione gira nello script delle schermate (dura qualche secondo in più, su un montaggio di 3 s). Proposta: sì, così si prova anche che le grafiche fatte in Disegna arrivano nel file.

### 14.A4 Impostazioni AI con profili pronti (corsia 1, 26/12/2026)

**Obiettivo.** Chi non tara nulla apre «Impostazioni AI» e vede pochi comandi: il profilo della gara e le azioni d'uso. Regole, pesi e controlli della pre-analisi restano tutti, sotto «Avanzate».

**Cosa c'è oggi (verificato nel codice).**
- `AiSettings` (`ai/AiPanel.tsx`), dalla colonna di Analisi:
  - sezione «Proposte» con Proponi / Rifai le proposte, Regole…, Pesi… e Qualità AI…;
  - sotto, `AiViews` con le due schede «Pre-analisi» e «Metriche di squadra».
- In «Pre-analisi» ci sono: Avvia / Rifai, avanzamento, affidabilità, «Ricollega le tracce», squadre per maglia («Scambia»), «Mostra i rilevamenti sul video», «Vista dall'alto: … attacca verso destra», il campo piccolo con le porte («Conferma») e Heat map…. In tutto sono 13 comandi.
- I profili delle regole esistono già: `Dati/fasi.json` versione 2 (`phase_profiles.py`, `ai/ruleProfiles.ts`). Il profilo di una gara è in `project.rules_profile`, i suoi valori in `rules_overrides`. Si sceglie solo dentro la finestra Regole.
- Le Regole sono 31, di cui 7 «essenziali» dopo la PR #64:
  - costruzione bassa fino a;
  - sviluppo alto da;
  - possesso: palla entro;
  - contropiede: palla avanti di;
  - contropiede: entro;
  - cambio di zona più breve di;
  - clip più corta di.

  Le ho riviste e restano queste: sono le uniche che spostano molte proposte su una gara qualunque.
- La fase D non c'è ancora su `main`: nessuna gara sa se la sua competizione è femminile (D2 aggiunge `gender` e `project.competition`).

**Requisiti.**

1. *Parte alta di «Impostazioni AI»*: al massimo 6 comandi, in quest'ordine.
   1. **Profilo** (`Select`): Predefinito, i profili di partenza e quelli salvati. Cambia il profilo di questa gara (`project.rules_profile`) e lo salva subito. Accanto c'è una riga piccola, «Con N valori di questa gara», quando la gara ha valori suoi.
   2. **Pre-analisi**: Avvia o Rifai, con l'avanzamento e la riga dell'affidabilità di oggi.
   3. **Proponi i tag** / **Rifai le proposte**.
   4. **Qualità AI…**.
   5. **Metriche di squadra**: interruttore che mostra le metriche al posto del resto, come la scheda di oggi.
   6. **Avanzate**: interruttore che apre o chiude il resto.

   Gli avvisi non contano come comandi: modelli mancanti, errore della pre-analisi, «Rifai le proposte per usare il nuovo profilo».
2. *Avanzate* (chiuso di base, stato ricordato in `localStorage`, `trama-match.ai.advanced`): Regole…, Pesi…, Ricollega le tracce (quando serve), squadre per maglia, rilevamenti sul video, vista dall'alto verso destra, porte sul campo piccolo, Heat map…. Ogni controllo resta uguale a oggi: si sposta, non cambia.
3. *Profili di partenza*: «Professionisti», «Femminile» e «Dilettanti», tutti con i **valori predefiniti di oggi** (nessun valore cambiato).
   - Il motore li aggiunge una volta sola a `Dati/fasi.json`.
   - Dopo, si possono rinominare o eliminare come gli altri, e un profilo eliminato non torna.
   - «Predefinito» resta il profilo dell'installazione: le gare che non ne hanno scelto uno restano come oggi.
4. *Prepara*: una voce nuova, informativa e non bloccante, «Regole dell'AI», dopo «Loghi e colori».
   - La riga dice «Profilo: Professionisti», con «· 2 valori di questa gara» se ce ne sono.
   - Il pannello della voce ha lo stesso `Select` del profilo e il collegamento «Apri le regole…», che apre la finestra Regole in Analisi.
   - Nel riepilogo «Pronta» c'è il collegamento «Regole AI».
5. *Femminile in automatico*: una gara di una competizione femminile parte dal profilo «Femminile». Il piano lo vuole **solo dopo D2**. In A4 preparo la funzione pura `startingProfile(gender, settings)` con i suoi test; il collegamento alla gara nuova si fa quando D2 è su `main` (vedi la domanda 3).
6. *Documenti*: `GLOSSARIO.md` («Profilo», «Avanzate»), `CLAUDE.md`, `PROVA_MAC.md` (prova 14h), `STATO.md`.

**Modello dati.**
- `Dati/fasi.json` versione 2 con un campo in più, `"starters": 1`: i profili di partenza sono già stati aggiunti.
  - Senza il campo, alla lettura `ProfileStore.read` aggiunge quelli che mancano: id `professionisti`, `femminile`, `dilettanti`, `values: {}`. Un profilo con lo stesso nome già esistente si salta. Poi scrive il campo.
  - `validate` e l'interfaccia (`readRulesSettings`, salvataggio) lo conservano.
- Nessuna migrazione (le aggiunge solo la corsia 2).
- `rules_profile` e `rules_overrides` restano come sono.

**API.** Nessuna rotta nuova. Il profilo della gara si salva con `PATCH /api/projects/{id}` (`rules_profile`), come fa già la finestra Regole.

**Casi limite.**
- *File di oggi con un profilo «Femminile» fatto a mano*: non si duplica e i suoi valori restano.
- *Troppi profili (50)*: si aggiungono solo quelli che ci stanno.
- *Profilo della gara eliminato*: il `Select` mostra il profilo dell'installazione, come fa già `profileOf`.
- *Cambio di profilo con proposte AI in attesa*: niente ricalcolo da sé. Compare l'avviso «Profilo cambiato: Rifai le proposte per usarlo» con il pulsante. I tag accettati e le importate non si toccano, come oggi.
- *Senza pre-analisi o senza modelli*: la parte alta mostra l'avviso di oggi. Avanzate si apre lo stesso: Regole e Pesi servono anche prima.
- *Finestra stretta (390 px)*: i 6 comandi vanno a capo; Avanzate resta in fondo.
- *Valori della gara*: restano sopra al profilo, come oggi (`effectiveRules`). Cambiare il profilo non li cancella.

**Criteri di accettazione.**
- Test a istantanea di `DEFAULT_RULES` e `RANKING_DEFAULTS`, scritto **prima** delle modifiche e invariato alla fine. I profili di partenza hanno `values: {}`, quindi `effectiveRules` dà gli stessi numeri del Predefinito (test).
- Test del motore:
  - aggiunta dei profili di partenza una volta sola;
  - un profilo eliminato non torna;
  - un nome già esistente si salta;
  - `starters` resta dopo un PUT.
- Test di `startingProfile`.
- Lo script delle schermate apre «Impostazioni AI» con Avanzate chiuso, conta i comandi in vista (al massimo 6) e fotografa a 1280 e 1440. Poi apre Avanzate, ricarica la pagina e controlla che resti aperto. Fotografa anche la voce «Regole dell'AI» in Prepara.
- Una sola azione ambra in vista (controllo di A6).
- Lint, test, build, `pytest`, `ruff` e `npm audit` verdi.

**Prima → dopo.**

| Funzione | Prima | Dopo |
|---|---|---|
| Scelta del profilo della gara | solo nella finestra Regole | anche in cima a «Impostazioni AI» e in Prepara › «Regole dell'AI» (e nella finestra Regole, come oggi) |
| Proponi / Rifai le proposte, Qualità AI… | sezione «Proposte» | in alto |
| Avvia / Rifai la pre-analisi, affidabilità | scheda «Pre-analisi» | in alto |
| Metriche di squadra | scheda accanto a «Pre-analisi» | interruttore in alto |
| Regole…, Pesi… | sezione «Proposte» | Avanzate |
| Ricollega le tracce, squadre per maglia, rilevamenti, vista dall'alto, porte, Heat map… | scheda «Pre-analisi» | Avanzate |
| Profili | solo «Predefinito» e quelli fatti a mano | in più «Professionisti», «Femminile», «Dilettanti», con i valori di oggi |

Nessuna funzione tolta e nessun valore cambiato.

**Da decidere con l'analista.**
1. **Profilo dell'installazione.** Proposta: resta «Predefinito»; «Professionisti» nasce uguale e serve da punto di partenza per la taratura. L'alternativa è fare di «Professionisti» il profilo dell'installazione e lasciare «Predefinito» solo per le gare che lo hanno già.
2. **Squadre per maglia e porte del campo piccolo.** Il piano non le nomina. Proposta: stanno in Avanzate. Quando la pre-analisi ha appena finito e le porte non sono confermate, in alto compare un avviso, «Controlla squadre e porte», che apre Avanzate su quel punto.
3. **«Femminile» in automatico.** D2 non è ancora su `main`. Proposta: A4 si chiude senza collegamento, con `startingProfile` pronta e testata. Il collegamento, una riga in «Nuova gara», lo faccio subito dopo che D2 è unito, come piccola PR mia. Se preferisci, lo lascio alla corsia 2 dentro D3.

**Note di implementazione (26/12/2026).**
- Decisioni approvate: «Predefinito» resta il profilo dell'installazione; squadre per maglia e porte in Avanzate, con l'avviso «Controlla squadre e porte» in alto finché la direzione d'attacco non è confermata; `startingProfile` pronta, collegamento a «Nuova gara» dopo D2.
- `AiPanel` è diviso in tre parti (`start`, `status`, `advanced`) e `AiSettings` le dispone. `AiViews` non c'è più: «Metriche di squadra» è un interruttore e tiene la stessa chiave di prima (`trama-match.aiView`).
- In Prepara la voce porta al pannello nuovo «Regole AI» (`GaraTab` `regole`). «Apri le regole…» passa da `requestAnalisiView("rules")`.
- L'istantanea dei predefiniti (`ai/defaultsSnapshot.test.ts`) prende `DEFAULT_RULES` da `rules.ts` e `RANKING_DEFAULTS` da `patterns.ts`. Nessuno dei due file è cambiato in questo blocco.

### 14.A7 Report modificabile sull'anteprima (corsia 1, 26/12/2026)

**Obiettivo.** Si lavora sul report guardando la pagina vera: un clic su un blocco dell'anteprima apre accanto i soli campi di quel blocco. Il modulo completo resta, ma non è più la vista di base.

**Cosa c'è oggi (verificato nel codice).**
- `ReportEditor`: a sinistra l'indice delle sezioni con lo stato (`sections.ts`); al centro il modulo della sezione aperta; a destra l'anteprima vera (`PagedPreview`, pagine dalle rotte `…/preview`).
- Divisore trascinabile tra modulo e anteprima (`layout.ts`, `DEFAULT_SPLIT` 0,64 al modulo); sotto 1200 px le schede «Modifica / Anteprima»; «Nascondi anteprima».
- Il clic sull'anteprima porta già il modulo sul campo giusto (`PdfResult.marks` → `pageMap.targetOf` → `data-field`), ma il modulo intero resta aperto.
- I blocchi con un `ref` sono:
  - titoli di sezione e copertina;
  - commenti (13, `COMMENT_BLOCKS`);
  - tabella della rosa;
  - allenatore e sistema, probabile formazione, assenze;
  - moduli e ogni gara delle formazioni;
  - ogni palla inattiva;
  - note.
- Un commento vuoto non va nel PDF, quindi oggi nell'anteprima non c'è niente da cliccare.
- «Proponi i commenti vuoti con Claude» riempie tutti i commenti vuoti con una sola chiamata (`claude.summarize`, uno schema con tutti i blocchi).

**Requisiti.**

1. *Disposizione*:
   - a sinistra l'indice delle sezioni (come oggi);
   - al centro l'anteprima, la parte più larga;
   - a destra il **pannello**, che mostra il blocco scelto o la sezione.

   Divisore trascinabile tra anteprima e pannello: si ricorda, ← → con il fuoco, doppio clic per tornare all'inizio. All'inizio il pannello ha 380 px e l'anteprima il resto.
2. *Clic su un blocco* dell'anteprima: il pannello mostra i soli campi di quel blocco, con il titolo del blocco e il nome della sezione.

   | Blocco | Nel pannello |
   |---|---|
   | commento | il testo, più «Scrivi con Claude» (requisito 5) |
   | allenatore e sistema | allenatore, sistema e modulo |
   | probabile formazione | modulo e posti della probabile formazione (la tabella di oggi, che sta nei 380 px) |
   | assenze | infortunati, squalificati, dubbi |
   | una palla inattiva | quella sola voce (`Item` di `SetPieceEditor`) |
   | una gara delle formazioni | quella sola gara (modulo e giocatori, da `LineupsEditor` limitato a una gara) |
   | note | il testo |
   | titolo di sezione | lo stato della sezione, «nel PDF» e l'elenco dei suoi blocchi (un clic li apre) |
   | copertina | stagione, allenatore, colore, prossima partita |
   | tabella della rosa | vedi la domanda 2 |
3. *«Tutti i campi»*: un pulsante nel pannello apre il modulo completo della sezione, quello di oggi, nello spazio del pannello allargato. Il divisore si sposta al 64% e torna dov'era chiudendolo. Le sezioni che non sono nel PDF («Gare e dati») si aprono sempre così.
4. *Indice*: un clic su una sezione porta l'anteprima a quella sezione e apre nel pannello il titolo di sezione (requisito 2).
5. *Scrivi con Claude per un blocco*: nel pannello di un commento.
   - Con il commento vuoto lo scrive.
   - Con un testo, il pulsante dice «Riscrivi con Claude»: lo sostituisce e l'avviso offre «Annulla», che rimette il testo di prima (niente `confirm()`).
   - Il motore riceve `only: [<id>]` e chiede a Claude solo quel blocco (schema ridotto a quel campo): costa meno e non tocca gli altri commenti.
   - «Proponi i commenti vuoti con Claude» resta com'è, nella sezione 3 e in «Tutti i campi».
6. *Segnaposto*: nell'anteprima, e mai nel PDF esportato, un commento vuoto compare come riga tenue in corsivo, «Commento vuoto: clic per scriverlo», con il suo `ref`. Lo stesso vale per la probabile formazione e per le note vuote.
   - `compose.blocks(input, { placeholders: true })` li aggiunge solo per l'anteprima.
   - `report_pdf` disegna un blocco `comment` con `placeholder: true` in grigio corsivo.
   - L'export chiama `blocks(input)` come oggi.
7. *Sotto 1200 px*: le schede «Modifica / Anteprima» di oggi. Un clic su un blocco porta su «Modifica» con quel blocco; «Anteprima» torna alla pagina.
8. *Il focus resta*: mentre si scrive nel pannello, l'anteprima che si rigenera non toglie il fuoco al campo e non sposta la pagina in vista.
9. *Documenti*: `GLOSSARIO.md` («Pannello del blocco», «Tutti i campi»), `CLAUDE.md`, `PROVA_MAC.md` (prova 14i), `STATO.md`.

**Modello dati.**
- Nessun campo nuovo nel documento del report: `normalizeDoc` e `reports.normalize` non cambiano, e i report vecchi si aprono come oggi.
- In `compose`, un'opzione `placeholders` e il campo `placeholder?: true` del blocco `comment`.
- Logica pura in `report/blockPanel.ts`: da un `ref` a cosa mostra il pannello (`panelOf(ref, doc)` → tipo e campi), più l'elenco dei blocchi di una sezione. Ha i suoi test.

**API.**
- `POST /api/reports/{id}/summary` accetta `only` (elenco di id di `COMMENT_BLOCKS`, facoltativo). Senza `only` risponde come oggi; con `only` lo schema e la risposta hanno solo quei blocchi, e un id sconosciuto dà 422.
- Nessuna rotta nuova.

**Casi limite.**
- *Blocco senza dati*: il segnaposto cliccabile, se è un commento, la probabile formazione o le note. Una mappa che manca (nessun dato) non ha un blocco: si arriva alla sezione dall'indice.
- *Report vecchi*: si aprono con `normalizeDoc` come oggi; i `ref` sconosciuti non aprono niente (`targetOf` → null).
- *Anteprima che si rigenera mentre si scrive*: il pannello non perde il fuoco (requisito 8). Se il blocco cliccato sparisce dall'anteprima, ad esempio perché la sezione è stata tolta dal PDF, il pannello resta aperto sui suoi campi.
- *Blocco cliccato in una sezione tolta dal PDF*: non succede, perché non è nell'anteprima. Dall'indice il pannello mostra «nel PDF» spento.
- *Claude senza chiave o senza dati*: «Scrivi con Claude» è disattivato e spiega perché, come il pulsante di oggi.
- *Senza dati*: nessuna anteprima. Il pannello mostra «Gare e dati» con «Carica i dati», come oggi.

**Criteri di accettazione.**
- *PDF identico.* Un test fissa i blocchi dell'export su un report di prova completo: l'istantanea di `blocks(input)` è scritta prima delle modifiche e resta uguale. Un test del motore controlla che un `comment` con `placeholder` non arrivi mai da `blocks(input)` senza l'opzione.
- *Prova nello script delle schermate* sulla gara di prova:
  1. apre il report e clicca il commento della sezione 2 nell'anteprima, che è un segnaposto;
  2. scrive nel pannello e aspetta la rigenerazione: il campo ha ancora il fuoco e il testo compare nella pagina;
  3. clicca la probabile formazione e cambia un modulo;
  4. il documento salvato ha i due cambiamenti, senza mai aver aperto «Tutti i campi».
- Test di `blockPanel`, di `compose` con e senza segnaposto, della rotta `summary` con `only` (Claude finto, nessuna rete).
- Schermate a 1280 e 1440: report con un commento aperto nel pannello, con la probabile formazione, con «Tutti i campi»; 1100 px con le schede.
- Una sola azione ambra in vista (controllo di A6).
- Lint, test, build, `pytest`, `ruff`, `npm audit` verdi.

**Prima → dopo.**

| Funzione | Prima | Dopo |
|---|---|---|
| Modulo della sezione | colonna centrale, sempre aperto | «Tutti i campi» nel pannello |
| Anteprima | colonna destra | al centro, la parte più larga |
| Clic sull'anteprima | apre il modulo intero sul campo | apre i soli campi del blocco nel pannello |
| Commento vuoto | non si vede nell'anteprima | segnaposto cliccabile (solo nell'anteprima) |
| Claude | «Proponi i commenti vuoti» (tutti insieme) | uguale, più «Scrivi / Riscrivi con Claude» per un blocco |
| Divisore | tra modulo e anteprima | tra anteprima e pannello |
| Schede sotto 1200 px | «Modifica / Anteprima» | uguali |
| «Nascondi anteprima» | pulsante nell'intestazione | vedi la domanda 1 |

**Da decidere con l'analista.**
1. **«Nascondi anteprima».** Con l'anteprima al centro, nasconderla vuol dire lavorare solo sul modulo. Proposta: il pulsante diventa «Solo i campi», che apre «Tutti i campi» a tutta larghezza; non sparisce nessuna funzione. L'alternativa è toglierlo, visto che il divisore può già stringere l'anteprima.
2. **Tabella della rosa.** È larga (numero, nome, ruolo, età, piede, presenze, minuti, gol…) e non sta in 380 px. Proposta: un clic sulla rosa apre direttamente «Tutti i campi» della sezione 1, con la tabella. L'alternativa è un pannello largo solo per questo blocco.
3. **«Scrivi con Claude» per un blocco** aggiunge al motore il parametro `only` della rotta `summary` (requisito 5). Proposta: sì, perché scrivere un commento non deve toccare gli altri né costare come tutti. L'alternativa, senza toccare il motore, è la chiamata di oggi tenendo solo quel blocco: costa come scriverli tutti.

**Realizzazione (26/12/2026, ramo `claude/a7-report`).** Approvate le tre proposte. `report/blockPanel.ts` (logica pura, testata): `panelOf` dal `Target` del clic, `sectionPanel` per l'indice (copertina e «Squadra e partite» aprono «Tutti i campi»), `sectionBlocks` per l'elenco della sezione, `panelKey` (lo stesso blocco cliccato di nuovo non rifà il pannello, il testo in scrittura resta). I sotto-moduli mostrano una parte sola: `OverviewEditor part="xi" | "absences"`, `LineupsEditor only`, `SetPieceItemEditor`. Larghezza del pannello in `trama-match.report.panelWidth` (380 px all'inizio, `layout.panelWidthAt`); con «Tutti i campi» il divisore usa la quota di sempre (`DEFAULT_SPLIT` 0,64). L'anteprima tiene la pagina e l'altezza in vista quando la colonna cambia larghezza. Segnaposto: commenti vuoti, note dell'analista vuote e il rimando della probabile formazione, solo con `placeholders`; l'istantanea dei blocchi dell'export è stata scritta prima del cambiamento e non è cambiata. Trovato provando: il `Select` si chiudeva a ogni scorrimento della pagina, anche dell'anteprima accanto o del pannello che porta in vista il pulsante cliccato; ora solo se il pulsante si è mosso. Lo script delle schermate fa la prova del §14.A7 (commento della sezione 2 dal segnaposto, fuoco tenuto durante la rigenerazione, sistema della probabile formazione, documento salvato con entrambi senza aprire «Tutti i campi»).
