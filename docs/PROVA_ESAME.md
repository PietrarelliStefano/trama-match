# Prova per l'esame: dal video al report

Una prova sola, sul Mac, che fa tutto il percorso dell'esame con una partita vera: video → preparazione → tag → montaggio esportato → report PDF. Serve a scoprire adesso, non il giorno dell'esame, se qualcosa si rompe.

È un sottoinsieme di `docs/PROVA_MAC.md`: qui c'è solo ciò che serve all'esame. Coda notturna, Trama, esporta/importa e script della visione si possono rimandare.

**Tempo**: circa 1 ora e mezza, più la pre-analisi, che va da sola mentre tagghi.

**Come segnare**: alla fine di ogni prova scrivi ✅ o ❌ nella tabella in fondo. Per ogni ❌ manda quello che chiede la riga «Se va storto». Ogni prova ha anche un **piano B**: cosa fare all'esame se quella cosa non si sistema in tempo.

---

## 0. Prima di iniziare

1. Chiudi Trama Match e aggiorna:

   ```bash
   cd ~/Progetti/TramaMatch/Programma && git pull --ff-only
   ```

2. Apri **Trama Match.app**. Al primo avvio dopo l'aggiornamento ricostruisce l'interfaccia da sola (circa un minuto).
3. Tieni pronto il video di una partita della squadra che porterai all'esame. Se non ce l'hai ancora, va bene una partita simile: stessa telecamera, stessa durata.

**Cosa mandarmi se qualcosa va storto**
- **Schermata**: ⇧⌘4 poi spazio. Per scatti e sfarfallii, una registrazione breve con ⇧⌘5.
- **Il minuto**: «1° tempo, 23:40».
- **Il log**, l'ultima parte:

  ```bash
  tail -n 200 ~/Progetti/TramaMatch/Dati/log/trama-match.log
  ```

---

## E1. Nuova gara e preparazione

- **Passi**:
  1. In **Gare** premi «Nuova gara» (o trascina il video sulla finestra). Controlla che partita, data e squadre riconosciute dal nome del file siano giuste, poi «Crea gara».
  2. In **Prepara** segui la lista «Preparazione» dall'alto: aggiungi il video, portalo al fischio d'inizio e premi «Imposta qui». Fai lo stesso per il 2° tempo se il video è la partita intera.
  3. In «Partita e rose» premi «Cerca formazioni». Se la partita non compare, scegli «Tutte le competizioni».
  4. Controlla «Loghi e colori».
- **Deve succedere**:
  - Le due rose sono complete, con numeri e ruoli.
  - Se la data della gara era sbagliata, l'app la corregge e lo dice.
  - La lista diventa «Pronta» e in alto il prossimo passo porta ad Analisi.
- **Se va storto**: schermata di Prepara e il `tail` del log. Se le rose non arrivano, dimmi la partita e la data.
- **Piano B**: le rose si scrivono a mano in «Partita e rose». Per l'esame bastano i giocatori che citerai.

## E2. Pre-analisi (lasciala andare mentre tagghi)

Serve alle mappe di squadra e alle posizioni FP/FNP del report, e alle proposte dell'AI. I tag e il montaggio funzionano anche senza.

- **Passi**:
  1. In **Analisi** apri «Impostazioni AI» e premi «Avvia la pre-analisi».
  2. Controlla dopo un paio di minuti che la percentuale salga, nel cerchio dei lavori in alto a destra.
  3. Passa subito alla prova E3: la pre-analisi continua da sola.
- **Deve succedere**: la percentuale sale fino in fondo. Su una partita intera ci vuole un po' (annota quanto).
- **Se va storto**:
  - Se resta allo **0%**, o compare «Il motore non risponde», manda **tutti e due** i file `trama-match.log` e `trama_match.log` di `~/Progetti/TramaMatch/Dati/log/`. È il problema del 25/12 di cui non ho trovato la causa.
  - Annota a che percentuale si ferma e dopo quanto tempo.
- **Piano B**: report senza pre-analisi (7 pagine invece di 11: niente mappe dal tracking né FP/FNP). Le mappe di squadra si fanno comunque dai tuoi tag confermati.

## E3. Tag

- **Passi**:
  1. In **Analisi** › «Taggare», con la pulsantiera su «Essenziale», tagga 10 minuti di partita come faresti per l'esame: fasi, eventi, qualche giocatore con `/`.
  2. Prova ⌘Z su un tag sbagliato.
  3. Passa a «Completa» e tagga un evento che in «Essenziale» non c'è.
  4. Chiudi l'app con ⌘Q e riaprila.
- **Deve succedere**:
  - Ogni tasto crea il tag all'istante, senza scatti nel video.
  - ⌘Z toglie l'ultimo tag.
  - Dopo la riapertura i tag ci sono tutti e il video riparte dopo l'ultimo tag.
- **Se va storto**: il minuto, il tasto premuto e una schermata.
- **Piano B**: nessuno, è la base. Se qualcosa qui non va, dimmelo subito.

## E4. Rivedere

- **Passi**:
  1. In **Analisi** › «Rivedere» filtra i tuoi tag per fase («Tutte le fasi e i codici»).
  2. Se la pre-analisi è finita, prova alcune proposte: A accetta, X scarta, Invio riproduce.
  3. Correggi l'inizio e la fine di una clip con `[` e `]`.
- **Deve succedere**:
  - L'elenco si scorre senza rallentare.
  - Le proposte accettate diventano tag come gli altri.
  - Le proposte servono solo da spunto. Sulla partita di riferimento trova meno della metà dei tiri, quindi le azioni che porti all'esame vanno sempre scelte e controllate da te.
- **Se va storto**: schermata e il minuto della clip.
- **Piano B**: tagga tutto a mano e lascia stare le proposte.

## E5. Montaggio ed export (la video analisi)

- **Passi**:
  1. In **Montaggio** premi «Nuovo montaggio» e aggiungi 5–6 clip con «+».
  2. All'inizio metti un cartello «Titolo» e accendi il «Banner».
  3. Su un'azione premi F: si apre «Disegna» sul fermo immagine. Fai una freccia (⇧A), un cerchio attorno a un giocatore e un testo, poi Esc.
  4. Su una clip in movimento metti un faretto su un giocatore e tracciane il movimento.
  5. Metti una dissolvenza tra due clip.
  6. Riproduci tutto il montaggio nell'anteprima.
  7. Esporta in 16:9 (⇧⌘E, «Esporta»), poi guarda il file **dall'inizio alla fine** con QuickTime.
- **Deve succedere**:
  - L'anteprima scorre senza blocchi di circa 1 secondo.
  - Le grafiche sono sul giocatore giusto e il faretto lo segue senza tremare.
  - I giocatori passano sopra le grafiche messe «Sotto ai giocatori», e le linee bianche del campo no.
  - L'export è uguale all'anteprima: dissolvenza morbida, audio senza salti, banner con titolo e numero giusti.
  - Durante l'export puoi passare ad altre pagine; alla fine «Mostra nel Finder» apre la cartella.
- **Se va storto**: il punto del montaggio (clip e secondo), una registrazione dello schermo dell'anteprima e lo stesso punto nel file esportato.
- **Piano B**:
  - Se una grafica «sotto ai giocatori» o il faretto tremano, toglila da sotto (le grafiche sopra non hanno maschera) o usa frecce, cerchi e testo.
  - Se le dissolvenze danno problemi, usa stacchi netti.

## E6. Report

- **Passi**:
  1. In **Report** crea il «Nuovo report» della squadra analizzata.
  2. In «Squadra e partite» premi «Carica da ESPN: ultime 5, rosa e prossima partita».
  3. Controlla nell'anteprima, sezione per sezione:
     - **1 Rosa**: numeri, ruoli, piede e allenatore. Piede e allenatore vengono da FotMob: da qui non ho mai potuto provarli.
     - **4 Formazioni**: la pagina «Ultime formazioni: moduli e disposizioni». Correggi un modulo o un giocatore se non torna.
     - **Mappe e FP/FNP**, se la pre-analisi è finita: guarda se le posizioni medie hanno senso per quella squadra.
     - **5 Palle inattive**: i battitori hanno il nome.
  4. Clicca un «Commento vuoto: clic per scriverlo» e scrivi una frase. Se hai messo la chiave di Anthropic, prova «Scrivi con Claude» su un altro commento.
  5. Premi «Esporta PDF» e apri il file con Anteprima del Mac.
- **Deve succedere**:
  - Nel PDF non restano segnaposto («Commento vuoto…») né riquadri vuoti.
  - I nomi con lettere speciali si leggono.
  - Le tue correzioni a moduli e giocatori sono nel PDF.
- **Se va storto**: il PDF (o la schermata della pagina sbagliata), cosa ti aspettavi e il `tail` del log.
- **Piano B**:
  - Piede e allenatore si scrivono a mano nella rosa.
  - Se le FP/FNP non hanno senso, correggi moduli e undici a mano nelle formazioni della sezione 4 e descrivi l'assetto nel commento. La casella «nel PDF» toglie la sezione intera, quindi usala solo per una sezione che non vuoi proprio.

## E6bis. Momenti chiave (facoltativo, F10)

- **Passi**:
  1. Nel **Montaggio** porta la testina su un fermo immagine con una freccia o un cerchio.
  2. Premi il pulsante con l'immagine accanto a «Fermo immagine» («Salva il fermo come immagine»): il PNG va nella cartella degli export.
  3. Premi il pulsante accanto («Aggiungi il fermo al report…»), scegli il report della squadra analizzata e conferma il titolo.
  4. Quando il lavoro finisce, in **Report** apri «Momenti chiave», scrivi osservazione e implicazione, ed esporta il PDF.
- **Deve succedere**:
  - Il PNG ha le grafiche del fermo per intero (non a metà dissolvenza).
  - Nel report il fermo sta a sinistra e la vista dall'alto a destra, con la squadra del report che attacca verso destra; sopra, «titolo · minuto · risultato».
  - Nel PDF un momento non si spezza mai tra due pagine; l'implicazione è in grassetto.
- **Se va storto**: schermata del momento nel report e il `tail` del log.
- **Piano B**: salva il fermo come PNG e mettilo nel commento di una sezione descrivendo il momento a parole; la vista dall'alto si può saltare (senza pre-analisi il fermo va a tutta larghezza).

## E7. Copia di sicurezza

- **Passi**: in **Gare** usa «Esporta la gara…» e salva lo zip su un disco esterno o nel cloud. Fai lo stesso con il video esportato e il PDF.
- **Deve succedere**: lo zip contiene tag, montaggi e report (non il video). Se il Mac ha un problema il giorno prima dell'esame, la gara si reimporta con «Importa una gara…».
- **Se va storto**: schermata del messaggio. Lo zip non mandarlo: contiene i nomi dei giocatori.

---

## Tabella degli esiti

Copiala in un messaggio e riempila; per ogni ❌ aggiungi quello che chiede la prova.

| # | Prova | Esito | Note (minuto, cosa è successo) |
|---|---|---|---|
| E1 | Nuova gara e preparazione | | |
| E2 | Pre-analisi (quanto ci ha messo) | | |
| E3 | Tag | | |
| E4 | Rivedere | | |
| E5 | Montaggio ed export | | |
| E6 | Report | | |
| E6bis | Momenti chiave (facoltativo) | | |
| E7 | Copia di sicurezza | | |
