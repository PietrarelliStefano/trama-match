# Stato del lavoro

Il punto della situazione per chi riprende il progetto (una nuova sessione di Claude o l'analista).
`CLAUDE.md` dice com'è fatto il programma, `PROGETTAZIONE.md` perché; qui: a che punto siamo,
come si lavora con l'analista, cosa è stato tarato e con quali numeri, cosa resta aperto.
Aggiornato al **27 novembre 2026**: tienilo aggiornato alla fine di ogni blocco di lavoro.

## Come si lavora

- **L'analista** usa MatchMind per lavoro, da solo, su un Mac M1 Pro 16 GB. Scrive in italiano e va risposto in
  italiano, senza gergo tecnico superfluo; segnala i problemi guardando le clip ("37:20 propone consolidamento ma…"):
  partire sempre dal minuto e dal caso concreto.
- **Dominio (23 novembre 2026)**: la suite è su `https://tramafootball.app`; «Apri in Trama Board» apre lì (`trama_link/routes.DEFAULT_APP_URL`), un indirizzo vecchio salvato (`mind-gilt`, `trama-football.vercel.app`) si legge come il nuovo.
- **Rinomina (22 novembre 2026, `docs/RINOMINA.md`)**: il programma si chiama Trama Match anche dentro (pacchetto
  `trama_match`, `TRAMA_MATCH_*`, `Trama Match.app` con id `it.trama.match`). Sul Mac fatto il 22/11: cartella spostata
  in `~/Desktop/TramaMatch` con `scripts/sposta-cartella.py` e app rifatta. Prova finale riuscita (gare con i video, export,
  «Invia a Trama», «Apri in Trama Board»); poi tolti rimandi e letture dei nomi vecchi.
- **Sul Mac**: tutto in `~/Desktop/TramaMatch`: `Programma` (clone di GitHub), `Dati` (gare, report, modelli, log,
  `segreti.json`), `Video`. Aggiorna con `cd ~/Desktop/TramaMatch/Programma && git pull --ff-only`, poi riapre l'app (`Trama Match.app`, creata da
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

### Regole nuove tarate sui dati aperti (10 novembre 2026): DA RIMISURARE SUL VIDEO

Senza la partita di riferimento (è sul Mac), gioco fermo, tiri, cross e gioco diretto sono stati tarati sui dati aperti Metrica: partita 1 per tarare, partite 2 e 3 solo per verificare, col tracking degradato «come da video» (5 Hz, palla persa in volo e mai oltre le linee, 10% di giocatori non visti, ±1 m, salti; `scripts/eval/degrade.ts`, fissato prima di tarare in modo che le regole vecchie dessero numeri simili al video vero).

| Partite di verifica, come da video | Prima | Dopo |
|---|---|---|
| Gioco fermo vero preso (trovato sul totale della partita; vero 36%) | 47% (17%) | 86% (33%) |
| Primi 3 s dopo l'interruzione | 10% | 82% |
| Tiri trovati / precisione | 28% / 39% | 41% / 47% |
| Cross trovati / precisione | 9% / 89% | 39% / 81% |
| Gioco diretto trovato / precisione | 0 | 46% / 93% |
| Transizioni proposte / precisione | 258 / 77% | 177 / 88% |

Cosa è cambiato (ogni soglia è nelle Regole, 0 = spenta): gioco fermo anche da palla uscita (`stopOutS` 3 s) e palla ferma (`stopStillS` 5 s); tiri col volo non visto (`shotGapS`), ritrovati alla rimessa dal fondo (`shotOutS`) e di prima da vicino (`shotCloseM`); cross col volo non visto (`crossGapS`); momenti nuovi Gioco diretto / Difesa palla lunga (`direct*`). Le transizioni calano di circa un terzo: quasi tutte quelle sparite erano a palla ferma o subito dopo una ripresa; circa 6 a partita sono perdite vere.
Scartati perché non reggevano sulle partite di verifica: fermo anticipato all'ultima palla vista, tiro respinto, tempo di volo secondo la distanza, fascia del cross più larga. Restano non trovati i tiri da fuori area fuori specchio e i respinti.
**Attenzione**: la palla a gioco fermo nel simulatore è inventata; il guadagno di `stopStillS` e `shotOutS` dipende da questo. Su Frosinone–Sassuolo, coi comandi qui sopra, controllare: gioco fermo verso il 40% senza superarlo (se lo supera alzare `stopOutS`/`stopStillS`), tiri dentro una pausa non oltre 2 su 35, quanti dei tiri nuovi sono falsi (opzione `v`), cross (erano 5 su 24), i 2 fast break veri ancora tra i contropiedi. Dopo l'aggiornamento: Proposte → «Rifai le proposte».
Comandi: `engine/.venv/bin/python scripts/eval/metrica_matches.py /tmp/metrica`, poi `cd app && npx vite-node ../scripts/eval/metrica_rules.ts -- /tmp/metrica [partite=1] [modo=video] [v=cross] [regola=valore]`.

## Ordine per importanza dei tag importati (Sportscode)

Concordato con l'analista: i tag fatti a mano in Sportscode sono giusti; per ogni codice (es. tutte le «Costruzione bassa») MatchMind li ordina dal più al meno importante, importanza = ricorrenza (costanti) × efficacia. Codice in `app/src/ai/patterns.ts`, in coda Proposte → «Per importanza», con «Punti di forza / Punti deboli» e «Situazioni ricorrenti» per codice.
Parametri (tutti in `RANKING_DEFAULTS`, regolabili da Proposte → «Pesi», salvati in `Dati/classifica.json`): finestra 10 s dall'inizio della clip (o fino a palla persa / metà campo), conseguenze 10 s; efficacia 0,5 esito + 0,3 progressione (xT su scala logaritmica e velocità) + 0,2 avversari superati; esiti tiro/gol 1, area 0,8, ultimo terzo 0,6, metà campo 0,4, fallo subito 0,3 (solo dai tag), palla lunga forzata 0,2, palla tenuta dietro 0,25 (aggiunto), persa nel terzo centrale 0,1, nel proprio 0 («perdita pericolosa»); distanza 0,4 percorso + 0,4 struttura + 0,2 esito; costante = gruppo di almeno 3 clip sotto la distanza del 15% delle coppie più simili (tra 0,2 e 0,5); efficacia della costante ristretta verso la media del codice come con 3 clip medie. Gli esiti dei tag dell'analista (tiro, gol, ingresso in area, fallo, etichetta Esito) contano più della lettura AI.
**Prova su dati aperti Metrica (partita 3)**, 63 costruzioni dal basso ricavate dagli eventi (38 casa, 25 ospiti), ordine calcolato solo dal tracking: 6 e 4 costanti; efficacia contro l'esito vero degli eventi Spearman ρ = 0,65 (p < 0,001), AUC 0,89 per «arriva all'ultimo terzo»; con rumore da video (palla mancante 24%, 10% giocatori non visti, ±1 m) ρ = 0,60. Costanti con pesi ±20%: indice di Rand corretto mediano 1,0, minimo 0,67. Circa 0,5 s per 63 clip.
**Limiti**: non provato su un video vero né su un file Sportscode vero; con poche clip per codice (meno di 6–8) le costanti sono poche o nessuna; «mediano tra i centrali» è dedotto (prima linea a 3 centrale con una squadra che difende a 4), non dall'identità del giocatore; il fallo subito si legge solo dai tag; la marcatura sulle palle inattive è un indizio non verificato. Da fare: provarlo con l'analista sulla prima gara importata.
**Aggiunte del 10 novembre**: «Questa gara / Ultime gare della squadra» (fino a 4 altre gare con la stessa squadra: contano per costanti, ricorrenza «in N partite su M» ed efficacia; in elenco solo le proposte di questa gara); costanti per corner, punizioni e rimesse (lato e zona della battuta, giocatori in area e al limite, marcatura, primo contatto, seconda palla; efficacia tiro entro 8 s 1, primo contatto 0,6, seconda palla 0,4, respinta 0,1, contropiede subito 0); finestra «Pesi dell'importanza»; «Usa le mie scelte (sperimentale)», spento di base: regressione logistica sulle clip segnalate chiave/staff o montate, servono 30 scelte, mai provato su scelte vere; in coda le importate mostrano «n. 1, n. 2…» e l'efficacia a parte, e le azioni a soglia riguardano solo le proposte AI. Su 3 partite Metrica (272 clip): efficacia contro esito vero ρ 0,71, AUC 0,90 (con rumore 0,68 / 0,87); 39 costanti, 37 in almeno 2 partite; corner: primo contatto giusto 19 su 26, tiri 5 su 7. Limiti: le squadre Metrica sono anonime («casa» trattata come la stessa squadra: prova il metodo, non una squadra vera); con più gare le costanti sono meno stabili (indice di Rand minimo 0,41 con la soglia a ×0,8); sulle punizioni i tiri diretti non si leggono. Strumento: `scripts/eval/patterns.ts -- <cartella> [quota] [rumore] [v]`.

## Formazioni in Analisi

Riquadro sotto la pulsantiera, accanto alla timeline (stessa altezza): le due squadre su un campo solo, ognuna nella metà che difende in quel momento, con numero e cognome. La pulsantiera scorre nella parte sopra; con un tag aperto l'inspector prende tutta la colonna e il riquadro si nasconde.
Posizioni ESPN in `player.pos` (migrazione v9), modulo in `project.home_formation` / `away_formation` (v10). Le gare importate prima si completano da sole all'apertura di Analisi (`POST /espn/formations`, una volta sola, senza toccare numeri, ruoli o titolari; senza Internet e senza cache restano i ruoli).
Attenzione alle sigle ESPN: nel 4-2-3-1 i due mediani sono `LM`/`RM`, nel 3-4-2-1 i due trequartisti sono `CF-L`/`CF-R` e la punta `F`. Le linee vengono dalla profondità della posizione, tagliata secondo i numeri del modulo.
Cambio campo col tempo come la vista dall'alto (`flipFrom`); «attacca a destra» del pannello AI lo blocca. Senza pre-analisi: casa a destra nel 1° tempo.
Controllato su Frosinone–Sassuolo (copia dei dati), 1° e 2° tempo, con finestre da 1180×720 a 1728×1050. 
Cambi: al minuto del cambio il subentrato prende il pallino di chi esce, con l'icona ⇄; passando sopra si vedono minuto e giocatore uscito. Tornando indietro nel video il cambio si annulla. Il modulo mostrato resta quello iniziale; le espulsioni non tolgono il pallino.

### Fonti per formazioni e cambi (prova su Frosinone–Sassuolo, 4 novembre 2026)

| Fonte | Accesso | Moduli Frosinone / Sassuolo | Posizioni | Cambi |
|---|---|---|---|---|
| ESPN (in uso) | senza chiave, non ufficiale | 4-2-3-1 / 4-2-3-1 | sigla (`CD-L`, `AM-R`…) | minuto e secondi dal calcio d'inizio |
| FotMob | senza chiave, non ufficiale | 4-2-3-1 / 4-2-3-1 | coordinate del posto in campo | minuto; in più tiri con xG e statistiche per giocatore |
| Understat (in uso, riserva) | senza chiave | nessun modulo; ruoli coerenti col 4-2-3-1 | ruolo (`DMC`, `AMR`…) | minuti giocati |
| Tuttosport | pagina web | 4-2-3-1 / 4-3-3 | solo testo | cronaca, un cambio con 1' di scarto |
| Fantacalcio | pagina web | 4-2-3-1 / 3-4-3 | linee | minuto |
| WhoScored, SofaScore, FBref, Oddschecker | rispondono 403: non aggirare | non provati | | |
| API-Football, football-data.org | serve una chiave | non provati | | |

Nessuna fonte provata dà i cambi di modulo durante la gara. Regola concordata con l'analista: dati scaricati una volta per gara e salvati, mai interrogare tutte le fonti a ogni apertura.

**Decisione: FotMob è la seconda fonte** (`opendata/fotmob.py`, migrazione v11). All'apertura di Analisi, se la gara ha la data e non è ancora stata cercata: elenco del giorno (i giorni vicini solo se quel giorno non c'è) più la partita, poi `project.fotmob_event` non fa più cercare (`none` = non trovata; un errore di rete invece riprova alla prossima apertura). Importare di nuovo le rose azzera la ricerca, ma rilegge la copia salvata.
Ordine per lo schieramento: posti FotMob (`player.slot_x/slot_y`, solo con tutti gli undici e il modulo di FotMob) → posizione ESPN → ruolo. Se le fonti danno moduli diversi (`project.formation_sources`) compare ⚠ con la scelta, e il modulo scelto resta salvato. Parte da FotMob, perché ha i posti.
I cambi restano quelli ESPN (hanno i secondi); senza partita ESPN arrivano da FotMob (solo il minuto: il cambio scatta all'inizio di quel minuto). Tiri con xG e statistiche per giocatore di FotMob non sono ancora usati.
Nota su Frosinone–Sassuolo: 22 titolari su 22 abbinati, moduli uguali tra ESPN e FotMob. Il disaccordo è stato provato solo simulandolo su una copia. FotMob non è ufficiale: se cambia formato, la gara resta su ESPN e ruoli.

## Grafiche da Team Studio

Modello: il video `Team Studio Lazio FNP.mp4`. Fatto: banner sulle clip con logo e cartello titolo con stemma, con colori e logo della squadra personalizzabili (`theme.ts`). Cartello formazione fatto il 10 novembre (pulsante «Formazione»): logo, modulo, undici sul campo e panchina, precompilato dalla rosa e poi indipendente (istantanea: non segue la rosa né il cambio squadra del tema, si aggiorna con «Rileggi dalla rosa»); modulo, numeri, cognomi, scambi e pallini trascinabili. Controllato con una rosa inserita a mano (senza ESPN/FotMob veri) nel browser di prova, export 1080p compreso; non visto nella finestra del Mac. Limiti: l'allenatore si scrive a mano; lo scambio si fa dal menu, non trascinando un pallino sull'altro; al cambio di modulo i posti messi a mano si perdono.

FootyLogos (footylogos.com, proposto dall'analista): SVG e PNG di buona qualità e codici colore, ma senza API; la sua pagina sui diritti dice che scaricare un file non dà il permesso di usare il marchio e chiede di citare la fonte. Per questo non è integrato in automatico: un logo scaricato a mano si carica con «Logo» nell'editor.

## Editor e Barbis Clone

L'editor ha ora le funzioni di montaggio e disegno di Barbis Clone (`~/Desktop/BarbisClone`, elenco in `CLAUDE.md`).
"Segui il giocatore" misurato su Frosinone–Sassuolo (24 tratti da 6 s, confronto con le tracce AI): tracker MIL a piena
risoluzione entro 50 px a fine tratto nel 75% dei casi (circa 13 s per punto); a metà risoluzione 54–62% e non più veloce;
un algoritmo su misura con confronto di sagome si è fermato al 46% ed è stato scartato. CSRT, usato da Barbis, non c'è nel
pacchetto OpenCV del motore. Se c'è la pre-analisi si usano le sue tracce (immediate): non sono misurate contro un riferimento
indipendente, solo controllate a occhio su una clip.

Disegni sotto i giocatori: controllati a occhio su fotogrammi veri (maglie gialle e verdi, arbitro, anche su una clip esterna), non misurati. Limiti noti: chi la pre-analisi non vede finisce sotto il disegno, e nei box una linea bianca o un'ombra forte può restare davanti.

Disegni sul campo in 3D, misure su Frosinone–Sassuolo: la calibrazione della pre-analisi combacia con le linee in circa 11 inquadrature su 12 (a occhio); quelle sbagliate hanno punteggio di allineamento vicino a 0,1 contro circa 0,4 delle buone, per questo `ground.py` le ricontrolla (circa 2–4 s per 10–13 s di clip). Tremolio di un punto fermo sul campo: mediana 1 px a 1080p, 0,4 px dopo la levigatura (95° percentile 6,7 → 2,3 px).

Masking dei giocatori, provato su fotogrammi veri. I pezzi di linee bianche dentro i box dei giocatori sono tolti usando le linee del campo proiettate con la calibrazione (circa 8 ms a fotogramma a 1080p). Scartata l'apertura morfologica con la componente centrale: toglie le linee ma anche gambe e giocatori interi. Limiti che restano: chi la pre-analisi non vede (soprattutto a bordo campo) finisce sotto; le ombre sotto i piedi restano davanti al disegno; se la calibrazione è spostata di oltre 10 px resta un pezzo di linea. Possibile passo successivo: un modello AI di ritaglio, non provato.

## Chroma key del campo nell'editor

Limitato dopo il confronto su Frosinone–Sassuolo, perché sul video risultava peggio di prima. Pixel della maschera che cambiano da un fotogramma all'altro (mediana su 5 tratti da 1 s): solo riquadri 5.700, chroma key libero 16.300, limitato 9.000. Scartato il bordo campo ricavato dal colore, anche ricostruito: invadeva i cartelloni verdi; con 3 m di margine il perimetro calibrato saliva sui cartelloni bassi, quindi 1,5 m.

Oggi: fuori dal campo il disegno non si vede; dentro il campo il key lascia davanti solo pezzi con la forma di una persona, e dentro i riquadri della pre-analisi non decide (`vision/pitchkey.py`, `editor/pitchKey.ts`). Funziona anche senza pre-analisi e sulle clip esterne, dove il campo viene dal colore del prato.
Per riconoscere una immagine che non è un campo si usa la larghezza della banda di tinte che contiene il 70% del verde: al massimo 28 su partite vere, 60 o più su una immagine di prova. Una prima soglia sulla banda del 90% scartava 18 fotogrammi veri su 24: misurare sempre su partite intere.
Misure fatte sulla versione libera, non ripetute su quella limitata: anteprima uguale al motore per il 98–100% sul campo e l'85–95% su ciò che ci sta sopra (5 fotogrammi); circa 25 ms a fotogramma nell'export, circa 60 ms nell'anteprima.

### Sagome dei giocatori

Modello `yolo11s-seg` (`Dati/models/segment.onnx`, 40 MB, AGPL-3.0: per uso personale va bene, da rivedere se MatchMind venisse distribuito), installato da `scripts/install-ai.sh`, che ora scarica solo i modelli che mancano. Se manca, tutto funziona con le regole sul colore.
`vision/playershape.py` lo esegue su un ritaglio attorno a ogni persona (circa 13 ms a ritaglio, 300 ms con tutti i 23 giocatori di un fotogramma); `vision/frontmask.py` unisce sagome, key e regola del colore. Trovato il giocatore in 13–21 box su 22–25, sugli altri resta la regola del colore; con un box sfasato di qualche fotogramma regge meglio del colore, che taglia il corpo a metà. Il contorno del modello è largo: sul bordo si toglie ciò che è troppo vicino al colore del prato, all'interno no, o una maglia color prato si svuoterebbe.
Costo nell'export, con il disegno su tutta l'immagine (caso peggiore): 2 s di clip in circa 22 s, contro 3,7 s senza modello. Si lavora solo sui giocatori toccati dal disegno, quindi con disegni piccoli costa meno, ma questo non è stato misurato. Senza pre-analisi il modello gira su ciò che trova il key (2 s in 15–21 s).
Anteprima: in riproduzione regole veloci; a video fermo arriva dal motore la maschera precisa (`GET /videos/{id}/front-mask`), la stessa logica dell'export. Controllato che la richiesta parta e riesca; il risultato a schermo è stato guardato solo a campo largo.

## Regole delle fasi (impostazioni)

Le regole con cui l'AI decide le fasi sono impostazioni dell'app: Analisi → Proposte → **Regole**. Un file per installazione (`Dati/fasi.json`, solo ciò che la squadra ha cambiato rispetto ai predefiniti; vuoto = predefiniti), quindi ogni staff ha le sue. Codice: `app/src/ai/rules.ts` (valori, limiti, controllo), `PhaseRulesDialog.tsx` (finestra con schema del campo e anteprima su questa gara, calcolata in un worker), `GET/PUT /api/settings/phases`. «Salva e rifai le proposte» applica subito; cambiare le regole non rifà la pre-analisi. Da riga di comando: `cd app && npx vite-node ../scripts/eval/phases.ts -- <analisi.json.gz> <inizio 2° tempo> 0=away,1=home,home=left lineLowM=30 …`.

**Cosa è cambiato nelle proposte**: il blocco di chi difende non si legge più dalla zona della palla ma dall'altezza della linea (media dei 4 giocatori di movimento più arretrati, mediana sulla fase); pressing alto = linea alta e almeno `pressPlayers` avversari nei primi `pressZoneM` m del campo di chi ha palla; con la linea alta e senza pressione è blocco medio. Se si vedono meno di 6 giocatori la fase torna a dipendere dalla zona della palla, e la motivazione lo dice. In costruzione bassa e sviluppo medio la proposta porta anche «Pressione avversaria» (libera / contrastata), da avversari entro `pressureM` m dalla palla.

**Predefiniti, provvisori**: blocco basso sotto 28 m, medio 28–45, alto da 45; pressing alto con 3 giocatori nei primi 40 m; zone della palla 35 / 70 m; il resto come prima. Scelti sui dati liberi (Metrica: 25° e 75° percentile della linea a 28 e 45 m) e controllati su Frosinone–Sassuolo: 36 blocchi bassi, 37 medi, 29 pressing alto (prima 40 / 44 / 17 sulle 101 proposte di possesso, con la regola sulla zona della palla). Non si sa ancora quale dei due sia più giusto: serve la revisione dell'analista in coda («Qualità AI»). Anteprima e proposte dell'intera partita: circa 3 s.

**Profili e regole per gara** (14 novembre): profili con nome in `Dati/fasi.json` (versione 2; il vecchio file diventa «Predefinito»), un profilo predefinito per le gare nuove, valori «solo per questa gara» salvati nella gara (migrazione v12), esportazione e importazione del profilo in .json (con avvisi su chiavi sconosciute e valori fuori dai limiti), oppure «Salva in una cartella…». Da provare sul Mac lo scaricamento e il campo file nella finestra WKWebView. Gioco diretto e difesa su palla lunga ora sono proposti (vedi «Regole nuove tarate sui dati aperti»).

**Errore che conta di più** (prova sui dati liberi Metrica, non sul video): una linea sbagliata di 3 m cambia fascia al 14% delle finestre, di 6 m al 29%; giocatori non rilevati 20%: 11%; rumore e salti quasi nulla. Quindi per le fasi di squadra conta soprattutto che la calibrazione sia giusta in metri.

## Menu del Mac

Barra dei menu nativa nella finestra dell'app (non nel browser): **File** (Nuova gara ⌘N, Tutte le gare, Esporta i tag, Export del montaggio), **Vai** (Gara, Analisi, Editor, Export, Report: ⌘1…⌘5), **Analisi** (Rifai le proposte AI, Regole delle proposte, Cambia squadra analizzata, Personalizza la pulsantiera), **Aiuto** (Scorciatoie da tastiera, Mostra la cartella dei dati, Mostra il registro); più Modifica e Vista di pywebview, in italiano.
Come funziona: il motore costruisce il menu (`matchmind/menus.py`) e ogni voce fa eseguire alla pagina un comando (`window.matchmind.command("<id>")`, `app/src/lib/commands.ts`). La pagina che possiede il comando lo registra finché è aperta (`useCommands`); un comando di Analisi dato da un'altra pagina porta prima lì e parte quando la pagina è pronta; se non può partire compare un messaggio in basso («Apri prima una gara.»). Gli id dei comandi sono in due posti (`COMMANDS` in Python e in TypeScript): un test li confronta.
pywebview non offre scorciatoie né voci disattivabili: `install_shortcuts` aggiunge le scorciatoie alle voci e mette File dopo il menu dell'app, avvolgendo due metodi privati di pywebview 6.2 (se non ci sono, il menu resta com'è, senza scorciatoie). Le voci non si grigiano quando il comando non è disponibile: dicono perché.
Controllato sulla finestra vera, scegliendo le voci come farebbe un clic e premendo ⌘3 sul menu: navigazione tra le pagine, finestre Regole, Scorciatoie e Nuova gara, messaggio senza gara aperta. Non visto a occhio sulla barra: nel controllo il nome dell'app era «Python», in MatchMind.app diventa «MatchMind».

## Sfarfallio della maschera in anteprima (controllo del 4 novembre 2026)

Segnalato dopo gli ultimi commit sull'editor. **Export**: misurato su due clip di Frosinone–Sassuolo, 60 fotogrammi ciascuna, ogni versione dei commit sul masking (pixel della maschera che cambiano da un fotogramma all'altro, e «blip», cioè pixel che cambiano e tornano com'erano): con il key libero (e18b59f) 4.743 cambiati / 1.288 blip sulla prima clip, 2.384 / 634 sulla seconda; con il key limitato 2.883 / 801 e 1.089 / 200; oggi 3.978 / 777 e 1.365 / 202 (i cambiamenti in più sono le sagome, che coprono tutto il corpo: i blip sono pari ai soli riquadri, 830 / 183). Nessun peggioramento dell'export.
**Anteprima**: tre difetti veri, corretti in `PlayerMasker`: (1) la maschera si rifaceva a ogni ridisegno della pagina (circa 60 volte al secondo, per un video a 25), con i riquadri interpolati sull'orologio del video, quindi più volte per lo stesso fotogramma e con i bordi che variavano di qualche decina di pixel tra un ricalcolo e l'altro; ora una volta per fotogramma mostrato (`requestVideoFrameCallback`, `presentedTime`), circa 23 al secondo; (2) al play restava per circa 0,2–0,4 s il key della pausa, con le persone, finché non rispondeva il worker: ora il key è tenuto in due versioni, bordo e completo, fatte da una sola esecuzione, e al play compare subito il solo bordo dello stesso fotogramma; (3) a video fermo la maschera precisa veniva ridisegnata a ogni ridisegno (circa 120 volte al secondo): ora una volta.
Provato nell'app con una copia dei dati, contando le operazioni sulle maschere. Non bastava (segnalato dall'analista). La causa successiva:
**orologio dei disegni contro fotogramma mostrato.** Durante la riproduzione l'orologio della sequenza seguiva `video.currentTime`, che scorre in modo continuo mentre l'immagine cambia 25 volte al secondo: misurato nell'anteprima, `currentTime` meno il tempo del fotogramma davvero presentato (`requestVideoFrameCallback`) oscilla da −23 a +28 ms. Tutto ciò che si piazza con quell'orologio (anelli e zone agganciati ai giocatori, la maschera) trema rispetto all'immagine a ogni fotogramma, di circa un fotogramma di movimento. Ora l'orologio segue il tempo del fotogramma presentato (`editor/videoFrames.ts`: `presentedTimeOf`, `clockFromVideo`), per i disegni e per la maschera; senza `requestVideoFrameCallback` resta `currentTime`. Verificato con test e con la misura dello scarto; **non visto dopo la correzione in tempo reale** (il browser dell'app era nascosto). Non bastava ancora: restava attorno al giocatore che si sposta con una grafica intorno. Le ultime due cause:
**Video e disegno erano due livelli separati.** Il `<video>` e il canvas sono mostrati dal browser ciascuno coi suoi tempi: una maschera fatta per un fotogramma sopra quello successivo lascia una striscia di disegno sul giocatore in corsa. Quando c'è una grafica sotto i giocatori (e non in dissolvenza) l'immagine viene disegnata nel canvas stesso (`Viewer.draw`), così immagine, maschera e disegno sono sempre dello stesso fotogramma. Verificato che il canvas diventa opaco al 100% in pausa e in riproduzione; l'effetto a occhio non è verificabile da qui.
**Il punto seguito cambiava direzione a ogni fotogramma chiave**, perché viene da un riquadro 5 volte al secondo che si scuote col passo. `graphics.interpolate` ora media il percorso su ±0,3 s, senza ritardo perché simmetrico, ed esatto agli estremi della traccia e sui punti messi a mano (`Keyframe.hand`, da `setKeyframe`). Sulle 20 tracce vere: scatto da un fotogramma all'altro al 99° percentile da 4,1 a 1,2 px; scarto dal percorso originale mediana 0,5 px, 95° percentile 3 px, massimo 18 px.
Notato e non spiegato: nel browser di prova, 2,3–3,3 s dopo il play, un fotogramma da circa 1 s, ripetuto nello stesso punto; non so se succeda anche sul Mac o prima di queste modifiche. **Dopo queste due l'analista dice «meglio»**: migliorato, non dichiarato sparito. Se torna, chiedere cosa trema (il disegno intero, i bordi attorno al corpo, il bordo del campo) e il minuto della clip.
Poi l'analista segnala: l'editor ogni tanto si blocca; grafiche a cavallo del bordo del campo si perdono (accettato); con le grafiche bianche resta un po' di sfarfallio attorno ai giocatori. Interventi, non verificati a occhio dal vivo (nel browser di prova la riproduzione è rallentata a meno di un fotogramma al secondo quando la finestra non è in primo piano, quindi il blocco non è riproducibile qui):
- **Blocco, tre cause possibili corrette**: il key a video fermo girava sulla pagina (circa 80 ms a fotogramma, misurati, a ogni passo mentre si scorre), ora sempre nel worker; l'orologio continuava a correre mentre il video cercava o caricava, quindi il video restava indietro e cercava di nuovo, ora l'orologio aspetta fino a 3 s (`videoFrames.holdClock`); le maschere precise si accumulavano nel motore, ora una alla volta e dopo 0,35 s di fermo. La maschera veloce costa 7,5 ms a fotogramma con 24 giocatori: non è lei.
- **Bordi attorno al giocatore** (regola del colore, sia anteprima sia ripiego dell'export): chi era giocatore nel fotogramma prima resta tale fino a distanza 35 invece di 55, i puntini isolati si tolgono, in anteprima i bordi sono ammorbiditi come nell'export. Pixel che lampeggiano su 3 clip da 2 s: 1.483 → 1.017, 245 → 106, 455 → 233; la maschera copre circa il 12% in più, sugli arti. Con le sagome (a video fermo ed export) i lampeggi non cambiano: 775 e 203 contro 777 e 202.

Poi l'analista precisa (5 novembre 2026): lo sfarfallio pesante è soprattutto col **cono di luce**, con bianco e nero sempre, con gli altri colori secondo la maglia. La maschera non dipende dal colore della grafica: il colore cambia solo quanto se ne vedono gli errori. Causa: il fascio, alto e chiaro, veniva ritagliato lungo tutta la sagoma, mentre un anello tocca solo i piedi. Ora (`graphics.drawLight`), per i disegni sotto i giocatori, la pozza di luce e il contorno restano a terra, e il fascio sta davanti al giocatore senza maschera, più tenue (60%), in anteprima e in export. Vale anche per «Faro 3D». Il giocatore resta velato: da rivedere a occhio se è troppo. Tremolio della parte dovuta alla maschera, simulato con la regola del colore su 3 clip da 2 s con cono fermo: 24 → 6, 66 → 7, 20 → 4. Non visto in movimento nell'app.
Misurato anche nella finestra vera dell'app (WKWebView, video 1080p, 10–22 s): il fotogramma disegnato e `requestVideoFrameCallback` coincidono (1 differenza su 100, all'avvio), due `drawImage` di fila danno lo stesso fotogramma; con lettura 1280×720 più disegno a tutto schermo 60 ridisegni al secondo, 16 ms al 95° percentile. Quindi immagine e maschera non sono fuori sincronia, e non è un problema di velocità della maschera. Resta da capire una pausa di 1,7 s vista in una prova: può essere il primo disegno dal video (circa 1 s con finestra coperta), possibile causa dei blocchi, non confermata.

**Anelli, dischi e base del faretto** (5 novembre 2026): la maschera ora viene fusa col fotogramma prima, spostata di quanto si è mosso il giocatore (`playermask.steadied`, `playerMask.steadyMask`, anteprima ed export): ciò che diventa giocatore entra all'80%, ciò che smette scende del 25% a fotogramma. Tremolio su un anello bianco che segue il giocatore (4 clip da 2 s, 38 giocatori): regola del colore 17,4 → 12,2, sagome 20,5 → 12,9. Provato e scartato perché non conta: sfocare l'immagine (−4/−9%), colore del prato mediato nel tempo (0), maschera a bordo graduato (0), togliere le ombre (−5%, e rischia di bucare le gambe in maglia verde). La fusione uguale in salita e discesa toglieva di più (−43%) ma lasciava 500–1.700 pixel di giocatore coperti dal disegno a fotogramma; così sono 50–140. Quello che resta è in buona parte il movimento vero degli arti, non stimato a parte. Non visto in movimento: nel browser di prova la riproduzione è rallentata.

## Consolidamento (5 novembre 2026)

Revisione completa del codice (motore, interfaccia, grafica con l'app avviata), rapporto in `docs/CONSOLIDAMENTO.md`, poi correzioni con un test per ogni difetto. Test: interfaccia da 243 a 284, motore da 118 a 176.
Corretti fra gli altri: lavori bloccati per sempre da ffmpeg su video con errori; processo che restava vivo dopo la chiusura; export schiacciati con pixel non quadrati; audio che scivolava con le dissolvenze; file a metà e cartelle di lavoro lasciate dagli export falliti; migrazioni non atomiche; heat map del report sul 2° tempo; note di report e tag perse; ultima modifica del montaggio persa o sequenza sbagliata in Export; nomi con ć, ğ, ł nel PDF; 1,6 GB sprecati per i replay; proposte AI da 8 s a 0,4 s (stessi risultati). Grafica: report e pulsantiera usabili a 1180×720, contrasto (blu `#2f6fe0`, bordi, testi), focus visibile, finestre con focus trattenuto, Gare con ricerca e ordinamento, editor con colonne adattabili e testi in italiano.
**Non visto sul Mac**: tutto è provato con test e nel browser di prova (Chromium), non nella finestra WKWebView. Da controllare: chiusura dell'app durante un'analisi (deve riprendere alla riapertura), export con dissolvenze, PDF con nomi slavi o turchi.
Le gare importate prima tengono nel DB le dimensioni dei video senza SAR: solo per i video anamorfici (HDV, TV SD) conviene reinserire il video.

## Report sul modello dell'analista (14 novembre 2026)

L'analista ha mandato un suo report (Roma, 15 pagine) e ha deciso di sostituire il report da 3 pagine con quel modello. Ora: copertina, intestazione della prossima partita su ogni pagina, 1 Rosa e statistiche, 2 Team overview, 3 Analisi dati, 4 Formazioni schierate per gara, 5 Palle inattive; tutto modificabile nell'editor. Provato dall'interfaccia su Roma–Sassuolo (dati ESPN veri, 15 pagine) e sulla partita Metrica (9 pagine).
Manca rispetto al modello, perché non è nei dati gratuiti o perché dal video i giocatori non si riconoscono: expected threat e classifiche per giocatore, uno-due, passaggi chiave, xA da palla inattiva, rete di passaggi, foto dell'allenatore; battitori «1 o 2» e barriera/schermo si scrivono a mano.
**Da verificare**: FotMob da qui risponde 403, quindi piede e allenatore non sono provati dal vero (sul Mac dovrebbe funzionare; se no, si scrivono a mano); le posizioni FP/FNP della sezione 4 sono state provate solo su una pre-analisi sintetica e su Metrica (squadre anonime): vanno guardate su una gara vera con pre-analisi; alcune sigle di nazionalità ESPN sono strane (Serbia = «SBA»), si correggono nella cella.

## Analisi di UI/UX e dell'algoritmo (15 novembre 2026)

Revisione completa senza modifiche al programma: `docs/ANALISI_UX_ALGORITMO.md` (problemi dell'interfaccia con priorità, miglioramenti della visione e della logica a valle con i guadagni misurati sui dati Metrica, difetti con file e riga, ordine consigliato, cosa serve dal Mac). I prototipi delle misure sono in `scripts/eval/prototipi/` (non fanno parte dell'app). 
**Primo blocco applicato il 15–16 novembre** (commit `274bc47` e successivo):
- Interfaccia: pulsantiera compatta (tutti i 47 codici visibili senza scorrere anche a 1180×720, palle inattive ed eventi a coppie «tasto / ⇧tasto»), formazioni richiudibili, segnale di registrazione sul video (`RecordingBadge`), avviso unico con Annulla (`lib/notify.ts`), conferma sulle accettazioni in blocco, coda Proposte fissa e virtualizzata con la motivazione dell'importanza su tre righe, modifiche non salvate in Regole/Pesi/Pulsantiera (`useCloseGuard`), ↑/↓ negli Eventi, scorciatoie corrette e «?». Editor: disegno sul fermo per tutta la durata, «Cartello ▾» (Titolo / vuoto / Formazione), tasti e blocco degli strumenti (`editor/shortcuts.ts`), cursori e maniglie, selezione multipla nel Bin, «montaggio» al posto di «sequenza».
- Logica (Metrica: partita 1 per tarare, 2+3 verifica, come da video): velocità con retta su ±1 s (errore 0,54 → 0,26 m/s; gioco fermo preso 86 → 93%, primi 3 s 82 → 88%); ingressi in area a cavallo dei buchi `entryGapS` 2,5 s (trovati 48 → 64%); niente tiro se chi difende ha la palla da `shotHolderS` 3 s (giusti 47 → 55%, trovati 41 → 38%); fasi «al limite» entro `edgeMarginM` 3 m (lì l'etichetta cambia nel 48% dei casi con ±3 m di calibrazione, contro il 5% del resto; scartato lo stesso segno sulla zona della palla); palle inattive: giocatori contati al posto delle tracce (difensori in area +1,07 → −0,02); regole della gara nella classifica; confronto con ESPN uno a uno (`quality.matchPairs`: i numeri dei tiri scenderanno un po'). Impronte di `proposals.perf.test.ts` cambiate di proposito (322 / `59aea3f8`).
- Report: arrivo dei cross (errore mediano 17,8 → 2,0 m), nomi sulle posizioni medie solo dove stabili (purezza 68 → 93%, ma **con tracce spezzate come da video restano 2 nomi su 120: sul video vero le formazioni usciranno quasi solo coi ruoli**; soglia `NAME_STABLE_SHORT` 0,9, abbassabile a 0,85 con purezza 83%), modulo ricavato da una lista di moduli noti, regole della gara, memoria 384 → 129 MB su 3 gare, somme delle palle inattive; PDF da 15 a 9 pagine sullo stesso report (titoli mai soli, mappe grandi, due gare per pagina senza pre-analisi, intestazione a due bande coi colori delle squadre, «→» nei cambi).
- **Da rimisurare su Frosinone–Sassuolo** dopo «Rifai le proposte»: gioco fermo verso il 40% senza superarlo e tiri dentro una pausa non oltre 2 su 35 (se sale troppo alzare `stopMinS`: la velocità misurata ora è più bassa di circa 0,3 m/s); quanti dei 15 tiri giusti restano col filtro (se ne perde più di 1–2, `shotHolderS=0` nelle regole della gara); ingressi in area (erano 40) e quanti dei nuovi sono veri; quota di fasi «al limite»; giocatori in area sui corner contro il fermo immagine. Strumenti nuovi: `scripts/eval/speed_eval.ts`, `poss_eval.ts`, `events_diag.ts`, `phase_edge.ts`, `report.ts` (vogliono `NODE_OPTIONS=--max-old-space-size=6000`).
- Non visto nella finestra del Mac. Restano il secondo e il terzo blocco del documento.

## XML vero di Sportscode e secondo blocco (16–17 novembre 2026)

**File vero dell'analista** (Verona–Parma, squadra analizzata Parma; il file NON è nel repo per i cognomi dei ragazzi, i test usano `engine/tests/fixtures/sportscode_labels.xml` con nomi inventati). La struttura è diversa da quella immaginata: due sole righe, «Possesso» e «NonPossesso», e la fase nelle etichette senza gruppo, insieme a cognomi ed esiti. L'importazione ora abbina **per etichetta** (fase / giocatore / esito / nota), salvata in `Dati/sportscode.json`. Decisioni dell'analista: «Costruzione alta» → Sviluppo medio; «Prima Pressione» → Pressione sul rinvio e «Pressione» → Pressing alto (sono diverse); «DifesaReparto» → Blocco medio; «Transizione+/-» → codici generici nuovi `transizione_pos` / `transizione_neg` (senza tasto), con la **sottofase decisa dal tracking** (`ai/refineTransitions.ts`: contropiede / consolidamento; riaggressione / ripiegamento / temporeggiamento; il ripiegamento scatta con baricentro arretrato di 5 m in 5 s, soglia scelta sui dati Metrica e da verificare). «GolFatto»/«GolSubito» → esito «Gol» (aggiunto ⌥6 agli esiti delle fasi). Risultato: 75 clip su 75, 14 giocatori aggiunti alla rosa. **20 novembre, decisione A dell'analista**: «Sviluppo» entra come codice generico e la sottofase (Sviluppo medio / alto) la suggerisce il tracking da dove sta la palla, come per le transizioni; sul file vero ora sono 11 Sviluppo medio («Costruzione alta») + 11 Sviluppo generico. Il filtro delle proposte AI resta com'è (sulla visibilità, non sulla correttezza). Restano da confermare: «AttaccoPorta», «Rifinitura», «Occ Parma/Avversario» (trattate come esito «tiro»). **Manca la pre-analisi del video di Verona–Parma**: senza, l'ordine per importanza viene dai soli esiti dei tag e le transizioni restano generiche.

**Logica** (Metrica: tarata sulla 1, verificata su 2 e 3 come da video): possesso probabilistico `possessionReachM` 2,5 m (squadra giusta 87 → 91% del tempo; recuperi giusti 76 → 86%; unica regressione: ingressi in area trovati 64 → 62%; 0 = regola dei due tocchi); punteggio di tiri e cross come probabilità di essere giusti (`ai/eventScore.ts`, tarato con `scripts/eval/score_fit.ts`: tiri ≥ 70% giusti al 77% contro 55% del totale; per ingressi, gioco diretto e transizioni nessun ingresso regge sulla verifica: quota fissa uguale per tutte); `minScore` sugli eventi filtra ancora sulla visibilità (decisione aperta); situazioni ricorrenti senza esito nella distanza e solo se più strette del caso (`openingS` 4 s, `patternChance` 0,05, `minCodeClips` 8): su tre partite da 33 a 7 costanti, ~0 su dati rimescolati. **Risultato scomodo**: come inizia una costruzione dice quasi nulla di come finisce; l'ordine poggia sull'efficacia della singola clip. Sul file vero (4–22 clip per codice) ci si aspetta quasi sempre «poche clip» o «nessuna situazione si ripete»: le costanti servono su più partite. `passes(ctx)` legge i passaggi (60% trovati e 72% giusti da video): solo strumento. Impronte: 320 / `b85f4f14`.

**Visione** (opzioni in `Dati/visione.json`, elenco in `vision/options.py`). Accese perché reggono in simulazione: posizioni levigate (`o[7]` levigata, `o[9]` grezza; errore 1,33 → 1,0 m; distanza percorsa 3,2× → 1,03×), colore di maglia nel tracker (`track_team_weight` 0,4: squadra sbagliata 11–14% → 2–4%; con peso 1,0 peggiora), traccia divisa sul cambio di maglia, pallone stimato nei buchi ≤ 1 s (`ball_est`). Più veloce a pari risultato: adattamento alle linee con derivate esatte (≈2×), parte non neurale da ~100 a ~65 ms a campione. Spente, da provare sul Mac: `detect_tiles`/`detect_height` (1080p), `ball_fps`, `ball_tiles_after_reject`, `track_kalman` (in simulazione peggiora la squadra), `detect_low_conf`, `calib_check_neighbours`, `calib_smooth`, `team_l_weight`. **Rischio**: le regole delle proposte non sono state rimisurate sulle posizioni levigate (si spegne con `"smooth_positions": false`); maglie a righe da guardare sul video (`"track_team_weight": 0`). Il file dell'analisi cresce del 36%.

**Da lanciare sul Mac** (con `engine/.venv/bin/python`, mandando ciò che stampano):
1. `scripts/eval/diagnose.py <gara>/cache/analysis/<video>.json.gz` (non rianalizza);
2. `scripts/eval/bench_models.py` (tempi dei modelli con CPU e CoreML);
3. `scripts/eval/compare_options.py <video> inizio=600 durata=600` (un tratto di 10 minuti con ogni opzione);
4. `scripts/eval/golden_frames.py <Dati/progetti/<gara>>` (≈200 fotogrammi da correggere in CVAT), poi `golden_score.py`;
5. `scripts/eval/relink.py file=…`.

**Interfaccia, secondo blocco**: una sola barra in alto (44 px) con pagine, prossimo passo (`workStatus.nextStep`), lavori in corso (`lib/jobs.ts`, `JobsIndicator`), paletta ⌘K (`lib/palette.ts`) e scorciatoie; Gara a schede (Video · Rose · Dati esterni); scelta file con cartella Video, ultima cartella e filtro; menu del Mac «Montaggio» e «Report»; date da `lib/dates.ts` e parole dal glossario `app/src/lib/GLOSSARIO.md`. Editor: inspector a gruppi (Segui · Aspetto · Tempi; cerchio da 12 a 21 controlli visibili a 1180×720, seguire un giocatore = 1 clic), barra rapida accanto al disegno (`GraphicBar`), frecce per spostarlo (vale l'ultimo clic), «Selezione» nella timeline. Export: Annulla senza lasciare file, passo in corso, pallino e avviso a fine lavoro, cartella controllata prima. Report: indice con stato, un pannello alla volta, anteprima in pagine A4 identiche al PDF (`pypdfium2`, nuova dipendenza: se manca si torna all'anteprima continua), clic sull'anteprima → campo, elenco per squadra.
**Non provato**: finestra del Mac; trascinamento di un video sulla finestra (`menus.install_file_drop`, scritto senza poterlo eseguire); i test dei menu qui sono saltati (manca pywebview); `pypdfium2` su Mac; «Mostra nel Finder».

## Terzo blocco dell'interfaccia (18 novembre 2026)

**Analisi in due modalità** al posto delle 4 schede: «Taggare» (pulsantiera, ultimi 5 tag con riproduci/elimina, formazioni) e «Rivedere» (un solo elenco virtualizzato di tag confermati, proposte AI e importate, con chip per origine, menu per fase/codice, ricerca, ordine tempo / affidabilità / importanza; A E X ← → Invio come prima; azioni in blocco nel «⋯» con conferma sopra 20, anche per scartare). «Impostazioni AI» (pannello da entrambe le modalità): Rifai/Proponi, Regole, Pesi, Qualità AI, pre-analisi, metriche di squadra, heat map, rilevamenti. Comandi `analisi:mode` (⇧⌘R) e `analisi:ai` nel menu Analisi e nella paletta. Logica in `analysis/reviewList.ts`; `EventList.tsx` non esiste più. Ogni funzione delle vecchie schede è ancora raggiungibile (tabella nel commit). Cambiano due cose: «Accetta ≥70%» e «Scarta <70%» costano 2 clic invece di 1, e le formazioni si vedono solo in «Taggare».
**Regole e Pesi su due livelli**: prima i valori essenziali (Regole 9 su 39: soglie del blocco, pressing alto, zone della palla, contropiede, clip minima; Pesi 10 su 34: sei esiti, tre quote dell'efficacia, quante altre gare), con lo schema del campo; il resto in «Avanzate», con ricerca. Profilo e «Solo per questa gara» in una riga, le altre azioni in «⋯». A 1180×720 gli essenziali stanno senza scorrere (prima Regole 0 su 39 visibili). «Quanto devono ripetersi le situazioni»: Poco / Normale / Molto. «Ultime gare» è diventato un peso (`otherMatches`, predefinito 4 come prima). Nessun predefinito cambiato (test sull'istantanea).
Non visto nella finestra del Mac.

## Trama Match nella suite Trama (20 novembre 2026)

MatchMind è **Trama Match**, l'app di analisi della suite Trama (nome nei testi pubblici: `mind/docs/BRAND.md`). L'architettura di
riferimento è in `mind/docs/ARCHITETTURA.md` (repo `mind`): questo repo resta separato e si lega al resto **solo con contratti versionati**
(`@mind/contracts`, `@mind/tokens`, copiati in `vendor/trama/` dal comando `pnpm sync:matchmind` del repo `mind`, mai modificati a mano) e **solo via RPC** di Supabase. **Nessun passo indietro:** analisi AI, visione, proposte tarate, ordine per importanza, editor, export e report restano come sono e
continuano a crescere qui; l'integrazione è solo un'aggiunta. Cosa toccherà questo repo, in ordine:
- ~~token del marchio letti da `vendor/trama/` al posto dei valori scritti in `app/src/styles/global.css`~~ fatto il 23/11/2026 (token 2.0; unico cambio visibile: testo secondario più chiaro, `--muted` da `#8b95a1` a `#a6afb9`);
- `engine/trama_match/trama_link/`: accesso all'account Trama con PKCE e ritorno su `http://127.0.0.1:<porta>/auth`, token nel Portachiavi
  (`keyring`), modello di gioco in cache, coda degli invii `match-analysis/1`, clip brevi per le sedute (`mind/docs/MATCH_TRAIN_COLLEGAMENTO.md`);
- principi ed esito sulle clip, mappatura dei tag; licenza firmata verificata all'avvio (senza licenza resta l'uso personale offline).

**Prima di vendere** (non prima di collegare; oggi l'utilizzatore è uno solo e si resta così): modelli con licenza commerciale (oggi `segment` è AGPL-3.0, rilevatore e punti del campo
sono addestrati con lo stesso strumento, punti del campo senza licenza chiara: si riaddestrano modelli equivalenti o si compra la licenza, e le
prestazioni misurate con `scripts/eval/` sono il riferimento da non peggiorare); fonti dati con licenza (ESPN, Understat, FotMob restano per
l'uso personale); chiave AI dal server di Trama; `.app` autonoma firmata e notarizzata costruita su GitHub Actions macOS.

### Collegamento alla suite: fatto il primo pezzo (21 novembre 2026)

- `vendor/trama/` generato da `pnpm sync:matchmind` (repo `trama`, ex `mind`; questo repo è `trama-match` dal 22/11): contratti in JSON Schema e token del marchio, con `MANIFEST.json`
  (hash). **Mai modificarli a mano**: un test confronta gli hash, un altro tiene `trama_link/contract.py` allineato allo schema.
- `engine/trama_match/trama_link/`: `client.py` (PKCE, rinnovo del token, RPC; solo libreria standard), `store.py` (token **solo** nel
  Portachiavi con `keyring`, extra `desktop`; senza Portachiavi il collegamento è rifiutato, mai un file), `contract.py`
  (`match-analysis/1`: solo conteggi, ogni altro campo rifiutato), `routes.py` (`/api/trama/…`: stato, impostazioni, accesso con
  ritorno su `/api/trama/callback`, squadre, modello in cache `Dati/trama/modello.json`, mappatura `Dati/trama/mappa.json`, invio con
  coda `Dati/trama/coda/`, id dell'analisi per gara in `Dati/trama/analisi.json`). Senza collegamento nessuna chiamata di rete (test).
- Interfaccia: Gara › **Trama** (`TramaPanel.tsx`): collegamento, squadra, tag di questa partita → principio ed esito (vale per tutte
  le gare, sincronizzata con la suite), riepilogo per principi («è esattamente ciò che viene inviato»), «Invia a Trama» con stato
  (mai inviato / in attesa di rete / inviato il…). Logica pura in `analysis/tramaSummary.ts` (tag confermati letti con `readEvent`).
- **Per usarlo** servono: `http://127.0.0.1:8765/**` tra gli URL di ritorno del progetto Supabase di Trama, indirizzo e chiave
  pubblica di Trama incollati nel pannello, Trama Match attivo per l'organizzazione. **Non provato sul Mac**: l'accesso vero (Google
  nel browser di sistema, Portachiavi) va verificato lì; qui è provato con un servizio finto.
- **Principi sulla clip (22/11):** nel riquadro della clip in Analisi, «Principi (Trama)» con ricerca (nome, principio padre, fase;
  Invio aggiunge il primo) e esito Negativo / Positivo / Neutro (premuto di nuovo si toglie). Salvati sulla clip (migrazione v14),
  vincono sulla mappatura del tag; un tag resta «da mappare» solo per le clip senza principi propri. Il riquadro compare solo se il
  modello di gioco è in cache. Niente tasti globali (`P` e `0` sono della pulsantiera): decisione presa qui, scritta anche in
  `mind/docs/MATCH_TRAIN_COLLEGAMENTO.md` R2.
- **Rinomina interna (22/11):** piano da approvare in `docs/RINOMINA.md` (testi, pacchetto `trama_match`, app per Mac, cartella dati con riscrittura dei percorsi dei video). Nulla di fatto finché Stefano non sceglie il nome della cartella e l'id dell'app.
- **Da partita a lavagna (22/11, R6):** nel riquadro della clip «Apri in Trama Board» (solo collegati e con la pre-analisi): la
  lavagna nasce dalle tracce (`ai/toBoard.ts`), va tra le lavagne dell'utente in Trama e si apre nel browser. Validata con lo
  schema esportato dal repo `mind` (e, a mano il 22/11, con `validateBoard` di `board-core`: nessun errore). Indirizzo dell'app
  web in `trama.json` (`app_url`, di base `https://trama-football.vercel.app` dal 22/11; un `mind-gilt` salvato si legge come il nuovo).
- Restano: principi ed esito sulla singola clip (tasto `P`, `+` `−` `0`; oggi l'esito è quello della mappatura del tag), clip brevi per le sedute, «Apri in Trama Board», licenza.

## Lavori aperti

**Piani di azione del 27/11/2026** (dall'analisi dei due repo): `docs/PIANO_CRITICITA.md` (C1 e C2 prima della prova sul campo A1), `docs/PIANO_ESTETICA.md`, `docs/PIANO_FUNZIONALITA.md` (dopo A2, salvo F2). Ogni piano ha in fondo la frase di avvio; chi prende un blocco scrive qui «in corso: blocco, data».

- **CM1** chiuso (la #18 è unita). **CM2** unito il 27/11/2026 ([#20](https://github.com/PietrarelliStefano/trama-match/pull/20)): ESLint 9 in `app/eslint.config.js` (base consigliata JS e typescript-eslint, regole degli hook React, `_` iniziale = valore lasciato fuori apposta), `npm run lint` con zero avvisi; ruff in `ruff.toml` alla radice (solo `E4`, `E9`, `F`: errori veri, lo stile compatto resta e non si riformatta; esclusi i prototipi in `scripts/eval/prototipi`); tutti e due nel CI. Dipendenze: `vite` 6.4, `vitest` **4.1.12** (il piano diceva 3, ma con vitest 3 `npm audit` resta rosso: tinypool e `@vitest/mocker` sono vulnerabili fino alla 4.1.11), `vite-node` a parte per `scripts/eval/`, `typescript` fermo a 5.6 (la 5.9 cambia i tipi di `ImageData` e non è di questo blocco), pacchetto `trama-match-app`. `npm audit` pulito. **Da confermare con la suite**: le regole ESLint sono quelle consigliate, non copiate dal repo `trama` (la sessione non poteva leggerlo); se la suite ne ha altre, si aggiungono in un blocco a parte.
- **CM3** unito il 27/11/2026 ([#21](https://github.com/PietrarelliStefano/trama-match/pull/21)): `api/app.py` (1.354 righe) diviso in `api/routes/` per area, più `api/models.py` (corpi delle richieste) e `api/context.py`; `app.py` resta di 119 righe. Spostamento meccanico: il corpo delle rotte è lo stesso testo di prima. Verificato che lo schema OpenAPI e l'insieme delle 108 rotte sono identici a prima, più `tests/test_api_routes.py` (nessuna rotta nascosta da un'altra, nessuna doppia, ogni import relativo dei moduli risolto, anche quelli dentro le funzioni: sono sfuggiti al primo giro perché girano solo chiamando la rotta). Con FastAPI 0.165 `include_router` aggiunge un «router incluso» con regole sue: per non cambiare nulla i moduli registrano le rotte sull'app (`register(app, ctx)`, come `phase_profiles` e `trama_link`). 
- **CM5** (27/11/2026): accanto al controllo dell'Host, `app.only_local_names` rifiuta con 403 le richieste il cui `Origin` non ha un nome locale (stesso insieme dell'Host, `TRAMA_MATCH_ALLOWED_HOSTS` compreso, porta libera: il server di Vite su `localhost:5173` resta valido). Caso non scritto nel piano, deciso così: `Origin: null` è rifiutato (lo mandano iframe isolati e pagine `file://`, l'app mai). Senza `Origin` tutto passa come prima: navigazioni (anche `/api/trama/callback` al ritorno dall'accesso), `<video>`, strumenti dal Terminale. Test in `test_consolidamento.py`. Da provare sul Mac: finestra dell'app e browser con `./start.sh` (in cloud solo i test). Restano CM4 e CM6 (CM6 ha la scelta aperta sul ripiego della chiave, «Serve Stefano»).

1. **Fasi di gioco** (transizioni, pressing alto / blocco medio / blocco basso, costruzione): non verificabili con ESPN.
   Servono le decisioni dell'analista (accetta / scarta / correggi in coda) su almeno 15–20 minuti, poi uno zip della
   gara: "Qualità AI" e `quality.ts` danno precisione per tipo.
2. **Cross** (regola nuova da rimisurare sul video): 5 trovati su 24 reali (ESPN box score: 12 per squadra). A 5 campioni al secondo la palla in aria si perde.
3. **Tiri** (regole nuove da rimisurare sul video): mancano soprattutto quelli da fuori area e i respinti (la palla si perde prima della porta).
4. **Gioco fermo** (regole nuove da rimisurare sul video): copre circa un quinto della partita contro circa il 40% reale; mancano i primi secondi dopo
   un'uscita (la palla non è mai rilevata oltre le linee).
5. **Dati evento a pagamento**: se l'analista avrà Opta (Stats Perform) o Wyscout (Hudl), aggiungere il formato in
   `external/load.py` (kloppy li legge) con un file di prova vero, e sincronizzare da solo i dati con il video facendo
   combaciare gol e tiri.
6. Idee rimandate: validazione delle fasi con SkillCorner. Fatti il 14 novembre: portieri nel 2° tempo, importazione in background (memoria della partita di esempio 858 → 175 MB), partita di esempio StatsBomb (finale Euro 2024, solo eventi: il 360 è fatto di istantanee senza identità, non serve all'app), metriche di squadra nel tempo (Analisi › AI › Metriche di squadra; sui dati Metrica peggiorati l'errore per tempo è circa 0,8 m sulla linea, ma una calibrazione spostata di 3 m passa tutta nella linea; la copertura vera con la regia TV non è misurata).
7. **Far imparare l'app dai dati** (rimandato dall'analista, 4 novembre 2026; per l'ordine dei tag importati c'è già un primo modello sulle scelte, spento di base). Oggi le proposte sono regole fisse e non c'è addestramento. In ordine: taratura automatica delle soglie di tiri e cross sui dati evento, con prima/dopo e scelta dell'analista (servono una partita con video ed eventi, più una seconda per verificare); poi un modello semplice sulle decisioni in coda (`ai_original` contro la correzione) per le fasi di gioco; modelli sul tracking solo con decine di partite. Ogni modifica va provata su partite mai viste.
8. **Confronto pre-analisi contro tracking esterno** (rimandato): stesso video e stessi dati evento come riferimento, cambiando solo le posizioni; automatico in `scripts/eval/`, senza toccare le gare.
9. **Masking dopo gli ultimi cambi**: ricontrollare a occhio su fotogrammi veri (a video fermo e in export) i segmenti di linee bianche scoperti, visti l'ultima volta nei riquadri dove il modello non trova il giocatore; ripetere i tempi di export, misurati prima del key limitato, anche con disegni piccoli.
10. **Blocchi dell'editor**: corrette tre cause possibili (vedi Sfarfallio), da confermare sul Mac. Il blocco di circa 1 s visto nel browser di prova era probabilmente il rallentamento della finestra in secondo piano. Provare la riproduzione con la finestra in primo piano per misurarla.
11. **Regole delle fasi**: tarare i predefiniti sulle revisioni dell'analista. Misurare la pre-analisi contro una verità (set d'oro, tiri FotMob): per le fasi conta soprattutto la calibrazione in metri.
12. **Cono, anelli e bordo del faretto**: da vedere in movimento sul Mac (tremolio rimasto, velo sul giocatore nel cono, piccoli vuoti dietro un piede che si muove) e da provare in un export vero. Finora solo misure, immagini fisse e anteprima a video fermo. Le misure si ripetono con `scripts/eval/masks/` (`flicker.py`, `variants.py`, `cone.py`, `webkit/run.py`).
14. **Rimasti dal consolidamento**: fatti il 10 novembre (stato del lavoro sulle card delle Gare, date gg/mm/aaaa con `DateField`, selettore del logo in italiano). Resta da vedere tutto nella finestra del Mac.
13. **Ricollegare le tracce della pre-analisi**: fatto il 14 novembre (`vision/relink.py`). Sui dati Metrica peggiorati (tarato sulla partita 1, verificato su 2 e 3): unioni giuste 99,9%, continuazioni ritrovate 90–94%, durata mediana per traccia 2,6 → 14,7 s; nel caso difficile (due giocatori che spariscono insieme) 98–99% e 79–87%. Circa 2 s per partita. Portieri attorno all'intervallo: 92–98% → 100%. **Da rimisurare su Frosinone–Sassuolo**: `engine/.venv/bin/python scripts/eval/relink.py file=<gara>/cache/analysis/<video>.json.gz` (non scrive nulla; confrontare con le 1.941 coppie), poi il pulsante «Ricollega le tracce» in Analisi › Impostazioni AI (compare solo sulle pre-analisi fatte prima; rotta `POST /api/projects/<id>/videos/<video>/analysis/relink`), vista dall'alto e «Segui il giocatore» a occhio, «Rifai le proposte».

15. **Allineamento al marchio Mind**: fatto il 20 novembre 2026 (riferimento: `docs/BRAND.md` del repo `mind`). `--primary` ambra `#e6ad46` con testo scuro `#1d1503` (9:1; hover `#efbd62`, active `#d49a33`); i pulsanti accesi (`.btn.on`) hanno l'ambra tenue col bordo, per non sembrare l'azione principale; `--danger-ink` bianco per i pulsanti rossi pieni; `--warn` arancio `#f08a3c` (≥ 5,8:1 sui pannelli) e ogni avviso porta il triangolo (`.badge.warn` da solo, altrove la classe `.warn-icon`); i badge di avanzamento («In coda», percentuali) sono neutri, non avvisi; la fascia bassa in Regole delle fasi passa a `--focus`; testo in **Inter** (400/500/600/700 inclusi). Da vedere nella finestra del Mac, soprattutto editor (strumenti accesi ancora ambra pieno, `.tool-btn.on`) e coda Rivedere. Quando sarà pubblicato `@mind/tokens`, `global.css` prende i valori da lì.
    **Dopo la #17 (24 novembre 2026), aggiunto sopra:** raggi della suite 6/10/14 px (erano 4/6/10 «per la postazione fitta»: scelta di Stefano di allinearli; anche i 4–8 px scritti a mano nei CSS ora sono `--r-sm`, i 999 px `--r-pill`), font mono JetBrains Mono incluso con `@fontsource` (`--mono: var(--trama-font-mono)`), `--display` per Barlow Condensed. Restano come li ha decisi la #17: `--ok` #3ccf8e, velo più scuro sopra il video, `--raise-hover`, `--faint`, `--primary-active`, `--shadow-md` a mano. Disegni: tavolozza delle grafiche = `swatches` della suite col giallo `teamN` `#F2C230` per primo e predefinito (era `#ffd400`; le grafiche già salvate tengono il loro colore), anteprima delle zone `pitchObjects.zone`, selezione dell'editor da `--accent`; colori di base delle squadre `teamA` / `teamB` (nuova gara e `store.create_project`; il DEFAULT dello schema resta il vecchio, non si toccano le migrazioni). I canvas leggono le costanti da `vendor/trama/tokens.ts` (incluso in `tsconfig.json`). Visto nel browser (Gare, Nuova gara), non ancora nella finestra del Mac. Poi, stesso giorno: **titoli della suite** (Barlow Condensed 800) con `--font-page` (titolo di pagina 40 px: Gare, Report) e `--font-section` (16 px, maiuscolo: intestazioni di finestre e pannelli, Bin ed elemento nell'editor, Impostazioni AI, sezioni del report); marchio «TRAMA MATCH» in Barlow maiuscolo; restano in Inter i nomi di clip e squadre, le etichette piccole in maiuscolo e la carta del report (il PDF usa DejaVu). **Taglio «Regia»** (`--cut-sm`) sul bordo destro di `.btn.primary` con `clip-path` (non sui pulsanti a icona); l'anello del focus del pulsante principale sta dentro, col colore `--primary-ink`, perché il taglio lo nasconderebbe fuori. Visto nel browser: Gare, Nuova gara, Gara, Montaggio.

16. **Rilevatore RF-DETR da Roboflow** (preparato il 20 novembre 2026, guida in `docs/ROBOFLOW.md`): codice, script e test pronti, opzione `detector` **spenta** (`yolo`). L'analista ha caricato su Roboflow i 200 fotogrammi del set d'oro (`set_oro_9a9bec27277a`, una gara diversa da Frosinone–Sassuolo): vanno corretti a mano e tenuti **tutti in Test**, mai usati per addestrare. Per il training: progetto separato con `prepare_dataset.py gare <gare> --escludi <set_oro>/set_oro.json` (esclude il video scritto nel file, qualunque gara sia) più eventualmente un dataset pubblico con licenza chiara; *Custom Training* con RF-DETR (non NAS/Plus), poi controllare se il piano gratuito permette di scaricare i pesi, altrimenti strada B (Colab, `train_rfdetr.py`). Accendere solo se `compare_detectors.py oro` lo dà migliore di YOLO; per la vendita servono comunque pesi con licenza commerciale (RF-DETR è Apache-2.0, i dati vanno controllati).

## Errori da non ripetere

- npm 10 (quello di Node 22) si ferma con `Cannot read properties of null (reading 'edgesOut')` quando aggiunge vitest 4 (dipendenze facoltative tra pari): il lockfile va rigenerato con `npx npm@11 install`; `npm ci` di npm 10 lo legge senza problemi (è ciò che usa il CI).
- La finestra dell'app (WKWebView) può tenersi in cache `index.html` e riaprire una versione vecchia senza chiedere nulla al motore. Ora la pagina esce con `Cache-Control: no-cache` e la finestra apre `/?v=<data della build>`. Per capire quale versione gira: cerca `GET /assets/index-` in `Dati/log/matchmind.log`.
- `pkill -f <schema>` dentro un comando Bash uccide anche la shell che lo esegue: `for p in $(pgrep -f "[u]vicorn"); do kill $p; done`, in un comando separato.
- Il Mac ha bash 3.2: `"$VAR…"` (carattere non ASCII subito dopo il nome) dà "unbound variable"; scrivere `${VAR}…`.
- Il python del venv rilancia quello dentro `Python.app`, e il Mac lo considera un'altra app (`org.python.python`: seconda icona nel Dock, altra finestra a ogni clic). `MatchMind.app` ne tiene una copia (`MatchMind-python`, con `__PYVENV_LAUNCHER__`), rinnovata se Python cambia. Dopo una modifica al lanciatore va rifatta l'app con `scripts/make-mac-app.sh`. Scorciatoie provate nella finestra nativa: ⌘1…⌘5, ⌘Z, ⇧⌘Z ok.
- La Scrivania è protetta da macOS: a un'app il cui eseguibile è uno script l'accesso viene negato senza chiedere nulla (`Operation not permitted`). Per questo `MatchMind.app` ha un piccolo avviatore compilato e firmato (`MatchMind` → `launcher.sh`) e dichiara `NSDesktopFolderUsageDescription`. Prima di spostare i file in una cartella protetta, provare l'app su una copia.
- Un'app aperta dal Finder non ha il PATH del Terminale: il lanciatore aggiunge `/opt/homebrew/bin` e nvm.
- Dal cloud Understat può essere bloccato (connessione chiusa): il report lo segnala e va avanti; sul Mac funziona.
- ESPN non accetta intervalli di date nello scoreboard: un giorno alla volta, o il calendario della squadra.
- Il Chromium di Playwright non riproduce H.264: per le prove usare video VP9 (WebM).
- In anteprima `<video>` e canvas non sono in sincronia: ciò che deve combaciare col fotogramma (maschera sul giocatore) va disegnato insieme all'immagine sul canvas. I fotogrammi calcolati uno per uno possono essere perfetti mentre sullo schermo trema.
- La pre-analisi su un video intero va letta con `alignHalves` (2° tempo ribaltato); il mini-campo e la vista dall'alto
  lo rigirano per restare come nel video.
- Lo stato finale di un lavoro (export: `cancelled`/`done`/`error` con `finished_at`) e ciò che il `JobRunner` tiene in memoria (passo «Clip 2 di 2», token di annullamento) vanno chiusi insieme: prima il runner scriveva lo stato nel DB e toglieva passo e token solo nel `finally`, e un test (`test_cancelled_export_leaves_no_files[clips]`, 23/11/2026 su GitHub Actions) leggeva ogni tanto «annullato» con il passo ancora presente. Ora `_run_export.finish` toglie passo e token e scrive lo stato sotto lo stesso lock, e `GET /exports` mostra un passo solo per un export `running`. Nei test si aspetta lo stato finale (`wait_for`), mai una pausa fissa.
