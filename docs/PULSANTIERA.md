# MatchMind: pulsantiera predefinita

> Stato: **v2 (7 dicembre 2026)**: tasti solo per i quattro momenti, sottofasi proposte dall'AI solo quando si ricavano dalla palla, le altre scelte nella clip. La v1 aveva 17 fasi con un tasto ciascuna. Fa parte della progettazione ([PROGETTAZIONE.md](PROGETTAZIONE.md)).

## 1. Da dove nasce

La struttura segue i modelli di riferimento usati da federazioni e fornitori di dati, adattati al lessico italiano:

- **FIFA (Enhanced Football Intelligence)**:
  - in possesso: costruzione (libera o contrastata), progressione, terzo offensivo, palla lunga, contropiede, transizione offensiva, palle inattive;
  - non possesso: pressing alto, blocco medio, blocco basso, contropressing, recupero, transizione difensiva.
- **Stats Perform / Opta**: transizione, costruzione, possesso consolidato, gioco diretto, attacco, palla inattiva. La transizione dura dal recupero finché la palla non è fuori dalla pressione o il possesso non è consolidato.
- **Metodologia italiana** (Coverciano, corsi FIGC per match analyst):
  - le quattro fasi: possesso, transizione negativa, non possesso, transizione positiva;
  - dopo la perdita del pallone si riaggredisce, si temporeggia oppure si ripiega;
  - il rinvio dal fondo è a tutti gli effetti una palla inattiva, ma tatticamente è l'inizio della costruzione.
- **Pratica nei software** (Sportscode, Nacsport, LongoMatch):
  - **pochi codici e molti descrittori**;
  - codici di fase **a durata, mutuamente esclusivi**: premi il pulsante quando la fase cambia e la partita si segmenta da sola, senza buchi;
  - descrittori **contestuali** al codice.

## 2. Principi di efficienza

1. **Tagging continuo per momenti.** I pulsanti dei momenti (FP, FNP, TP, TN, palle inattive, gioco fermo) sono **a durata ed esclusivi**: ogni pressione chiude il segmento in corso e ne apre uno nuovo. Si preme solo quando la fase cambia.
   - **Codici a un tocco** (segnati con ● nella pulsantiera): una sola pressione crea una clip fissa attorno all'istante, *Prima* secondi prima e *Dopo* secondi dopo, e chiude il momento in corso all'inizio della clip. Dopo la clip non resta nessun momento aperto: la catena riparte con il prossimo tasto di fase.
   - Predefiniti a un tocco: transizioni 2 / 8 s; corner 2 / 12, punizione 3 / 10, rimessa laterale 1 / 6, rigore 3 / 8, calcio d'inizio 1 / 8. Le fasi di possesso e non possesso restano continue. Si cambia per ogni codice in **Personalizza** (colonne *Un tocco*, *Prima (s)*, *Dopo (s)*).
2. **Tastiera "a specchio".**
   - **Q** fase di possesso, **A** fase di non possesso (uno sopra l'altro), **Z** transizione positiva, **X** transizione negativa.
   - Le sottofasi non hanno un tasto: si scelgono nella clip (sezione 3.0). In «Personalizza» si può dare un tasto anche a una sottofase.
   - La mano sinistra gestisce le fasi, la destra player ed eventi.
3. **Gli eventi sono separati dalle fasi.** Tiro, gol, ingresso in area e simili sono **istantanei**, sui tasti numerici, e si sovrappongono ai momenti senza interromperli.
4. **Descrittori contestuali.** Il tag non apre nessun pannello: si dettaglia dopo, selezionandolo dall'elenco Eventi o dalla timeline. Il pannello dell'evento selezionato mostra solo i gruppi di descrittori pertinenti a quel codice, uno alla volta. **⌥1…⌥8** scelgono un valore del gruppo attivo e **Tab** passa al gruppo successivo. Il primo gruppo è sempre l'**esito**, quindi i suoi numeri restano fissi e si memorizzano in fretta. **⌥9** e **⌥0** sono riservati ai segnali comuni (sezione 5).
5. **Zona con un clic.** Invece di tanti pulsanti, un **mini-campo cliccabile 3×5** (terzi × corridoi) registra la zona con un solo clic. Più avanti la compilerà l'AI.
6. **Ciò che si può calcolare non si tagga.** Tempo di gioco, minuto, risultato, superiorità numerica, durata e numero del possesso sono calcolati in automatico.
7. **Doppia prospettiva** (vedi sezione 5): ogni tag vale anche per l'avversario.

Riepilogo dei tasti:

| Tasti | Funzione |
|---|---|
| Lettere | momenti di gioco (fasi) |
| ⇧ + lettera | palla inattiva **dell'avversario** |
| Cifre | eventi nostri |
| ⇧ + cifra | eventi dell'avversario |
| ⌥ + cifra, Tab | descrittori contestuali (Tab = gruppo successivo) |
| Spazio, frecce, J/K/L, `,` `.` `[` `]` | player |

## 3. Momenti di gioco (codici a durata, esclusivi tra loro)

### 3.0 Momenti con tasto, sottofasi dalla palla (decisione dell'analista, 7 dicembre 2026)

Il riconoscimento delle fasi dal video sbagliava soprattutto dove si leggeva dai giocatori: blocchi e pressing dall'altezza della linea difensiva (con la calibrazione della telecamera sbaglia di metri), riaggressione e ripiegamento da quanti giocatori stanno attorno alla palla. Quindi:

- **Quattro momenti con un tasto**: FP *Fase di possesso* (`fase_possesso`, Q), FNP *Fase di non possesso* (`fase_non_possesso`, A), TP *Transizione positiva* (`transizione_pos`, Z), TN *Transizione negativa* (`transizione_neg`, X). Le sottofasi non hanno tasto (in «Personalizza» si può dargliene uno).
- **L'AI propone la sottofase solo quando si ricava dalla palla**:
  - possesso, dalla zona della palla (soglie *buildUpEndM* e *finalThirdStartM* delle Regole; il possesso è diviso dove la palla cambia zona per almeno *minPhaseS*): zona bassa = costruzione bassa, media = sviluppo medio, alta = sviluppo alto;
  - **regola degli opposti** per chi difende: la stessa clip, letta dall'altra squadra, è la sua FNP con il blocco al contrario: zona bassa = pressing alto, media = blocco medio, alta = blocco basso. Per studiare la FNP della squadra analizzata si guardano le FP dell'avversario (filtro FNP in «Rivedere»);
  - rinvio del portiere / pressione sul rinvio: possesso che riparte dopo il gioco fermo con la palla nella propria area;
  - gioco diretto / difesa palla lunga: palla lunga in un solo volo (regole *direct…*), con duello e seconda palla letti dai tocchi;
  - transizione positiva: contropiede se la palla arriva nell'ultimo terzo entro *counterS* avanzando di *counterM*, altrimenti consolidamento.
- **Restano al momento, da scegliere a mano**: la transizione negativa (riaggressione, temporeggiamento, ripiegamento dipendono dai giocatori, non dalla palla) e ciò che l'AI non vede. Ogni proposta di possesso porta anche il descrittore *Zona della palla* (`zona_palla`: bassa / media / alta; per chi difende si legge blocco alto / medio / basso).
- **Nella clip, gruppo «Sottofase»**: si cambia la sottofase o la si sceglie dove manca (per esempio Transizione negativa → Riaggressione); un secondo clic sulla sottofase scelta torna al momento. La sottofase porta i suoi descrittori più quelli del momento.
- Qualità AI e banco confrontano sottofase per sottofase: una sottofase cambiata nella clip è un errore dell'AI. L'importazione da Sportscode invece riconosce come «stessa clip del file» anche un tag di cui l'analista ha cambiato la sottofase.

Le tabelle che seguono descrivono le sottofasi (nella v1 erano i tasti).

Colori per momento: FP blu · FNP rosso · TP verde · TN arancio · Palle inattive viola · Gioco fermo grigio.

### 3.1 FP: fase di possesso (protagonista: **noi**)

| Tasto | Sottofase | Quando si usa | Descrittori contestuali (⌥) |
|---|---|---|---|
| **Q** | Rinvio del portiere | ripresa dal portiere: rimessa dal fondo o rinvio dopo una presa | Tipo: rimessa dal fondo / da presa · Modalità: corto / medio / lungo · Lato: sx / centro / dx |
| **W** | Costruzione bassa | possesso nel terzo difensivo | Pressione avversaria: libera / contrastata |
| **E** | Sviluppo medio | possesso nel terzo centrale (progressione) | Pressione avversaria: libera / contrastata |
| **R** | Sviluppo alto | possesso nel terzo offensivo (rifinitura, attacco posizionale) | Struttura: catena laterale / centrale / cambio gioco |
| **T** | Gioco diretto | palla lunga che salta il centrocampo, ricerca della seconda palla | Esito duello: vinto / perso · Seconda palla: nostra / loro |

Esito della fase FP (⌥, comune a tutte le sottofasi): ⌥1 Tiro · ⌥2 Ingresso in area · ⌥3 Palla inattiva conquistata · ⌥4 Palla persa · ⌥5 Ricomincia da dietro · ⌥6 Gol. L'esito "avanza alla sottofase successiva" è automatico (es. W seguito da E).

### 3.2 FNP: fase di non possesso (protagonista dell'azione: **avversario**; descrive **come difendiamo noi**)

| Tasto | Sottofase | Quando si usa | Descrittori contestuali (⌥) |
|---|---|---|---|
| **A** | Pressione sul rinvio | il loro portiere riparte | Atteggiamento: pressione alta / lasciamo costruire |
| **S** | Pressing alto | blocco alto, pressione nel terzo offensivo | Innesco: retropassaggio / ricezione esterno / passaggio laterale / portiere |
| **D** | Blocco medio | difesa nel terzo centrale | Orientamento: chiusura centrale / indirizzo sull'esterno |
| **F** | Blocco basso | difesa nel nostro terzo difensivo e in area | Linea: a 4 / a 5 |
| **G** | Difesa palla lunga | il loro gioco diretto, duello e seconde palle | Esito duello: vinto / perso · Seconda palla: nostra / loro |

Esito della fase FNP (⌥, visto da noi): ⌥1 Tiro subito · ⌥2 Ingresso in area subito · ⌥3 Fallo commesso / palla inattiva concessa · ⌥4 Recupero palla · ⌥5 Li costringiamo a ricominciare da dietro · ⌥6 Gol subito.

### 3.3 TP: transizione positiva (abbiamo **appena recuperato**)

| Tasto | Sottofase | Quando si usa |
|---|---|---|
| **Z** | Contropiede | ripartenza rapida verso la porta |
| **X** | Consolidamento | uscita dalla pressione e messa in sicurezza del possesso |

Esito TP (⌥): ⌥1 Tiro · ⌥2 Ingresso in area · ⌥3 Palla inattiva conquistata · ⌥4 Palla persa subito · ⌥5 Possesso consolidato · ⌥6 Gol. Gruppo successivo (Tab), modalità di recupero: intercetto / contrasto / errore avversario.

### 3.4 TN: transizione negativa (abbiamo **appena perso**)

| Tasto | Sottofase | Quando si usa |
|---|---|---|
| **C** | Riaggressione | contropressing immediato sul portatore |
| **V** | Temporeggiamento | ritardiamo l'avversario e copriamo la profondità |
| **B** | Ripiegamento | corsa all'indietro per ricompattarsi |

Esito TN (⌥): ⌥1 Tiro subito · ⌥2 Ingresso in area subito · ⌥3 Fallo tattico · ⌥4 Recupero immediato · ⌥5 Loro consolidano. Gruppo successivo (Tab), causa della perdita: passaggio sbagliato / contrasto subito / conduzione.

**Transizioni importate.** «Transizione+» / «Transizione-» di Sportscode entrano come *Transizione positiva* / *Transizione negativa* (in XML «TP · Transizione positiva» / «TN · Transizione negativa», riletti uguali). Fino al 7 dicembre 2026 il tracking suggeriva la sottofase dei tag importati (contropiede, riaggressione…): tolto, ora la sceglie l'analista nella clip.

**Sviluppo importato.** L'etichetta Sportscode «Sviluppo» (decisione del 20 novembre 2026) entra come sottofase *Sviluppo* di FP, senza dire se medio o alto (in XML «FP · Sviluppo», riletto uguale). «Costruzione alta» resta Sviluppo medio, «Rifinitura» e «AttaccoPorta» restano Sviluppo alto da confermare; un abbinamento già salvato resta salvato. Le righe «Possesso» / «NonPossesso» senza etichetta di fase entrano come *Fase di possesso* / *Fase di non possesso*.

La transizione è a un tocco per default: la clip va da 2 s prima a 8 s dopo la pressione. Se nell'editor si toglie *Un tocco*, si chiude quando si preme il momento successivo, per esempio FP o FNP.

### 3.5 Palle inattive (protagonista: chi batte)

| Tasto | Noi (a favore) | ⇧ Loro (contro) | Descrittori contestuali (⌥) |
|---|---|---|---|
| **Y** | Corner a favore | Corner contro | Battuta: corta / primo palo / centro / secondo palo / limite · Traiettoria: a rientrare / a uscire · Marcatura di chi difende: zona / uomo / mista |
| **U** | Punizione a favore | Punizione contro | Tipo: diretta in porta / cross in area / schema / ripresa rapida |
| **I** | Rimessa laterale a favore | Rimessa laterale contro | Tipo: lunga in area / corta / ripresa rapida |
| **O** | Rigore a favore | Rigore contro | Esito: gol / parato / fuori |
| **P** | Calcio d'inizio a favore | Calcio d'inizio contro | — |

Esito delle palle inattive (primo gruppo, ⌥): ⌥1 Tiro · ⌥2 Gol · ⌥3 Respinta / seconda palla nostra · ⌥4 Respinta / seconda palla loro · ⌥5 Nessun pericolo. Il rinvio dal fondo è trattato come **FP · Rinvio del portiere** (o FNP · Pressione sul rinvio), perché tatticamente è l'inizio della costruzione.

### 3.6 Gioco fermo

| Tasto | Codice | Uso |
|---|---|---|
| **H** | Gioco fermo | palla fuori, infortunio, VAR, interruzione: chiude il momento in corso. Non genera clip per default |

## 4. Eventi istantanei (sovrapposti ai momenti)

Cifra = noi, ⇧ + cifra = loro (i nomi si adattano: *Tiro* / *Tiro subito*).

| Tasto | Evento (noi) | ⇧ Evento (loro) | Lead / Lag (s) | Descrittori contestuali (⌥) |
|---|---|---|---|---|
| **1** | Tiro | Tiro subito | 8 / 3 | Esito: in porta / fuori / respinto / palo · Da: dentro / fuori area · Parte del corpo: destro / sinistro / testa |
| **2** | Gol | Gol subito | 15 / 8 | Origine: azione / palla inattiva / transizione |
| **3** | Grande occasione | Grande occasione concessa | 10 / 4 | — |
| **4** | Ingresso in area | Ingresso in area subito | 5 / 3 | Modo: passaggio / conduzione / cross |
| **5** | Cross | Cross subito | 5 / 3 | Esito: riuscito / non riuscito · Tipo: dal fondo / dalla trequarti / basso |
| **6** | Linea superata | Linea superata subita | 4 / 3 | Linea: prima / seconda / ultima · Modo: passaggio / conduzione |
| **7** | Cambio gioco | Cambio gioco avversario | 3 / 3 | — |
| **8** | Fallo commesso | Fallo subito | 4 / 3 | Tipo: tattico / normale |
| **9** | Fuorigioco | Fuorigioco avversario | 6 / 2 | — |
| **0** | Cartellino | Cartellino avversario | 6 / 3 | Colore: giallo / rosso |
| **M** | Segnaposto | — | 3 / 3 | promemoria rapido "da rivedere" |

Le **sostituzioni**, i gol e i cartellini arrivano anche dalla fonte dati (pagina Gara) e si possono correggere nell'elenco eventi.

## 5. Descrittori comuni e calcolati

**Comuni a tutti i codici:**
- **Zona**: mini-campo cliccabile **3×5**, cioè tre terzi (difensivo, centrale, offensivo) per cinque corridoi (fascia sx, mezzo spazio sx, centro, mezzo spazio dx, fascia dx).
- **Giocatore**: tasto `/`, poi ricerca per nome o numero tra i giocatori in campo in quel momento.
- **Segnala**: Momento chiave (⌥9) · Per lo staff (⌥0): la clip va nella presentazione.

**Calcolati in automatico (non si taggano):**
- tempo di gioco (1T / 2T) e minuto
- risultato del momento (in vantaggio / pari / in svantaggio)
- parità o superiorità/inferiorità numerica (dalle espulsioni)
- **numero del possesso**: i segmenti consecutivi con la stessa squadra in palla formano un unico possesso, utile per esportare l'azione intera
- durata, e passaggio da una sottofase all'altra (es. costruzione bassa → sviluppo medio)

## 6. Doppia prospettiva applicata ai momenti

Ogni segmento è salvato in forma neutra: **chi ha la palla**, più due "slot" indipendenti:

| Slot | Cosa descrive | Chi lo compila |
|---|---|---|
| Fase di possesso | come attacca chi ha la palla (Q, Z; sottofase facoltativa nella clip) | tagging FP/TP, oppure l'AI dalla zona della palla |
| Fase di non possesso | come difende l'altra squadra (A, X; sottofase facoltativa nella clip) | tagging FNP/TN, oppure l'AI: blocco opposto alla zona della palla dell'altra squadra |

Esempi:
- Analizziamo Casa e premiamo **W (Costruzione bassa)**. Salviamo "possesso Casa, sottofase di possesso = costruzione bassa". Quando analizzeremo l'Ospite, quel segmento comparirà come **FNP** dell'Ospite nel terzo offensivo. Come difendeva l'Ospite (pressing alto o no) resta "da definire", finché non lo indichi tu o l'AI.
- Analizziamo Casa e premiamo **D (Blocco medio)**. Salviamo "possesso Ospite, sottofase di non possesso = blocco medio". Per l'Ospite sarà una **FP contro blocco medio**.
- Premiamo **C (Riaggressione)**. Salviamo "transizione, recupera l'Ospite, reazione di chi ha perso = riaggressione". Per l'Ospite sarà una **TP con riaggressione subita**.

Si convertono anche esiti e descrittori: *Palla persa* ↔ *Recupero palla*, *Tiro* ↔ *Tiro subito*, terzo difensivo ↔ terzo offensivo, sinistra ↔ destra.

L'abbinamento verticale dei tasti (W ↔ S, E ↔ D…) è solo un aiuto di memoria. I due slot restano indipendenti, perché una squadra può costruire dal basso mentre l'altra resta in blocco medio senza pressare.

## 7. Vista d'insieme della pulsantiera

```
 MOMENTI (a durata, esclusivi)                        EVENTI (istantanei, ⇧ = loro)
 ┌─ FP · possesso ──────────────────────────────┐     ┌────────────────────────────┐
 │ Q Rinvio   W Costr.  E Svil.  R Svil. T Gioco │     │ 1 Tiro      2 Gol          │
 │   portiere   bassa     medio    alto   diretto│     │ 3 Occasione 4 Ingr. area   │
 ├─ FNP · non possesso ─────────────────────────┤     │ 5 Cross     6 Linea superata│
 │ A Press.   S Press.  D Blocco F Blocco G Dif. │     │ 7 Cambio    8 Fallo        │
 │   rinvio     alto      medio    basso  p.lunga│     │ 9 Fuorigioco 0 Cartellino  │
 ├─ TP ──────────────────┬─ TN ─────────────────┤     │ M Segnaposto               │
 │ Z Contropiede          │ C Riaggressione      │     └────────────────────────────┘
 │ X Consolidamento       │ V Temporeggiamento   │     ┌────────────────────────────┐
 │                        │ B Ripiegamento       │     │ ZONA: mini-campo 3×5       │
 ├─ PALLE INATTIVE (⇧ = contro) ─────────────────┤     │ GIOCATORE: /               │
 │ Y Corner  U Punizione  I Rimessa  O Rigore    │     │ DESCRITTORI: ⌥1…⌥8, Tab    │
 │ P Calcio d'inizio                             │     │ SEGNALA: ⌥9 chiave, ⌥0 staff│
 ├───────────────────────────────────────────────┤     └────────────────────────────┘
 │ H Gioco fermo                                 │
 └───────────────────────────────────────────────┘
```

### 7.1 Essenziale e Completa (A3, 17/12/2026)

In cima alla pulsantiera due livelli, ricordati tra un avvio e l'altro (predefinito «Essenziale»):
- **Essenziale**: i quattro momenti (FP, FNP, TP, TN), le palle inattive, gioco fermo, Tiro, Gol e Ingresso in area. Nella clip restano aperti sottofase, esito, zona, giocatori, segnala e nota; gli altri descrittori stanno sotto «Altri descrittori (N)» (⌥ + cifra e Tab li raggiungono lo stesso).
- **Completa**: tutti gli eventi, il segnaposto (M) e le sottofasi a cui l'analista ha dato un tasto.

Il livello cambia solo cosa si vede: **tutti i tasti funzionano in entrambi**, e Sportscode, proposte, ordine per importanza e report non lo leggono. Nomi dei pulsanti interi (mai «…»); le sigle (FP, FNP, TP, TN, PI, GF, EV) si spiegano al passaggio del mouse e nella guida (⌘/).

Un momento senza sottofase compare in «Ultimi tag» come «sottofase da scegliere»: sul tag più recente le sottofasi sono già pulsanti, sugli altri le apre un clic. La scelta fa lo stesso cambiamento della clip (un passo di Annulla), e nella clip la sottofase proposta dall'AI porta il segno «AI».

## 8. Personalizzazione

Tutto è modificabile dall'editor della pulsantiera:
- nomi, colori e tasti;
- lead/lag;
- esclusività;
- descrittori contestuali;
- aggiunta o rimozione di codici.

Si possono salvare più modelli (es. "Partita completa", "Solo palle inattive", "Focus transizioni"). Il modello descritto qui è il **predefinito**.
