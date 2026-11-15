# Analisi di UI/UX e dell'algoritmo di analisi video

Revisione del 15 novembre 2026 sul commit `1e144da`, senza modifiche al programma. Quattro revisioni: interfaccia di
Gare/Gara/Analisi, interfaccia di Editor/Export/Report con la coerenza tra le pagine, algoritmo di visione del motore,
logica a valle (proposte, classifica, metriche, report). L'interfaccia è stata percorsa nel browser di prova (Chromium,
1180×720 e 1440×900), non nella finestra del Mac. I numeri dell'algoritmo sono misurati sui dati aperti Metrica
(partita 1 per tarare, 2 e 3 per verificare, tracking peggiorato «come da video»), non su un video vero.
I prototipi usati per le misure sono in `scripts/eval/prototipi/` (non fanno parte dell'app).

Sforzo: S = ore, M = un giorno circa, L = più giorni.

## Parte 1: UI/UX

### 1.1 Cosa rallenta il lavoro di tutti i giorni

| # | Dove | Cosa succede all'analista | Proposta | Sforzo | Impatto |
|---|---|---|---|---|---|
| U1 | Analisi | Le formazioni tolgono spazio alla pulsantiera: si vedono 14 pulsanti su 47 a 1180×720, 21 anche a 1728×1050; gli eventi a cifre non si vedono mai senza scorrere | Riquadro formazioni richiudibile (stato ricordato, chiuso sotto 900 px di altezza); pulsantiera compatta su 3 colonne | S/M | alto |
| U2 | Analisi | Nessun segnale di registrazione vicino al video: chi tagga guarda il video e non sa se il tasto è stato preso | Etichetta sul player («● Costruzione bassa 0:07») e un lampo di 1 s per gli eventi («Tiro ✓») | S | alto |
| U3 | Proposte | «Accetta tutte» senza conferma: un clic ha accettato 396 proposte, 266 dell'AI mai guardate | Conferma sopra 20 elementi, messaggio «396 accettate · Annulla», pulsante in un menu «⋯» | S | alto |
| U4 | Proposte a 1180 | Contenuto tagliato a destra («Per importa…», «eff. 60%»); intestazione e azioni scorrono via; 401 righe tutte nella pagina | `min-width: 0`, intestazione fissa, elenco virtualizzato | S/M | alto |
| U5 | Gara | «Imposta qui» del calcio d'inizio sovrascrive con un clic: tutti i minuti e gli eventi ESPN si spostano | Conferma se il valore c'è già, o «Annulla» per 10 s | S | alto |
| U6 | Editor | Dopo «Fermo immagine» la testina resta sulla clip prima: il disegno finisce sulla clip, dura 1 s e sparisce | Testina dentro il fermo dopo l'inserimento; una grafica sul fermo dura tutto il fermo | S | alto |
| U7 | Editor | «Titolo» e «Cartello» si creano ma il viewer mostra un'altra clip: si scrive senza vedere | Testina sul cartello appena creato; «Titolo» in testa alla sequenza | S | alto |
| U8 | Editor, inspector | Un cerchio ha 32 controlli in 834 px su 504 visibili: «Segui il giocatore» ed «Elimina» sempre sotto la piega | Tre gruppi richiudibili (Aspetto · Tempi · Segui), «Segui» in alto; avviso «Traccia i giocatori» anche per Cerchio e Faretto | M | alto |
| U9 | Editor, strumenti | 13 icone senza etichetta né tasto; lo strumento si spegne dopo ogni disegno (5 frecce = 5 ritorni alla barra) | Tasti per gli strumenti, ⇧ o doppio clic = strumento bloccato fino a Esc, nome sotto l'icona da 1440 in su | S | alto |
| U10 | Report a 1440 | Modulo e anteprima a 572 px ciascuno: la tabella Rosa ha 14 colonne illeggibili («Pierluig», «199!») | Divisore trascinabile, «Nascondi anteprima», colonne Giocatore/Ruolo a larghezza minima | M | alto |
| U11 | Report, modulo | 587 campi, 4.788 px con i pannelli aperti; aprire un pannello non sposta l'anteprima | Indice fisso delle sezioni, un pannello alla volta, l'anteprima scorre alla sezione in modifica | M | alto |
| U12 | Regole, Pesi | Esc chiude la finestra perdendo le modifiche (provato sulle Regole) | «Hai modifiche non salvate» | S | medio |
| U13 | Eventi | ↑/↓ non scorrono i tag (↓ abbassa la velocità, scorciatoia non documentata) | ↑/↓ = tag precedente/successivo nella scheda Eventi | S | medio |
| U14 | Gara | Colonna sinistra lunga 1.795 px: rose, dati esterni e Sportscode sotto la piega, nomi tagliati; l'esito dell'importazione finisce coperto dalla barra | Schede «Video · Rose · Dati esterni», esito come avviso in alto | M | medio |
| U15 | Scelta file | Parte sempre dalla Home, ricorda la cartella solo nella sessione | Collegamenti a Video, Scrivania, Download; ultima cartella per tipo di file; trascinamento del file | S | medio |
| U16 | Export | Niente «Annulla» né passo in corso; percentuale non lineare; uscendo dalla pagina nessun segnale di fine; errore in inglese con una cartella inesistente | Annulla, testo del passo, pallino sulla scheda Export, controllo della cartella prima di partire | M | medio |
| U17 | Editor | Cursore sempre uguale sopra disegni e maniglie (8 px); barre delle grafiche da 18 px con testo troncato; nel Bin 3 clip visibili su 135 e niente selezione multipla | Cursori secondo cosa c'è sotto, maniglie da 12 px, barre da 22–24 px, ⇧-clic nel Bin | S | medio |
| U18 | Inspector del tag | La griglia Zona spinge Giocatori, Segnala, Nota ed Elimina sotto la piega | Zona a 150 px accanto a Origine, nota sempre visibile | S | medio |
| U19 | Report a 1180 | L'anteprima sta sotto il modulo, lunga 13.170 px | Sotto 1200 px schede «Modifica / Anteprima» | S | medio |

### 1.2 Chiarezza e coerenza

- **Gergo dell'ordine per importanza** (impatto alto, M). La riga dice «n. 1 … eff. 60%», la motivazione «Punti di forza n. 3 · Costante poco efficace · … · la più tipica · questa: primo contatto vinto · efficacia 60%»: due «n.» diversi e «punto di forza» insieme a «poco efficace». Proposta: riga = posto + minuto + esito a parole + barra dell'efficacia; motivazione su tre righe con etichetta (Situazione / Si ripete / Questa clip); «Situazioni ricorrenti» come filtri cliccabili. In Eventi, «Ordina per importanza» mostra solo i minuti: sembra un ordine a caso.
- **Affidabilità che non distingue**: 266 proposte AI tutte ≥ 70%, quindi «Scarta le 0 < 70%». Coincide con quanto misurato nella parte 2: il punteggio non dice se la proposta è giusta.
- **Silenzi dopo le azioni**: Esporta chiude la finestra senza dire dove è il file, Canc elimina senza «Eliminato · ⌘Z», accetta/scarta senza riscontro. Un solo componente di avviso per tutta l'app.
- **Scorciatoie**: la finestra dice «← → un fotogramma», in Analisi sono ±2 s, nell'editor ±1 s. Le scorciatoie dell'editor (S, F, P, Esc, Canc) non compaiono. La finestra si apre solo dal menu del Mac: nel browser è irraggiungibile (serve «?»).
- **Parole**: «montaggio» e «sequenza» per lo stesso oggetto; «Rimuovi», «Togli», «Elimina» e ✕ per togliere; date in quattro formati; «Goal» nel PDF e «Gol» nel modulo; «Altro» al posto di «Partita intera»; tre pulsanti (Cartello, Titolo, Formazione) per tre cartelli.
- **Messaggi non per l'analista**: «installali con ./scripts/install-ai.sh», «Maglie non distinte: servono più inquadrature» su dati importati, valori non arrotondati («Uscita (s) 0.0004474391»).
- **Report**: l'elenco è globale (nella gara della Roma compaiono quelli di «Team A») e tutti hanno lo stesso nome e la stessa data; il menu del Mac ha «Analisi» ma non «Montaggio» né «Report».
- **Sportscode**: reimportare tag già confermati crea 135 doppioni in coda senza avviso.
- Da controllare sul Mac: un errore 502 in console a ogni apertura di Analisi su una gara ESPN (probabilmente la ricerca FotMob, bloccata qui).

### 1.3 Il PDF del report rispetto al modello dell'analista

- L'anteprima è un foglio continuo in un font, il PDF sono 15 pagine in un altro: non si vedono salti pagina né vuoti. Proposta: pagine A4 vere nell'anteprima (M, alto).
- Pagine semivuote (pagina 3 con 4 righe, pagina 8, pagine 11–14 con una gara senza video al 40% della pagina e un riquadro vuoto); nel modello ogni pagina è piena. Due gare per pagina senza pre-analisi.
- Titoli rimasti soli in fondo alla pagina; mappe piccole (35% della larghezza) con didascalia minuscola di lato, mentre nel modello sono due campi affiancati a tutta larghezza col commento sotto.
- Font più largo di quello del modello (sembra un documento tecnico); etichette sovrapposte nelle formazioni; «->» invece di «→»; intestazione sfumata invece di due bande coi colori delle squadre.
- Nel modulo delle palle inattive le intestazioni di riga sono campi troncati («IN BATTUT») e la colonna «Contro» è tagliata.

### 1.4 Idee più grandi, da decidere insieme

1. **Analisi in due modalità**: «Taggare» (pulsantiera compatta, ultimi 5 tag, formazioni richiudibili) e «Rivedere» (un solo elenco di Eventi e Proposte con filtro Confermati / AI / Importati e ordine tempo / affidabilità / importanza). Regole, Pesi, Qualità e pre-analisi in un pannello «Impostazioni AI». (L)
2. **Modalità «Disegna» nell'editor**: sul fermo, video a tutta larghezza, strumenti con tasti, barra compatta sopra il disegno, inspector completo solo su richiesta. Assorbe U6, U8, U9, U17. (L)
3. **Report modificabile sull'anteprima**: clic su tabella o commento nella pagina A4 apre lì la modifica. Toglie la doppia colonna e i 587 campi. (L)
4. **Centro lavori unico** nell'intestazione (pre-analisi, importazioni, export, PDF) con avanzamento e annulla. (M)
5. **Regole e Pesi su due livelli**: 6–8 valori essenziali con lo schema del campo, il resto sotto «Avanzate». (M)
6. **Prossimo passo sulla scheda della gara** («Imposta il calcio d'inizio» → «Pre-analisi» → «397 proposte da rivedere») e **paletta comandi ⌘K**. (M)
7. **Una sola barra di navigazione in alto**: oggi intestazione e barra in basso prendono il 14% dell'altezza a 720 px. (M)

### 1.5 Cosa regge
Conferme su «Elimina gara» e «Rimuovi video», annulla su eliminazioni e accettazioni, campo data, focus visibile, coda Proposte tutta da tastiera, abbinamenti Sportscode ricordati, stato del pulsante Banner, etichette Video/Grafiche. Tempi buoni: nuova gara in 5 azioni, «Proponi i tag» 1,9 s, ordine per importanza 0,3 s, export di 27 s a 1080p in 16 s.

## Parte 2: algoritmo di analisi video

### 2.1 Come lavora oggi la pre-analisi (motore)

Il video viene letto a 5 immagini al secondo e ridotto da 1080p a 1280×720; il rilevatore lavora poi a 640 px di larghezza. Un giocatore di 30×70 px diventa circa 10×23 px, il pallone circa 3 px. Il pallone si cerca su due ritagli più grandi solo se sul fotogramma intero non c'è nessun candidato, e si sceglie fotogramma per fotogramma, senza traiettoria. La calibrazione parte da quella precedente, la adatta alle linee bianche e usa la rete dei punti del campo almeno ogni secondo. Il tracker associa per vicinanza dei piedi, senza aspetto né squadra. Alla fine: replay, ricollegamento delle tracce, due colori di maglia per tutta la partita.

### 2.2 Cosa migliorare nella visione

| Stadio | Problema | Proposta | Guadagno (fiducia) | Sforzo | Come si misura |
|---|---|---|---|---|---|
| Rilevamento | Si butta la risoluzione: giocatori lontani e pallone quasi invisibili | Due ritagli quadrati dal 1080p sempre, o rete riesportata a 960/1280 | alto in direzione, entità da misurare | S | set d'oro; palla vista %, persone per campione |
| Pallone | Ritagli saltati se l'unico candidato viene poi scartato; nessuna traiettoria | Ritagli anche in quel caso; traccia in metri con filtro e buchi interpolati, marcati «stimata» | medio | M | tiri e cross ESPN, `metrica_rules.ts` |
| Frequenza | A 5 al secondo un tiro ha 4 campioni: almeno 2 visti nel 35–60% dei casi | 10–12,5 al secondo solo per il pallone quando è veloce o perso (66–85%); la decodifica costa quasi uguale | alto sul volo | M | stesso |
| Tracciamento | Niente squadra né conferma nel costo; i rilevamenti deboli buttati prima | Termine di squadra, filtro di Kalman, secondo stadio coi rilevamenti deboli | medio (in simulazione squadra sbagliata 11,5% → 0,9%) | S–M | coppie «stesso giocatore sì/no», `relink.py` |
| Squadre | Un solo raggruppamento per tutta la partita (sole e ombra); la traccia non si divide se la maglia cambia | Divisione sul cambio stabile di colore; centri per tempo; meno peso alla luminosità | medio | S | set d'oro |
| Calibrazione | Dove le linee non combaciano resta quella dei soli punti (errore mediano 4,7 m in prova, contro 0,25 m con le linee); nessuna coerenza nel tempo; qualità non salvata | Salvare la qualità; scartare o ripropagare quelle incoerenti coi vicini; levigare per inquadratura; poi modello di camera a posizione fissa | alto dove conta: 3 m = 14% di fasce sbagliate | S → L | set d'oro in metri |
| Posizioni | Grezze: errore di velocità 1,1 m/s, distanza percorsa 3,2 volte il vero | Levigatura per traccia, salvando grezzo e levigato | alto (0,47 m/s, 1,02×) | S | Metrica peggiorata |
| Tempi | Parte non neurale 100–140 ms a campione, di cui metà nell'adattamento alle linee (262 valutazioni) | Derivate esatte invece che numeriche; conversione dei colori una volta sola; salvataggio a segmenti | stima 3–5× sulla parte non neurale | S–M | tempo sul Mac |
| Tagli di regia | Ogni falso taglio azzera tutto; mai contati | Contarli sulla telecamera tattica (attesi circa 0) e confermarli col movimento della camera | da misurare | S | zip della gara |

Scoperta utile: con rilevamenti perfetti il tracker tiene una traccia 23–34 s, non 2,6. Le tracce corte sul video vero vengono quindi da rilevamenti che cadono, falsi tagli o movimento della camera, non dalla logica di associazione né dai 5 al secondo: va diagnosticato sul file della gara.
Licenze: rilevatore e rete dei punti hanno la stessa famiglia del modello delle sagome (già segnalato); da rivedere solo se MatchMind venisse distribuito.

### 2.3 Cosa migliorare nella logica a valle

Anche col tracking perfetto mancano un terzo dei tiri e metà dei cross: una parte grossa del limite è nelle regole, non nel pallone.

| # | Problema | Proposta (provata in prototipo) | Risultato sulle partite di verifica, come da video | Sforzo |
|---|---|---|---|---|
| L1 | Velocità dei giocatori da due campioni a 1 s: errore 0,54 m/s, «fermi» riconosciuti 46% | Retta ai minimi quadrati su ±1 s per traccia | errore 0,26, fermi 81%; gioco fermo preso 86 → 93%, primi 3 s 82 → 88% | S |
| L2 | Ingresso in area: servono due campioni di fila, persi coi buchi del pallone | Ingresso a cavallo di un buco (≤2,5 s) | trovati 48 → 64%, precisione uguale | S |
| L3 | Possesso da due tocchi: il 61–66% del tempo sbagliato è nei 3 s dopo un cambio | Possesso probabilistico a due stati | tempo giusto 87,6 → 91,3%; recuperi giusti 75 → 85%; transizioni 88 → 92% | M |
| L4 | Tiri: oltre metà dei falsi è palla di chi difende (retropassaggi, rinvii) | Niente tiro se chi difende ha il possesso da ≥3 s | precisione 47 → 55%, trovati 41 → 38% | S |
| L5 | Fasi: il 27,5% dei secondi è entro 3 m da una soglia e lì l'etichetta cambia nel 38–46% dei casi | Abbassare il punteggio e dirlo nella motivazione («al limite tra blocco medio e basso») | il restante 72% cambia meno del 5% | S |
| L6 | Il punteggio degli eventi misura la visibilità, non la correttezza (≥0,90: giusti 47%) | Punteggio dai margini della regola, tarato sulla partita 1 | stimato | M |
| L7 | Situazioni ricorrenti: il numero di gruppi viene dalla soglia, non dai dati (13 gruppi anche rimescolando le clip); «costante efficace» è in buona parte circolare perché l'esito sta nella distanza | Esito fuori dalla distanza; percorso dei soli primi 3–4 s; un gruppo vale solo se supera il caso | meno costanti, più vere (stimato) | M |
| L8 | Passaggi non riconosciuti | Passaggi dai cambi di velocità del pallone | col tracking buono 81% trovati e 94% giusti; da video 60% e 72% | L |

Tutto insieme (L1–L4), come da video: tiri 55% giusti e 39% trovati, ingressi 84% e 62%, transizioni 93%, gioco fermo 93%.
Provato e scartato: soglie delle fasi relative alla partita o con isteresi (non reggono), controllo del lato di chi calcia, premio al «calcio» nel possesso.

### 2.4 Difetti trovati (da correggere comunque)

1. **Report, arrivo dei cross** (`report/zones.ts:173`): l'«arrivo» è quasi sempre il punto di chi crossa (errore mediano 17,8 m). La mappa oggi è sbagliata.
2. **Palle inattive, giocatori in area** (`ai/patterns.ts:876`, `:635`): si contano le tracce, non i giocatori: +1 attaccante e +2 difensori con le tracce spezzate.
3. **Report, nomi sulle posizioni medie** (`report/formations.ts:158`): anche col tracking perfetto il posto è del suo giocatore più frequente solo nel 64–71% dei campioni. I pallini vanno dichiarati come posti, coi nomi solo dove sono stabili.
4. **Report, modulo ricavato** (`formations.ts:137`): sempre 3 o 4 linee, con risultati come «1-6-2-2» che cambiano col rumore.
5. **Regole della gara ignorate** (`report/zones.ts:137`, `formations.ts:245`, `compute.ts:45`, `ai/patterns.ts:600`): usano i predefiniti invece delle regole della gara.
6. **Memoria del report** (`report/report.worker.ts:21`): tutte le gare insieme, circa 1–1,3 GB con 5 gare (stimato); una alla volta ne bastano circa 250 MB.
7. **Confronto con ESPN** (`ai/quality.ts:110`): abbinamento molti a molti che gonfia precisione e richiamo di 4–5 punti.
8. **Palle inattive** (`report/setPieces.ts:119`, `:53`): punizioni di lato ignoto contate tra le laterali; saltatori + limite + copertura possono non sommare a 9.
9. **Strumento di misura** (`scripts/eval/patterns.ts:461`): il rumore non spezza le tracce, quindi sottostima il difetto 2.

## Parte 3: ordine consigliato

**Primo blocco (ore, rischio basso, tutto misurabile qui)**
- Interfaccia: U1–U7, U9, U12, U13 e i silenzi dopo le azioni.
- Algoritmo: i difetti 1, 2, 5, 6, 7, 8 e i miglioramenti L1, L2, L4, L5.
- Report: titoli non separati dalle mappe, pagine semivuote, etichette sovrapposte.

**Secondo blocco (un giorno a voce)**
- Interfaccia: inspector dell'editor a gruppi (U8), Report con indice e anteprima a pagine (U10, U11), gergo dell'ordine per importanza, parole uniformi, Export con annulla.
- Algoritmo: possesso probabilistico (L3), punteggio che dice se la proposta è giusta (L6), situazioni ricorrenti senza circolarità (L7), posti nelle formazioni del report.
- Visione senza modelli nuovi: ritagli del pallone, divisione delle tracce sul colore, squadra nel tracciamento, qualità della calibrazione salvata e filtrata, levigatura delle posizioni, tempi.

**Terzo blocco (da decidere con l'analista)**
- Le idee grandi dell'interfaccia (due modalità in Analisi, modalità «Disegna», report modificabile sull'anteprima).
- Visione: rilevamento dal 1080p e pallone a 10–12,5 al secondo, poi modello di camera e modello del pallone dedicato.

## Parte 4: cosa serve dal Mac per decidere

La visione non si può giudicare senza video. Tutto questo si fa sul Mac inviando solo numeri o piccoli file:
1. **Lo zip solito** di Frosinone–Sassuolo (`project.db` + `cache/analysis/`): dà tempi, tagli al minuto, persone per campione, buchi del pallone, e l'uscita di `scripts/eval/relink.py`.
2. **Tempi dei modelli sul Mac** (uno script da scrivere in `scripts/eval/`): dice se la pre-analisi può lavorare a risoluzione piena in tempi accettabili.
3. **Un «set d'oro»** di circa 200 fotogrammi etichettati (versione ridotta: 60 coi riquadri, 200 con la sola calibrazione): l'unico modo per misurare rilevamento, squadre ed errore di calibrazione in metri. Lo script di estrazione è da scrivere.
4. **100 coppie «stesso giocatore sì/no»** per la purezza delle tracce.
5. **Una clip di 10 minuti** analizzata due volte (com'è ora e a risoluzione piena) per confrontare tempi e numeri.
6. Dall'analista: 15–20 minuti di revisioni in coda (soglie dei blocchi) e una scelta sulle situazioni ricorrenti (gruppi per situazione di partenza, meno numerosi, oppure come ora).
