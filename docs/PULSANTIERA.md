# MatchMind: pulsantiera predefinita

> Stato: **v1 approvata**, da rivedere con l'uso. Fa parte della progettazione ([PROGETTAZIONE.md](PROGETTAZIONE.md)).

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
   - La riga delle lettere in alto (Q-T) è la **fase di possesso**; quella sotto (A-G) è la **fase di non possesso**, con lo stesso ordine dal basso verso l'alto del campo: Q↔A, W↔S, E↔D, R↔F, T↔G.
   - La riga inferiore (Z-B) contiene le **transizioni**.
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

**Transizioni senza sottofase (tag importati).** Chi tagga in Sportscode solo «Transizione+» / «Transizione-» non dice la sottofase. Per questi tag la pulsantiera ha due codici generici, **senza tasto e senza pulsante**: *Transizione positiva* (`transizione_pos`, TP; vista dall'altra squadra «Loro transizione positiva») e *Transizione negativa* (`transizione_neg`, TN; «Loro transizione negativa»). Compaiono come gli altri momenti in timeline, elenco eventi, filtri, export (in XML «TP · Transizione positiva» / «TN · Transizione negativa», riletti uguali), report e montaggio; hanno gli stessi descrittori di TP e TN. In «Personalizza» si può dare loro un tasto: solo allora entrano nella pulsantiera. Quando il video ha la pre-analisi, la coda Proposte suggerisce la sottofase dal tracking, con le regole della gara: TP → Contropiede (palla avanti di almeno *counterM* e nell'ultimo terzo entro *counterS* dal recupero) oppure Consolidamento; TN → Riaggressione (almeno *counterpressPlayers* giocatori entro *counterpressM* dalla palla nei primi 2 s), Ripiegamento (nessuna pressione e baricentro arretrato di almeno 5 m in 5 s) oppure Temporeggiamento (né l'una né l'altro). Accettando la proposta la sottofase suggerita prende il posto del codice generico («Tieni generica» la lascia com'è); «Applica le sottofasi suggerite» lo fa per tutte, con Annulla. Senza pre-analisi, o se nella clip non si vedono palla o almeno 6 giocatori, il tag resta generico.

**Sviluppo senza sottofase (tag importati).** Decisione dell'analista (20 novembre 2026): l'etichetta Sportscode «Sviluppo» non dice se lo sviluppo è medio o alto, quindi entra come codice generico *Sviluppo* (`sviluppo`, FP, possesso, lato attacco; vista dall'altra squadra «Loro sviluppo»), **senza tasto e senza pulsante** come le transizioni generiche, con i descrittori di Sviluppo medio. Si comporta come gli altri momenti (timeline, filtri di «Rivedere», export: in XML «FP · Sviluppo», riletto uguale; report, montaggio). Con la pre-analisi il tracking suggerisce solo tra **Sviluppo medio** e **Sviluppo alto**, mai Costruzione bassa: conta il tempo della clip in cui la squadra ha la palla (possesso del tracking, con le regole della gara; esclusi replay e gioco fermo) e quanto di quel tempo la palla sta nella zona alta (dalla soglia «Sviluppo alto da», *finalThirdStartM*, 70 m di base). Almeno metà → Sviluppo alto, altrimenti Sviluppo medio; il motivo dice la quota («palla nella zona alta (oltre 70 m) per il 64% della clip») e, se la palla è stata soprattutto sotto «Costruzione bassa fino a» (*buildUpEndM*), lo segnala. Resta generico se la clip è per lo più un replay, se si vedono meno di 6 giocatori della squadra, se secondo il tracking la squadra non ha la palla o se la palla si vede per meno del 30% del possesso. Accetta come…, «Tieni generica» e «Applica le sottofasi suggerite» funzionano come per le transizioni. Nell'importazione per etichetta «Sviluppo» → *Sviluppo* (proposto); «Costruzione alta» resta Sviluppo medio, «Rifinitura» e «AttaccoPorta» restano Sviluppo alto da confermare; un abbinamento già salvato (per esempio «Sviluppo» → Sviluppo medio, il predefinito di prima) resta salvato e si può cambiare.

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
| Sottofase di possesso | come attacca chi ha la palla (Q-T, Z-X) | tagging FP/TP, oppure l'AI dalla zona della palla |
| Sottofase di non possesso | come difende l'altra squadra (A-G, C-B) | tagging FNP/TN, oppure l'AI dal tracking |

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

## 8. Personalizzazione

Tutto è modificabile dall'editor della pulsantiera:
- nomi, colori e tasti;
- lead/lag;
- esclusività;
- descrittori contestuali;
- aggiunta o rimozione di codici.

Si possono salvare più modelli (es. "Partita completa", "Solo palle inattive", "Focus transizioni"). Il modello descritto qui è il **predefinito**.
