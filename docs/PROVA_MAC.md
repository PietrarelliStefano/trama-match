# Prova sul Mac: guida passo passo

Una sessione per provare sul Mac tutto ciò che qui è stato provato solo con i test e nel browser di prova. L'elenco da cui viene è «Prove da fare sul Mac» in `docs/STATO.md`. Quando una prova va bene, segna ✅ nella tabella in fondo. Quando va male, segna ❌ e manda quello che dice la riga «Se va storto».

Tempo: circa 2 ore per le prove 1–14, più una notte per la 15 (coda). Le prove 16–20 (script) sono facoltative.

---

## 0. Prima di iniziare

**Aggiorna il programma.** Chiudi Trama Match, poi apri il Terminale e scrivi:

```bash
cd ~/Progetti/TramaMatch/Programma && git pull --ff-only
```

Se compare un errore con «not possible to fast-forward», fermati e mandami il testo.

Non serve rifare l'app: usa questa cartella, quindi le novità di interfaccia e motore arrivano col `git pull`. Apri **Trama Match.app**: al primo avvio ricostruisce l'interfaccia da sola (circa un minuto). Se non si apre, manda l'ultima parte di `~/Progetti/TramaMatch/Dati/log/avvio.log`. `./scripts/make-mac-app.sh` serve solo se l'app nella cartella Applicazioni manca o non parte più.

Usa sempre la finestra del Mac, non il browser: molte prove servono proprio a vedere la finestra WKWebView.

**Cosa tenere pronto**
- Una gara vera con video, pre-analisi, qualche tag, un montaggio e un report. La chiamo «gara A».
- Una seconda e una terza gara con il video ma senza pre-analisi, per la coda (prova 14).
- Il telefono, per guardare i reel.

**Cosa mandarmi quando qualcosa va storto.** Ogni prova dice cosa serve. In generale:
- **Schermata**: ⇧⌘4 e poi spazio fotografa la finestra. ⇧⌘5 registra un video breve, utile per gli sfarfallii.
- **Log**: i file `~/Progetti/TramaMatch/Dati/log/trama-match.log` e `avvio.log`. Basta l'ultima parte:

  ```bash
  tail -n 200 ~/Progetti/TramaMatch/Dati/log/trama-match.log
  ```
- **Dove**: la gara, il video e il minuto (es. «gara A, 1° tempo, 23:40»).
- **File**: un export o un PDF sbagliato. Se pesa troppo, basta la schermata del punto sbagliato.

---

## Controlli rapidi

### 1. Anteprima delle gare (F9)
- **File**: le tue gare vere, nessuno in particolare.
- **Passi**: apri l'app dopo l'aggiornamento e resta in **Gare** per un minuto.
- **Deve succedere**: ogni gara riceve un fotogramma del suo video nella scheda, qualche secondo per gara. Le gare senza video restano senza immagine e non danno errore.
- **Se va storto**: schermata di Gare e `tail` del log.

### 2. Caratteri e campo Trama (IM1, IM2)
- **File**: gara A.
- **Passi**:
  1. Guarda i titoli in **Gare**, **Gara**, **Analisi** ed **Editor**.
  2. Spegni il Wi-Fi, chiudi e riapri l'app, poi guarda gli stessi titoli.
  3. In **Analisi** passa a «Impostazioni AI» e apri la vista dall'alto. Apri il **Report** con le sue mappe. Nell'editor guarda un cartello «Formazione».
- **Deve succedere**:
  - I titoli sono in Archivo, scritti come sono (non tutto maiuscolo). Minuti e punteggi sono in Archivo stretto.
  - Senza rete il carattere resta lo stesso.
  - Tutti i campi disegnati sono il campo Trama: prato scuro, linee gesso, dischi con l'anello chiaro.
- **Se va storto**: schermata con il titolo o il campo sbagliato. Dimmi se succede solo senza rete.

### 3. Report PDF (IM3, nomi con lettere speciali)
- **File**: il report della gara A. Serve una rosa con almeno un nome con ć, ğ, ł, š o simili. Se la rosa non ne ha, modifica a mano un nome nel report, per esempio «Čolić».
- **Passi**:
  1. Apri **Report** e guarda l'anteprima a pagine.
  2. Fai clic su un blocco dell'anteprima: il pannello a sinistra deve portarti alla sua sezione.
  3. Salva il PDF e aprilo con Anteprima del Mac.
- **Deve succedere**:
  - La copertina ha la fascia grafite, il titolo in Archivo e il campo Trama in fondo.
  - Le sezioni hanno le strisce «Regia». L'intestazione è grafite con le due barre colore.
  - Le lettere speciali si leggono. Se la pagina mostra un avviso arancione sui caratteri, scrivimi il testo.
- **Se va storto**: il PDF salvato, oppure la schermata della pagina sbagliata, e il `tail` del log.

### 4. Menu, trascinamento, Finder, anteprima PDF
- **File**: un video qualsiasi sul Desktop.
- **Passi**:
  1. Apri ogni menu della barra in alto e prova due o tre voci (es. le pagine con ⌘1…⌘5).
  2. Vai in **Gare** e trascina il video sulla finestra.
  3. Su un export finito premi «Mostra nel Finder».
  4. Nel Report controlla che l'anteprima a pagine si veda (usa `pypdfium2`).
- **Deve succedere**:
  - I menu sono in italiano e ogni voce fa quello che dice.
  - Il video trascinato apre «Nuova gara» già con quel file, e prova a riconoscere la partita dal nome.
  - «Mostra nel Finder» apre la cartella con il file selezionato.
  - L'anteprima del report mostra le pagine, non un riquadro vuoto.
- **Se va storto**: schermata, quale voce del menu, e `tail` del log.

---

## Gare: esporta, importa, ritrova

### 5. Esporta e importa una gara (F8)
- **File**: gara A.
- **Passi**:
  1. In **Gare** usa «Esporta la gara…» sulla gara A e salva lo zip sul Desktop.
  2. Usa «Importa una gara…» con lo stesso zip.
  3. Apri la gara nuova e controlla tag, proposte, montaggi e report.
- **Deve succedere**:
  - Nasce una gara nuova; la gara A resta com'era.
  - Tag, proposte, montaggi e report sono uguali all'originale.
  - Il video non è nello zip: la gara nuova usa lo stesso file della gara A.
- **Se va storto**: la dimensione dello zip, una schermata di ciò che manca, e il `tail` del log. Lo zip non mandarlo: contiene i nomi dei giocatori.

### 6. «Trova il file…»
- **File**: il video della gara importata alla prova 5.
- **Passi**:
  1. Chiudi l'app e sposta il video in un'altra cartella con il Finder.
  2. Riapri l'app, entra nella gara importata e vai in **Gara**.
  3. Usa «Trova il file…» nell'elenco dei video e scegli il file nella cartella nuova.
- **Deve succedere**:
  - Prima di ritrovarlo, la pagina dice che il file non si trova più.
  - Dopo, il video si riapre con tag e montaggi al loro posto.
  - Se la gara ha due tempi nella stessa cartella e li hai spostati insieme, si ritrovano tutti e due.
- **Se va storto**: schermata del messaggio e `tail` del log. Alla fine rimetti il video dov'era.

---

## Editor ed export

Per queste prove apri un montaggio della gara A (o creane uno nuovo con tre o quattro clip).

### 7. Reel verticali e quadrati (F6)
- **File**: un montaggio della gara A con il «Banner» acceso.
- **Passi**:
  1. Scegli il formato 9:16. Su una clip apri «Inquadratura» e scegli di seguire un giocatore. Su un'altra clip scegli «Segui il pallone».
  2. Esporta. Poi rifai l'export dello stesso montaggio in 1:1.
  3. Manda i due file al telefono (AirDrop) e aprili. Se puoi, prova a caricarli come bozza di un reel di Instagram.
- **Deve succedere**:
  - L'inquadratura segue il giocatore o il pallone senza scatti.
  - Il banner sta sopra i pulsanti di Instagram, e numero e logo non vengono coperti.
  - Il 1:1 è quadrato, con il banner intero.
- **Se va storto**: il minuto del montaggio, una registrazione dello schermo del telefono e il file esportato se pesa poco.

### 8. Lente e cartello formazione in verticale (F6c)
- **File**: il montaggio 9:16 della prova 7, con una clip che segue il pallone e possibilmente uno stacco di regia.
- **Passi, lente**:
  1. Sulla clip che segue il pallone aggiungi una «Lente» (tasto E) su un giocatore vicino al bordo dell'inquadratura.
  2. Accendi «Come uscirà» e riproduci la clip, compreso lo stacco di regia.
  3. Porta «Grandezza» al massimo.
  4. Sposta il punto ingrandito su un giocatore appena fuori dall'inquadratura.
  5. Trascina il vetro fuori dall'inquadratura e lascialo.
  6. Esporta in 9:16, poi rifai l'export in 1:1. Infine rimetti 16:9 ed esporta ancora.
- **Deve succedere, lente**:
  - Il vetro resta sempre intero dentro l'inquadratura e scivola con lei senza scatti. Allo stacco di regia salta insieme all'inquadratura.
  - Con «Grandezza» al massimo il vetro si rimpicciolisce fino a starci; lo zoom resta quello scelto.
  - Con il punto fuori dall'inquadratura la lente lo mostra comunque; il segno sul punto e la linea escono tagliati.
  - Il vetro lasciato fuori torna al bordo dell'inquadratura.
  - Negli export il vetro sta dove era nell'anteprima, fotogramma per fotogramma, in 9:16 e in 1:1. Il 16:9 esce come prima di F6c.
- **Passi, cartello formazione**:
  1. Aggiungi un cartello «Formazione» e guardalo in 9:16, poi in 1:1, poi togli la panchina e guardali di nuovo.
  2. Nell'anteprima 9:16 trascina un giocatore su un altro posto e scambiane due («Scambia di posto con…»).
  3. Rimetti 16:9.
  4. Esporta il cartello in 9:16 e in 1:1 e guarda il 9:16 sul telefono.
  5. Se puoi, prova i casi limite: un nome lungo, una panchina di 12 o più, una squadra senza stemma, un tema con lo sfondo chiaro.
- **Deve succedere, cartello formazione**:
  - 9:16: intestazione in alto, campo in verticale con la squadra che attacca verso l'alto, panchina su due colonne, allenatore sopra la fascia dei pulsanti delle app. Senza panchina il campo si allunga e l'allenatore va sotto il campo.
  - 1:1: campo in verticale a sinistra, panchina e allenatore in colonna a destra. Senza panchina il campo è al centro con l'allenatore sotto.
  - Il giocatore trascinato finisce dove lo lasci e l'export lo mostra lì. Rimettendo 16:9 lo spostamento c'è ancora e il cartello è quello di prima.
  - Casi limite: i nomi lunghi vanno su due righe e si rimpiccioliscono, la panchina lunga si stringe fino a starci, senza stemma le scritte partono da sinistra, su sfondo chiaro i testi si leggono.
- **Se va storto**: schermata dell'anteprima e lo stesso fotogramma dell'export, con il minuto e il formato.

### 9. Dissolvenze
- **File**: un montaggio 16:9 con almeno tre clip e un cartello «Titolo».
- **Passi**: metti una dissolvenza tra ogni coppia di elementi ed esporta.
- **Deve succedere**: le dissolvenze sono morbide, l'audio non salta e la durata è quella dell'editor.
- **Se va storto**: il file esportato (o il punto esatto) e il `tail` del log.

### 10. Faretto e maschera dei giocatori
- **File**: una clip con giocatori vicino alle linee bianche (area di rigore, linea laterale).
- **Passi**:
  1. Metti un faretto con cono e anelli su un giocatore che corre, e tracciane il movimento.
  2. Metti una freccia sotto i giocatori che passa sopra una linea bianca.
  3. Guarda a video fermo, in riproduzione e poi nell'export.
- **Deve succedere**:
  - Cono, anelli e bordo seguono il giocatore senza tremare.
  - I giocatori restano davanti alla freccia. Le linee bianche restano dietro: non devono tagliare la freccia come se fossero giocatori.
  - L'export è uguale all'anteprima.
- **Se va storto**: una registrazione dello schermo (⇧⌘5) dell'anteprima, il minuto, e lo stesso tratto dell'export.

### 11. Riproduzione senza blocchi
- **File**: gara A, in **Analisi** e nell'editor.
- **Passi**: con la finestra in primo piano, riproduci due minuti di video in tutti e due i posti.
- **Deve succedere**: niente fermi di circa 1 secondo.
- **Se va storto**: una registrazione dello schermo e i minuti in cui succede. Dimmi anche se succede con un'altra app aperta sopra.

---

## Report, dati esterni e suite

### 12. Report: formazioni FP/FNP e FotMob
- **File**: il report della gara A, che ha la pre-analisi.
- **Passi**:
  1. Apri la sezione 4 «Formazioni».
  2. Guarda la sezione 1 «Rosa e statistiche».
- **Deve succedere**:
  - La sezione 4 mostra le posizioni in possesso (FP) e non possesso (FNP) tratto per tratto tra i cambi, con moduli sensati e nomi solo dove sono stabili.
  - La sezione 1 mostra il piede e l'allenatore, che arrivano da FotMob (da qui risponde 403, sul Mac dovrebbe andare).
- **Se va storto**: schermata della sezione e la formazione vera della partita (anche solo a parole). Per FotMob basta il `tail` del log.

### 13. Collegamento a Trama
- **File**: nessuno; serve il tuo account Trama.
- **Passi**:
  1. In **Gara** apri la parte Trama e premi «Collega a Trama».
  2. Accedi con Google nel browser che si apre.
  3. Torna nell'app, chiudila e riaprila.
  4. Su una gara con tag premi «Invia a Trama».
  5. Su un'azione con pre-analisi prova «Apri in Trama Board».
- **Deve succedere**:
  - Dopo l'accesso l'app ti dà per collegato, e lo resta anche dopo la riapertura (il token è nel Portachiavi).
  - Accesso Portachiavi → cerca «Trama Match» e controlla che ci sia la voce.
  - L'invio dà un esito chiaro. La lavagna si apre su tramafootball.app con i giocatori al loro posto.
- **Se va storto**: schermata del messaggio e `tail` del log. Il token non mandarlo mai.

### 14. Chiusura durante un'analisi
- **File**: una gara senza pre-analisi.
- **Passi**:
  1. Avvia la pre-analisi e aspetta che l'avanzamento passi il 10%.
  2. Chiudi l'app con ⌘Q.
  3. Riaprila.
- **Deve succedere**: il lavoro riparte da solo e arriva in fondo. Nessun processo `ffmpeg` resta acceso dopo la chiusura (Monitoraggio Attività → cerca «ffmpeg»).
- **Se va storto**: l'avanzamento prima e dopo, se in Monitoraggio Attività resta `ffmpeg`, e il `tail` del log.

### 14b. I quattro passi e l'export (A1)
- **File**: una gara con un montaggio non vuoto e qualche tag confermato.
- **Passi**:
  1. Apri il menu **Vai**: ci sono Prepara ⌘1, Analisi ⌘2, Montaggio ⌘3, Report ⌘4 e nessuna voce Export.
  2. Menu **File** › «Esporta il montaggio…» (⇧⌘E): si apre il Montaggio con la finestra «Esporta».
  3. Premi «Esporta», poi subito chiudi la finestra e passa ad Analisi.
  4. Apri i lavori in background (il cerchio in alto a destra).
  5. A export finito premi «Mostra nel Finder» nell'avviso.
- **Deve succedere**: l'export continua anche fuori dal Montaggio e il centro dei lavori lo mostra con la percentuale; il Finder si apre sulla cartella del file.
- **Se va storto**: schermata del menu o del centro dei lavori e il `tail` del log.

### 14c. Prepara (A2)
- **File**: una gara nuova con il video della partita a portata nel Finder.
- **Passi**:
  1. Apri Prepara: a sinistra c'è la lista «Preparazione» con un solo pulsante ambra.
  2. Trascina il file del video dal Finder sulla finestra.
  3. Porta il video al fischio d'inizio e premi «Imposta qui».
- **Deve succedere**: il video si aggiunge e si apre la voce Video; dopo il calcio d'inizio (e il 2° tempo, se il video è la partita intera) la lista diventa il riquadro «Pronta» e in testata il prossimo passo porta ad Analisi.
- **Se va storto**: schermata della pagina.

### 14d. Pulsantiera Essenziale e Completa (A3)
- **File**: una gara con il video e il calcio d'inizio.
- **Passi**:
  1. Apri Analisi › Taggare con le formazioni aperte: in cima alla pulsantiera c'è «Essenziale».
  2. Premi X mentre il video scorre, poi una sottofase sotto il tag in «Ultimi tag».
  3. Premi 5 (Cross, che in «Essenziale» non ha un pulsante), poi passa a «Completa».
- **Deve succedere**: la pulsantiera sta tutta senza scorrere e nessun nome finisce con «…»; la sottofase scelta compare nel tag e ⌘Z la toglie; il Cross viene registrato anche in «Essenziale»; dopo il riavvio dell'app resta il livello scelto.
- **Se va storto**: schermata della pagina.

### 14e. Rose di Torino – Lazio e ultime formazioni

1. Apri la gara Torino – Lazio, Prepara › «Partita e rose» › «Cerca formazioni», scegli «Tutte le competizioni» e importa.
   **Atteso**: la partita compare anche se la data della gara era sbagliata (l'app la corregge e lo dice), rose complete.
2. Report › Squadra e partite: carica le ultime 5 partite; Formazioni: cambia un modulo e un giocatore di una gara.
   **Atteso**: anteprima e PDF con la pagina «Ultime formazioni: moduli e disposizioni» e la correzione fatta.

### 14f. Elenchi e azione ambra (A6)
- **File**: la gara di sempre.
- **Passi**:
  1. In Analisi › Rivedere clicca il filtro «Tutte le fasi e i codici»: si apre un elenco dell'app (non il menu del Mac).
  2. Scrivi «tr»: la voce attiva va su «Transizione…»; ↓ e Invio la scelgono.
  3. Nel Montaggio apri «Esporta…», apri «Qualità» e premi Esc.
  4. In Gare apri «Nuova gara».
- **Deve succedere**: Esc chiude solo l'elenco e la finestra resta aperta; mentre l'elenco è aperto le lettere non taggano nulla; in «Nuova gara» l'unico pulsante ambra è «Crea gara», e solo quando si può premere.
- **Se va storto**: schermata della pagina.

### 14g. Disegna nel Montaggio (A5)
- **File**: la gara di sempre, con un montaggio che ha almeno una clip.
- **Passi**:
  1. Porta la testina su un'azione e premi F: si apre Disegna con il fermo immagine.
  2. Premi ⇧A e disegna cinque frecce di fila, poi Esc.
  3. Clicca una freccia: sopra compare la barra rapida; prova «Sotto ai giocatori», poi «Dettagli» (o ⌘I) e chiudilo.
  4. Premi Esc per uscire.
- **Deve succedere**: in Disegna niente bin, inspector e timeline; le cinque frecce restano sul fermo per tutta la sua durata; uscendo la testina è dov'era e le frecce sono nella timeline; ⌘Z le toglie una alla volta.
- **Se va storto**: schermata della pagina.

### 14h. Impostazioni AI e profili (A4)
- **File**: la gara di sempre, con la pre-analisi fatta.
- **Passi**:
  1. In Analisi apri «Impostazioni AI»: in alto profilo, pre-analisi, proposte, Qualità AI, Metriche e «Avanzate».
  2. Apri «Avanzate», chiudi Trama Match e riaprilo: «Avanzate» è ancora aperto.
  3. Scegli il profilo «Femminile»: compare l'avviso per rifare le proposte.
  4. In Prepara apri «Regole AI»: dice «Femminile»; «Apri le regole…» porta alla finestra Regole.
  5. Rimetti il profilo di prima.
- **Deve succedere**: in `Dati/fasi.json` ci sono i tre profili di partenza, senza valori; le proposte rifatte con «Femminile» sono uguali a quelle del profilo di base.
- **Se va storto**: schermata e il file `Dati/fasi.json`.

### 14i. Report modificabile sull'anteprima (A7)
- **File**: un report con le ultime partite caricate (anche senza rosa).
- **Passi**:
  1. Apri il report: indice a sinistra, anteprima al centro, pannello a destra.
  2. Nella pagina della sezione 2 clicca «Commento vuoto: clic per scriverlo» e scrivi una frase: il campo resta attivo mentre la pagina si rigenera e la frase compare nella pagina.
  3. Clicca la probabile formazione e cambia il sistema: la pagina si aggiorna con il nuovo sistema.
  4. Con la chiave di Anthropic: «Scrivi con Claude» sul commento della sezione 3; poi «Riscrivi con Claude» e «Annulla» nell'avviso: torna il testo di prima.
  5. «Tutti i campi», poi «Solo i campi» nell'intestazione: il modulo completo a tutta larghezza; «Mostra anteprima» torna come prima.
  6. Restringi la finestra sotto i 1200 px: le schede «Modifica / Anteprima»; un clic su un blocco porta a «Modifica».
  7. Esporta il PDF.
- **Deve succedere**: il PDF esportato non ha segnaposto («Commento vuoto…»); trascinando il divisore la larghezza del pannello resta alla riapertura.
- **Se va storto**: schermata, il PDF e `trama-match.log`.

---

## La notte

### 15. Coda delle gare (F7)
- **File**: due o tre gare senza pre-analisi, più un montaggio da esportare.
- **Passi** (la sera):
  1. In **Gare** apri «Coda». Con il pulsante delle pre-analisi di più gare aggiungi le due o tre gare.
  2. Nel Montaggio premi «Esporta…» e nella finestra «Metti in coda» invece di «Esporta».
  3. Avvia la coda e lascia il Mac acceso, attaccato alla corrente, con il coperchio aperto.
  4. Dopo qualche minuto, nel Terminale:

     ```bash
     pmset -g assertions | grep -i caffeinate
     ```
- **Deve succedere**:
  - Il comando mostra una riga con `caffeinate`: il Mac non va a dormire mentre la coda lavora.
  - Al mattino in **Gare** c'è il riepilogo: cosa è finito, cosa è fallito e quanto ci ha messo.
  - Le gare hanno la pre-analisi e l'export è nella sua cartella.
- **Se va storto**: schermata del riepilogo, l'uscita del comando `pmset` e il `tail -n 500` del log.

---

## Facoltative: script della visione

Lanciali dalla cartella `Programma` e mandami tutto ciò che stampano. Sostituisci `<gara>` e `<video>` con i nomi delle cartelle vere sotto `~/Progetti/TramaMatch/Dati/progetti/`.

### 16. Diagnosi di una pre-analisi
```bash
engine/.venv/bin/python scripts/eval/diagnose.py ../Dati/progetti/<gara>/cache/analysis/<video>.json.gz
```

### 17. Velocità dei modelli sul M1
```bash
engine/.venv/bin/python scripts/eval/bench_models.py
```

### 18. Confronto delle opzioni della visione su 10 minuti
```bash
engine/.venv/bin/python scripts/eval/compare_options.py <percorso del video> 600 600
```
Ci mette parecchio: lancialo quando non usi il Mac.

### 19. Tracce ricollegate su una gara vera
```bash
engine/.venv/bin/python scripts/eval/relink.py file=../Dati/progetti/<gara>/cache/analysis/<video>.json.gz
```

### 20. Fotogrammi per il set d'oro
```bash
engine/.venv/bin/python scripts/eval/golden_frames.py ../Dati/progetti/<gara>
```
Prepara i fotogrammi da correggere a mano. `golden_score.py` si lancia solo dopo la correzione, quindi non oggi.

---

## Tabella degli esiti

Copiala in un messaggio e riempila; per ogni ❌ aggiungi quello che chiede la prova.

| # | Prova | Esito | Note |
|---|---|---|---|
| 1 | Anteprima delle gare | | |
| 2 | Caratteri e campo Trama | | |
| 3 | Report PDF | | |
| 4 | Menu, trascinamento, Finder, anteprima PDF | | |
| 5 | Esporta e importa | | |
| 6 | «Trova il file…» | | |
| 7 | Reel 9:16 e 1:1 | | |
| 8 | Lente e cartello formazione in verticale | | |
| 9 | Dissolvenze | | |
| 10 | Faretto e maschera | | |
| 11 | Riproduzione senza blocchi | | |
| 12 | Report FP/FNP e FotMob | | |
| 13 | Collegamento a Trama | | |
| 14 | Chiusura durante un'analisi | | |
| 14b | I quattro passi e l'export | | |
| 14c | Prepara | | |
| 14d | Pulsantiera Essenziale e Completa | | |
| 14e | Rose e ultime formazioni | | |
| 14f | Elenchi e azione ambra | | |
| 14g | Disegna nel Montaggio | | |
| 14h | Impostazioni AI e profili | | |
| 14i | Report modificabile sull'anteprima | | |
| 15 | Coda della notte | | |
| 16–20 | Script (facoltativi) | | |
