# Trama Match 3: semplificazione e dati delle squadre femminili

> Stato: **approvato** l'11 dicembre 2026 (Stefano), seconda versione della stessa sera. La prima conteneva anche la distribuzione per una beta (app autonoma, aggiornamenti, chiavi, privacy): **tolta e rimandata**, si riprenderà con un piano a parte.
> Origine: punto della situazione dell'11/12 sul repo `trama-match` (`0d9b27b`, 6/12/2026).
> Da mettere in `docs/PIANO_MATCH_3.md` del repo. Ogni blocco è una specifica breve: prima di scrivere codice Claude Code la espande nel documento di progettazione (`PROGETTAZIONE.md`, o un file nuovo in `docs/` dove indicato) e la fa approvare. Chi prende un blocco scrive in `docs/STATO.md` «in corso: corsia, blocco, data».

## Obiettivo

1. **Semplificare** Trama Match: quattro passi chiari, meno concetti in vista, editor e report più diretti. Nessuna funzione persa.
2. **Dati delle partite femminili**: una gara di Serie A Femminile si riconosce e riceve rose, moduli, posizioni, cambi, eventi e ultime partite per il report, come oggi una gara di Serie A maschile con ESPN.

Fuori da questo piano: modelli di visione, regole e taratura delle proposte (`STATO.md` «Taratura», `ROBOFLOW.md`), distribuzione ad altri utenti.

## Situazione di partenza dei dati femminili

- `opendata/espn.py`: `LEAGUES` ha solo competizioni maschili. Non è noto se ESPN abbia uno slug per la Serie A Femminile: dal cloud la prova non è stata possibile.
- `opendata/fotmob.py` oggi serve per i posti in campo, piede e allenatore. **Esclude apposta le squadre femminili** quando cerca una partita: in `team_score` le parole di `OTHER_SIDE` («women», «femminile», «w»…) dimezzano il punteggio, perché una squadra femminile non deve passare per la prima squadra maschile.
- **FotMob ha la Serie A Femminile** (campionato `10178`, stagioni dal 2020/21), con calendario, classifica e pagine delle partite. Va verificato quanto sono complete le distinte (undici, modulo, posti, cambi, cartellini, tiri) partita per partita: è l'indagine D1.
- Restano valide le regole già concordate con l'analista (`STATO.md`, «Fonti per formazioni e cambi»): dati scaricati una volta per gara e salvati nel progetto; mai aggirare un 403 (SofaScore, WhoScored, FBref); fonti non ufficiali solo per uso personale.

## Requisiti comuni

- Le regole di `CLAUDE.md` restano: migrazioni solo in coda, video mai copiati né toccati, colori solo dai token, icone `lucide-react`, testi in italiano, parole da `app/src/lib/GLOSSARIO.md`.
- **Nessuna funzione persa.** Ogni blocco che sposta qualcosa porta una tabella «prima → dopo» con il percorso nuovo di ogni funzione. I test di `analysis/`, `ai/`, `editor/` e `report/` restano verdi senza modifiche, salvo quelli della navigazione.
- Schermate prima e dopo a 1280 e 1440 px con `scripts/schermate.mjs` in ogni PR di interfaccia.
- Ciò che si vede solo nella finestra del Mac (WKWebView, menu) va in `docs/PROVA_MAC.md` con passi ed esito atteso.
- Le chiamate a fonti esterne nei test usano risposte registrate (file JSON in `engine/tests/fixtures/`, senza cognomi veri dove non servono): mai la rete in CI.
- Un ramo e una PR per blocco, merge con CI verde, una worktree per sessione, mai `git stash`.
- Consigliato e non bloccante: la prova sul Mac di `docs/PROVA_MAC.md` in parallelo, per non costruire la fase A sopra errori non visti.

---

## Prima di iniziare (17/12/2026)

1. **CI ferma per la fatturazione di GitHub.** Dal 7/12 i job non partono («recent account payments have failed or your spending limit needs to be increased»). Va sistemato in GitHub › Settings › Billing and plans: tutto il piano si basa su «merge con CI verde».
2. **Unire la PR #64** (`claude/fasi-minime`: sottofasi dalla palla, tasti per i quattro momenti, prato col sole basso). Tocca `AnalisiPage`, `Inspector`, `ReviewQueue`, `PhaseRulesDialog`, `codebook.ts`: gli stessi file di A1, A3 e A4, quindi va su `main` prima di tutto. Il 17/12 su questa sessione: ESLint, 743 test dell'interfaccia, build, ruff e 401 test del motore verdi.
3. **Mettere questo piano in `docs/PIANO_MATCH_3.md`** del repo con il primo commit della corsia 1.

## Fase A — Semplificazione

### A0 Schermata del Report vuota
- `scripts/schermate.mjs` produce `07-report-*.png` tutto nero (visto in `em5/dopo`). Capire se è lo script (attesa insufficiente, worker, anteprima PDF) o la pagina; correggere.
- **Accettazione**: `07-report-1280.png` mostra modulo e anteprima; un controllo nello script fallisce se una schermata è quasi tutta di un colore. Va fatto per primo: tutte le PR della fase A usano lo script.

### A1 Quattro passi: Prepara · Analisi · Montaggio · Report
- **Obiettivo**: la barra in alto segue il lavoro dell'analista, non l'elenco dei moduli.
- **Requisiti**:
  - «Gara» diventa **Prepara**; «Editor» diventa **Montaggio** (come nel glossario); **Export** non è più una pagina.
  - Export diventa una finestra aperta da «Esporta…» del Montaggio. Sceglie cosa (montaggio completo, una clip per elemento, clip dai tag), formato e cartella; «Esporta» e «Metti in coda» restano.
  - Gli export fatti e in corso vanno nel **centro lavori** in testata (`lib/jobs.ts`) con avanzamento, Annulla e «Mostra nel Finder».
  - «Clip dai tag» si lancia anche da Analisi › Rivedere, sulla selezione o sul filtro attivo.
  - Scorciatoie ⌘1…⌘4; menu del Mac e paletta aggiornati (`COMMANDS` dei due lati, il test li confronta).
  - L'indirizzo `#/p/<id>/export` apre il Montaggio con la finestra di export aperta.
- **Casi limite**: export in corso mentre si cambia gara (resta nel centro lavori con il nome della gara); montaggio vuoto (la finestra offre solo «Clip dai tag»); export accodati da F7 (stessa voce nel centro lavori).
- **Accettazione**: tabella «prima → dopo» completa; test della navigazione e dei comandi; schermate del Montaggio con la finestra aperta e del centro lavori con un export in corso.

### A2 Prepara come lista di preparazione
- **Obiettivo**: la pagina che si usa una volta per gara non deve pesare come le altre.
- **Requisiti**:
  - Prepara mostra una lista in ordine, con stato e prossima azione per ogni voce: video aggiunti → calcio d'inizio (e 2° tempo se partita intera) → partita riconosciuta e rose → loghi e colori → facoltativi (dati esterni, Sportscode, Trama).
  - Il calcio d'inizio si imposta dal player della pagina come oggi; il riquadro con la spiegazione lunga diventa una riga con «Imposta qui» e «Vai», spiegazione nel «?».
  - A lista completa la pagina si riduce a un riepilogo («Pronta · 2 video · rose 22+9 · calcio d'inizio 00:02») con «Modifica»; il prossimo passo in testata porta ad Analisi.
  - Le schede Video · Rose · Dati esterni · Trama restano raggiungibili dal riepilogo.
  - La voce «partita riconosciuta» dice da quale fonte arrivano i dati (ESPN, FotMob, nessuna): serve anche alla fase D.
- **Casi limite**: gara importata (F8) con video da ricollegare (la prima voce è «Trova il file…»); gara senza rose (voce facoltativa con avviso, non blocca); clip esterne (non contano come video della partita).
- **Accettazione**: la gara di prova arriva a «Pronta» senza scorrere a 1280×800; una sola azione ambra per stato.

### A3 Pulsantiera e sottofasi leggibili
> Riscritto il 17/12/2026: la PR #64 (`claude/fasi-minime`, pulsantiera v2 del 7/12) ha già ridotto i tasti dei momenti a quattro (Q, A, Z, X) e spostato le sottofasi nella clip. A3 parte da lì.
- **Obiettivo**: si tagga dal primo giorno senza imparare la pulsantiera, e la sottofase si sceglie senza cercarla.
- **Requisiti**:
  - Due livelli di vista (`codebook.ts`, `PULSANTIERA.md`): **Essenziale** (i quattro momenti, tiro, gol, ingresso in area, palle inattive a favore e contro, gioco fermo) e **Completa** (tutti gli eventi e i descrittori, più le sottofasi a cui è stato dato un tasto in «Personalizza»). Cambio in un clic, ricordato. I codici restano gli stessi: cambia solo cosa si vede.
  - Nomi interi, senza «…»: se non stanno vanno a capo su due righe e si stringe la colonna delle formazioni, non il nome.
  - Le sigle FP/FNP/TP/TN/PI/EV/GF hanno una legenda al passaggio del mouse e nella guida «?».
  - Gruppo «Sottofase» della clip (PR #64) sempre primo nel riquadro della clip, con le sottofasi del momento come pulsanti e quella proposta dall'AI segnata; in «Ultimi tag» la sottofase mancante si vede («TN · sottofase da scegliere») e si sceglie da lì.
- **Vincoli**: le scorciatoie non cambiano tra i livelli. Import ed export Sportscode, regole e ordine per importanza non dipendono dal livello (test).
- **Accettazione**: a 1280×800 la pulsantiera Essenziale sta tutta senza scorrere, con le formazioni aperte; test che i tasti sono uguali nei due livelli; scegliere la sottofase di una transizione negativa appena taggata in un clic da «Ultimi tag».

### A4 Impostazioni AI con profili pronti
- **Obiettivo**: chi non tara nulla non vede 73 valori.
- **Requisiti**:
  - In alto: **profilo** (Predefinito più quelli salvati) e i comandi d'uso (Proponi / Rifai le proposte, Qualità AI, Metriche). Regole, Pesi, rilevamenti, heat map e «Ricollega le tracce» sotto **Avanzate**, chiuso di base e ricordato.
  - Le Regole sono già più corte dopo la PR #64 (tolte linea difensiva, pressing, riaggressione e pressione): gli essenziali si rivedono su quelle rimaste.
  - Profili di partenza «Professionisti», «Femminile» e «Dilettanti» con i **valori predefiniti di oggi**: questo blocco non cambia nessun numero. I valori si tarano dopo con il banco (regola in `STATO.md`).
  - Ogni gara mostra in Prepara quale profilo usa. Una gara di una competizione femminile (fase D) parte dal profilo «Femminile».
- **Accettazione**: test sull'istantanea dei predefiniti invariato; senza aprire Avanzate si vedono al massimo 6 comandi.

### A5 Modalità «Disegna» nel Montaggio
- **Obiettivo**: disegnare su un fermo immagine senza perdersi nell'inspector (idea 2 di `ANALISI_UX_ALGORITMO.md` §1.4; assorbe U6, U9, U17).
- **Requisiti**:
  - «Disegna» (tasto D, e da sé dopo «Fermo immagine») porta il video a tutta larghezza e nasconde bin, colonna destra e timeline. Restano la striscia degli strumenti e la barra compatta sopra la grafica selezionata (`GraphicBar.tsx`: colore, spessore, sotto i giocatori, segui, elimina). L'inspector completo si apre con «Dettagli» o I.
  - Strumento bloccato fino a Esc con ⇧ o doppio clic; cursori secondo cosa c'è sotto; maniglie da 12 px.
  - Esc esce da Disegna con la testina dov'era.
  - Su un fermo appena creato la testina sta dentro il fermo e la grafica dura tutto il fermo (già in `newTiming`: verificarlo).
- **Casi limite**: Disegna su una clip in movimento (consentito, la testina resta ferma mentre si disegna); formato 9:16 (il riquadro di ritaglio si vede anche in Disegna); annulla e ripeti identici.
- **Accettazione**: cinque frecce di fila senza tornare alla barra; e2e: entra, disegna, esce, la grafica è nel montaggio e nell'export di prova.

### A6 Coerenza con `@trama/ui`
- **Requisiti**:
  - Un `Select` di Trama Match sulla specifica di `@trama/ui` (tastiera completa, ricerca per lettera) al posto dei 46 `<select>` nativi.
  - **Una sola azione ambra** per schermata. In Prepara gli «Imposta qui» diventano neutri e resta ambra solo la prossima azione della lista. In «Nuova gara» resta ambra solo «Crea gara». «Esporta…» disattivato non è ambra.
  - Regola ESLint che vieta `<select` nelle pagine. Controllo nello script delle schermate: conta i `.btn.primary` visibili e fallisce sopra 1.
- **Accettazione**: zero `<select` nelle pagine; controllo dell'ambra verde su tutte le schermate dello script.

### A7 Report modificabile sull'anteprima
- **Obiettivo**: togliere la doppia colonna modulo + anteprima e le centinaia di campi (idea 3 di §1.4).
- **Requisiti**:
  - A sinistra l'indice delle sezioni con lo stato (`sections.ts`), al centro l'**anteprima A4 vera** (`PagedPreview`).
  - Clic su un blocco dell'anteprima (`PdfResult.marks`) apre accanto un pannello con i soli campi di quel blocco; commenti modificabili lì, con «Scrivi con Claude» per il blocco.
  - Il modulo completo resta raggiungibile da «Tutti i campi».
  - Divisore trascinabile; sotto 1200 px schede «Modifica / Anteprima».
- **Casi limite**: blocco senza dati (segnaposto cliccabile nell'anteprima); report vecchi (`normalizeDoc`); anteprima che si rigenera mentre si scrive (il pannello non perde il focus).
- **Accettazione**: modificare il commento della sezione 2 e la probabile formazione senza aprire il modulo completo; PDF identico a prima a parità di dati.

---

## Fase D — Dati delle squadre femminili

Metodo scelto: **FotMob come fonte principale per le competizioni femminili**, ESPN aggiunto solo se l'indagine trova lo slug, dietro un'interfaccia unica di fonte, così il resto dell'app non sa da dove arrivano i dati.

### D1 Indagine sulle fonti (script da lanciare sul Mac, poi documento)
- **Perché sul Mac**: dal cloud FotMob risponde 403 e ESPN non si raggiunge; sul Mac FotMob funziona già oggi.
- **Script** `scripts/eval/fonti_femminile.py` (solo lettura, scrive in una cartella temporanea, mai nel repo):
  - FotMob, campionato `10178`, ultime 5 giornate giocate: per ogni partita undici e panchine presenti (sì/no e quanti), modulo, posti in campo (`slot_x/slot_y`), cambi con minuto, gol, cartellini, tiri con minuto e coordinate, allenatore. Per due squadre (Parma e una a scelta): calendario, rosa con numeri e ruoli, stemma.
  - ESPN: prova un elenco di slug candidati (`ita.w.1` e varianti trovate nell'elenco delle competizioni di ESPN) e stampa se rispondono e con quali partite.
  - Uscita: tabella per voce con la copertura in percentuale, più i tempi di risposta.
- **Documento** `docs/FONTI_FEMMINILE.md`: risultati, scelta della fonte per ogni dato, limiti (FotMob dà i cambi solo al minuto), rischi (servizio non ufficiale, formato che può cambiare).
- **Soglia per andare avanti con FotMob**: undici, modulo e cambi in almeno 9 partite su 10. Sotto soglia si va a D6.

### D2 Competizioni con la loro fonte
- **Obiettivo**: una competizione dice chi è (maschile o femminile) e da dove si prendono i dati.
- **Modello**: elenco delle competizioni in `opendata/competitions.py`: `id`, nome, `gender` (`men` | `women`), fonti in ordine (`espn: <slug>`, `fotmob: <id campionato>`). Le competizioni di oggi restano uguali (ESPN, poi FotMob per i posti). Nuova: `serie_a_femminile` (FotMob `10178`, più ESPN se D1 lo trova). Altre competizioni femminili si aggiungono da `Dati/competizioni.json` senza toccare il codice (es. coppa nazionale, Champions femminile), con validazione.
- **Interfaccia di fonte** `opendata/sources.py`: `candidates(competition, home, away, day)`, `match(competition, id)` → distinte, modulo, posti, cambi, eventi; `team_form(competition, team, before)`; `team_squad(competition, team, before)`; `logo(team)`. Due implementazioni, ESPN e FotMob, che restituiscono le stesse strutture di oggi (quelle che `store`, `derive` e il report già leggono). I chiamanti di `espn.*` passano tutti da qui.
- **Migrazione** in coda: `project.match_source` (`espn` | `fotmob` | `none`) e `project.competition`. Le gare esistenti si leggono come `espn` se hanno l'evento ESPN, altrimenti `none`.
- **Accettazione**: con le risposte registrate, una gara maschile importata dà dati identici a prima (test di confronto su Frosinone–Sassuolo registrata); nessun `import espn` fuori da `sources.py` e dall'implementazione ESPN (test).

### D3 Riconoscimento delle squadre femminili
- **Requisiti**:
  - `team_score` riceve il `gender` della competizione. In una competizione **maschile** resta com'è oggi (le squadre femminili non passano mai). In una **femminile** le parole «women», «femminile», «w», «ladies», «donne» non tolgono punteggio, e una squadra senza quelle parole che esiste anche come maschile è accettata solo se il campionato FotMob è quello femminile: la partita si cerca dentro il campionato, non in tutto l'elenco del giorno.
  - Nuova gara: dal nome del file (`guess_from_name` con indizi come «femminile», «fem», «women», «SAF») e dalla scelta della competizione. Se la competizione è femminile, i candidati arrivano dalla fonte femminile.
  - La finestra «Nuova gara» dice la fonte («Riconosciuta da FotMob: Como – Parma, Serie A Femminile, 19ª giornata»).
- **Casi limite**: stessa città con due squadre femminili; nomi con sponsor; partita rinviata (stessa coppia di squadre in un'altra data: si propone, non si sceglie da sola); squadra femminile con nome diverso dalla maschile.
- **Accettazione**: test con risposte registrate: Parma femminile non viene mai abbinata a Parma maschile e viceversa; dieci partite della Serie A Femminile riconosciute dal nome del file.

### D4 Importazione completa da FotMob
- **Requisiti**: con `match_source = fotmob` la gara riceve ciò che oggi dà ESPN:
  - rose con numeri, ruoli, titolari e panchina; modulo; posti in campo (già letti da `fotmob.places`);
  - cambi al minuto (lo scatto all'inizio del minuto, come già con FotMob come seconda fonte); gol e cartellini in `match_events` (stesso formato, secondi dal calcio d'inizio del tempo stimati dal minuto);
  - **tiri** con minuto (e coordinate se ci sono) in `match_events`, così la riga «Partita» della timeline e il confronto tiri della Qualità AI funzionano. `quality.benchmarkEspn` diventa indipendente dalla fonte (rinominare con alias per i test esistenti);
  - stemmi nella cache dei loghi del progetto, come per ESPN; colori delle squadre dalla fonte se presenti, altrimenti quelli scelti a mano.
- **Regola**: scaricato una volta e salvato nel progetto. «Rileggi dalla fonte» in Prepara per aggiornare. Un errore di rete riprova alla prossima apertura; un formato cambiato lascia la gara com'è con un avviso, senza buchi.
- **Accettazione**: con le risposte registrate di Como–Parma (19ª giornata 2025/26) Prepara arriva a «Pronta» senza dati a mano; formazioni in Analisi con i cambi; riga «Partita» con gol, cartellini e tiri.

### D5 Report di una squadra femminile
- **Requisiti**: `team_form`, rosa e cifre di stagione, prossima partita e allenatore da FotMob attraverso `sources.py`. Le sezioni che FotMob non copre (per esempio xG se mancano, o la bio) si nascondono o si compilano a mano, senza buchi nel PDF. Le ultime partite analizzate in Trama Match della stessa squadra si collegano come oggi.
- Niente classifiche per giocatrice, come per il maschile (dal video non si riconoscono).
- **Accettazione**: report di prova di una squadra di Serie A Femminile su 5 gare con risposte registrate: copertina, rosa, ultime partite, formazioni per gara e palle inattive presenti; PDF senza pagine semivuote dovute a dati mancanti.

### D6 Ripiego senza fonte (solo se D1 boccia FotMob, o quando FotMob non risponde)
- **Requisiti minimi**: rosa da CSV o incollata (cognome, nome, numero, ruolo; separatore, BOM e virgolette riconosciuti; abbinamento delle colonne; riepilogo prima di importare), salvata per squadra e riusata; gol, cambi e cartellini segnati a mano in Analisi nello stesso `match_events` con origine `manual`; ultime partite del report scritte a mano.
- **Accettazione**: una gara senza nessuna fonte arriva a «Pronta» e a un report di una gara.

---

## Corsie e ordine

Due sessioni di Claude Code in parallelo, una worktree ciascuna.

| Corsia | Blocchi in ordine | File principali | Sessioni |
|---|---|---|---|
| **1 — Interfaccia** | A0 → A1 → A2 → A3 → A6 → A5 → A4 → A7 | `app/src/workspace/`, `screens/`, `editor/` (interfaccia), `report/ReportEditor*`, `lib/commands.ts`, `menus.py`, `scripts/schermate.mjs` | 12–16 |
| **2 — Dati femminili** | D1 (script; Stefano lo lancia sul Mac) → D2 → D3 → D4 → D5 → (D6 se serve) | `engine/trama_match/opendata/`, `store.py`, `db.py`, `api/routes/match_data.py`, `report/load.ts`, `ai/quality.ts`, `screens/NewMatchDialog.tsx` | 7–10 |

Regole tra le corsie:
- **Proprietà dei file.** La corsia 1 possiede navigazione, comandi, menu e aspetto delle pagine. La corsia 2 tocca l'interfaccia solo in «Nuova gara» (D3) e in Prepara per la riga della fonte e «Rileggi dalla fonte» (D4): queste parti si fanno **dopo** che A2 e A6 sono su `main`, oppure con un rebase concordato.
- **Database.** Solo la corsia 2 aggiunge migrazioni in questo piano (D2, e D6 se serve).
- A4 assegna il profilo «Femminile» alle gare con competizione femminile solo dopo D2.

Totale: 19–26 sessioni. Il dato più incerto è D1: se FotMob non regge, D3–D5 si riducono e D6 diventa la strada principale.

## Lista di controllo di ogni PR
- `npm run lint && npm test && npm run build`, `pytest -q engine`, `ruff check .` verdi; `npm audit` pulito
- tabella «prima → dopo» se si sposta una funzione
- schermate prima e dopo a 1280 e 1440 px; una sola azione ambra
- nessuna chiamata di rete nei test (risposte registrate)
- `PROVA_MAC.md`, `CLAUDE.md` (regole nuove) e `STATO.md` aggiornati

## Avvio in Claude Code

Corsia 1:
> Leggi `CLAUDE.md`, `docs/STATO.md`, `app/src/lib/GLOSSARIO.md` e `docs/PIANO_MATCH_3.md`. Lavori sulla **corsia 1 — Interfaccia**, partendo da A0 e poi A1. Per ogni blocco: scrivi prima la specifica completa in `docs/PROGETTAZIONE.md` (obiettivo, requisiti, modello dati, API, casi limite, criteri di accettazione, tabella «prima → dopo» delle funzioni spostate) e mostramela; dopo il mio sì, implementa su un ramo nuovo in una worktree, lancia lint, test, build e lo script delle schermate, apri la PR e aspetta la CI. A PR unita aggiorna `STATO.md` e passa al blocco successivo. Fermati e chiedi se un caso non è coperto dal piano o se una funzione rischia di sparire.

Corsia 2:
> Leggi `CLAUDE.md`, `docs/STATO.md` (sezione «Fonti per formazioni e cambi») e `docs/PIANO_MATCH_3.md`. Lavori sulla **corsia 2 — Dati femminili**. Parti da D1: scrivi lo script `scripts/eval/fonti_femminile.py` con i suoi test su risposte registrate, apri la PR e dammi il comando da lanciare sul Mac; poi aspetta il risultato che ti incollo e scrivi `docs/FONTI_FEMMINILE.md` con la proposta. Dopo il mio sì passa a D2, con la stessa regola: specifica in `docs/PROGETTAZIONE.md`, mia approvazione, ramo, test, PR, CI. Mai chiamate di rete nei test, mai aggirare un 403. Le parti di interfaccia di D3 e D4 aspettano che A2 e A6 siano su `main`.
