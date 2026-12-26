# Glossario dell'interfaccia

Le parole scelte per l'interfaccia di Trama Match (decise col secondo blocco UX, novembre 2026).
Chi scrive un'etichetta, un avviso o un titolo usa queste; il codice resta in inglese.

## Oggetti

| Si dice | Non si dice | Note |
|---|---|---|
| **gara** | partita, progetto, match | L'oggetto di Trama Match (elenco «Gare», «Nuova gara», «Elimina gara»). «Partita» resta per l'evento sportivo: «video della partita», «partita ESPN», «Partita di esempio», «Partita intera». |
| **montaggio** | sequenza, timeline, progetto video | «Nuovo montaggio», «Esporta il montaggio…», «Elimina montaggio». Nel codice `sequence`. |
| **clip** | spezzone, taglio | Un pezzo di video nel montaggio o tra i tag. «Clip esterna» per un file aggiunto solo al montaggio. |
| **cartello** | slide, titolo (come oggetto) | Elemento senza video: «cartello titolo», «cartello formazione». |
| **grafica** | disegno, annotazione, overlay | Freccia, cerchio, faretto… sopra una clip. |
| **tag** | evento (come oggetto generico), marcatore | Ciò che l'analista conferma. «Momento» = tag con durata, «evento» = tag istantaneo: solo dove serve distinguerli. |
| **proposta** | suggerimento, tag AI | Un tag in attesa di decisione (AI o importato). Si «accetta» o si «scarta». |
| **pre-analisi** | analisi AI, tracking, elaborazione | Il lavoro lungo sul video (giocatori, pallone, campo). «Analisi» è la pagina. |
| **pulsantiera** | codebook, tastiera dei codici | |
| **rosa** / **formazione** | lineup, distinta | Rosa = tutti i giocatori della gara; formazione = gli undici e il modulo. |
| **squadra analizzata** | squadra propria, focus | |
| **Partita intera** | Altro | Il video che contiene tutta la partita (parte `ALTRO`). |
| **calcio d'inizio** | kickoff, fischio | «Inizio 2° tempo» per la ripresa. |
| **lavoro** (in background) | job, processo, task | Preparazione del video, pre-analisi, importazione, export. Indicatore «Lavori in background» nella barra. |
| **Gol** | Goal | Ovunque, anche nelle tabelle del PDF. |
| **report** | relazione, dossier | |
| **export** / **Esporta** | render, salva video | Sostantivo «export» («export completato», «Tutti gli export…»), verbo «Esporta». Non c'è più una pagina Export (A1, 17/12/2026): si esporta dalla finestra «Esporta» del Montaggio. |
| **Prepara**, **Analisi**, **Montaggio**, **Report** | Gara (come pagina), Editor, Export | I quattro passi di una gara (A1, ⌘1…⌘4). «Gara» resta l'oggetto; la sua pagina iniziale è «Prepara» («in Prepara», «Prepara › Dati esterni»). |
| **Disegna** / **Dettagli** | modalità disegno, editor grafico, proprietà | «Disegna» nel Montaggio: video grande, strumenti e barra rapida (A5). «Dettagli» apre lì tutte le impostazioni della grafica. |
| **Profilo** (delle regole) | preset, configurazione, modello | Insieme di valori delle Regole dell'AI con un nome: «Predefinito», «Professionisti», «Femminile», «Dilettanti» o uno fatto dall'analista. Ogni gara ne usa uno (A4). |
| **Pannello del blocco** | inspector, proprietà, scheda | Nel report, a destra dell'anteprima: i pochi campi del blocco cliccato (un commento, la probabile formazione, una voce delle palle inattive…) o l'elenco dei blocchi della sezione (A7). |
| **Tutti i campi** / **Solo i campi** | modulo completo, modifica avanzata | «Tutti i campi»: il modulo intero della sezione al posto del pannello. «Solo i campi»: lo stesso a tutta larghezza, senza anteprima (A7). |
| **Avanzate** | esperto, opzioni, altro | In «Impostazioni AI», ciò che serve per tarare: Regole, Pesi e i controlli della pre-analisi. Chiuso di base (A4). |
| **Essenziale** / **Completa** | base/avanzata, semplice/esperto | I due livelli della pulsantiera (A3). I tasti funzionano in entrambi. |
| **sottofase** | sotto-codice, variante | Riaggressione, Blocco medio…: si sceglie nella clip o in «Ultimi tag» («sottofase da scegliere»). |
| **Pronta** | completa, configurata | Stato di una gara in Prepara quando video e calcio d'inizio ci sono (A2). Le voci della lista: «Video», «Calcio d'inizio», «Partita e rose», «Loghi e colori», «Facoltativi». |

## Azioni

| Azione | Parola | Quando |
|---|---|---|
| Far sparire per sempre una cosa di Trama Match | **Elimina** | Gara, tag, montaggio, grafica, report, profilo. Sempre con conferma o con «Annulla» nell'avviso. Pulsante `danger`. |
| Levare da un elenco una cosa che continua a esistere | **Togli** | Video dalla gara (il file resta), giocatore dalla rosa, gara dal report, clip esterna dall'elenco, export dall'elenco, chiave salvata. Mai «Rimuovi», mai «Cancella». |
| ✕ senza testo | `title` e `aria-label` con «Togli …» o «Elimina …» | Mai una ✕ muta. |
| Rinunciare a una finestra | **Annulla** | Pulsante a sinistra del principale. |
| Tornare indietro di un passo | **Annulla** (⌘Z) / **Ripeti** (⇧⌘Z) | Negli avvisi: «Eliminato · Annulla». |
| Fermare un lavoro in corso | **Annulla** | «Importazione annullata». |
| Provare di nuovo dopo un errore | **Riprova** | |
| Proposte | **Accetta** / **Scarta** | «Rifai le proposte» per rigenerarle. |
| Scegliere un file | **Scegli…** | Nel selettore: «Scegli il video», «Scegli il file», «Usa questa cartella». |
| Portare dentro dati | **Importa** | Rose da ESPN, dati esterni, Sportscode. «Cerca formazioni» per la ricerca ESPN. |

## Date e ore (`lib/dates.ts`, mai `Intl` o `toLocale…`)

| Forma | Funzione | Dove |
|---|---|---|
| `7 nov 2026` | `shortItalianDate` (o `formatDate` di `lib/format.ts`) | Elenchi, schede, intestazioni, frasi: «Modificata 7 nov 2026». |
| `7 nov 2026, 14:32` | `dateTimeLabel` (o `formatDateTime`) | Dove conta l'ora: export, lavori finiti, report salvati. |
| `07/11/2026` | `formatItalianDate` | Contesti compatti o in colonna (tabelle, risultati di ricerca) e il campo data (`components/DateField.tsx`, mai `type="date"`). |
| `giovedì 5 novembre 2026` | `longItalianDate` | Solo etichette lette ad alta voce (`aria-label`). |

Minuti di gioco: `37'`, recupero `45+2'`. Tempo del video: `MM:SS` o `H:MM:SS` (`formatTime`). Numeri: migliaia col punto (`12.840`), decimali con la virgola.

## Stile dei testi

- Italiano, frasi brevi, niente gergo tecnico né comandi da terminale negli avvisi per l'analista.
- Puntini di sospensione (`…`, un carattere) sulle voci che aprono una finestra: «Esporta i tag…».
- Virgolette «» per citare pulsanti e voci: usa «Imposta qui».
- Scorciatoie coi simboli del Mac: ⌘ ⇧ ⌥, «Invio», «Canc», «Esc», «Spazio».
- Esiti e avvisi con `notify` (`lib/notify.ts`), in alto: mai un messaggio in fondo a un pannello che può finire sotto la piega.
- Titoli dei pannelli senza punto finale; segnaposto dei campi con «es. …».
