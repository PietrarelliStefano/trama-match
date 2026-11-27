# Trama: piano di azione dei miglioramenti estetici

Stato al 27/11/2026, su `trama` (`c1907dc`) e `trama-match` (`82ae643`). Origine: analisi dei due repo del 27/11/2026 (documento `mind/ANALISI_2026-11-27.md` del progetto «Sviluppo» su Claude, §3). Continua il piano 2.0 (T1–T11 fatti): stesse regole, stessa lista di controllo. Lo stesso file sta in `docs/` dei due repo: ognuno esegue i suoi blocchi.

## Obiettivo
Chiudere le incoerenze rimaste dopo il piano 2.0 e portare Trama Match alla stessa forma della suite. Solo aspetto: nessuna funzione, rotta, dato o scorciatoia cambia.

## Requisiti comuni
- Le regole del linguaggio 2.0 restano: titoli in minuscolo, righe al posto dei riquadri, **una sola azione ambra** per schermata, blu solo per il focus.
- Pagine solo con componenti di `@trama/ui`; ciò che manca si aggiunge lì, con la voce nel catalogo e il test. `styles.css` può solo calare (`styles-budget.json` abbassato a ogni PR).
- Trama Match: tiene i suoi componenti, sulla stessa specifica di `@trama/ui` (decisione del 23/11). Pulsantiera, scorciatoie, timeline, export e PDF identici.
- Schermate prima e dopo a 1280 e 390 px in ogni PR.

## Blocchi del repo `trama`

| PR | Contenuto | Uscita | Sessioni |
|---|---|---|---|
| E1 | Intestazione di pagina e titoli di sezione unici | una sola forma in tutte le pagine | 1 |
| E2 | Azioni: una sola ambra, pulsanti AI senza bordo blu | regola controllata dall'e2e | 1 |
| E3 | Settimana e prontezza | nomi leggibili, prontezza su una riga | 1–2 |
| E4 | Pannello della seduta | stato di salvataggio discreto, squadre leggibili | 1 |
| E5 | Telefono: elenchi compatti, schede, avvisi | rosa di 24 giocatori in meno di 5 schermate | 1–2 |
| E6 | Libreria, miniature, grafico del carico | schede allineate, miniature uguali | 1 |
| E7 | Modalità campo leggibile all'aperto | testo ≥ 16 px, comandi a tutta larghezza | 1 |
| E8 | `Select` della suite su computer, menu nativi sul telefono | nessun `<select>` nativo sopra il punto di rottura del telefono | 1–2 |

### E1 — Intestazioni
- Oggi convivono due forme: «Settimana», «Lavagne» (minuscolo, briciola grigia «Train · U19 Prova») e «PARTITE», «ROSA», «LIBRERIA» (maiuscolo, briciola colorata). La regola 2.0 è il minuscolo: tutte le pagine passano a `PageHeader` con la prima forma; il colore del prodotto resta solo nel segno accanto alla briciola.
- Titoli dei riquadri: «PRONTEZZA DI OGGI», «LIBRERIA ESERCIZI», «PARTITE» come «Carico della settimana», con `Section`.
- Accettazione: il conteggio `uppercase` di `styles-budget.json` cala; un controllo e2e legge il titolo di ogni pagina e fallisce se è in maiuscolo.

### E2 — Azioni
- Pulsanti dell'AI («Proponi la settimana con l'AI», «Crea con l'assistente»): via il bordo blu fisso, che sembra un focus; variante con l'icona dell'assistente e bordo neutro. Il blu resta solo all'anello di focus.
- Lavagna: oggi «Presenta» e «Riproduci» sono entrambi ambra e «Riproduci» compare due volte. Deciso (Stefano, 27/11): ambra a «Riproduci» sul campo (l'azione più usata), «Presenta» neutro, il selettore in alto diventa «Modifica / Anteprima».
- Settimana: quattro pulsanti di pari peso più «…». Restano visibili «Proponi la settimana» e «Condividi»; «Partita della settimana» e «Copia e modelli» nel menu «…».
- Accettazione: controllo e2e «al massimo un pulsante ambra visibile per schermata» su tutte le pagine del giro.

### E3 — Settimana e prontezza
- Schede dei giorni: nomi degli esercizi su due righe prima del taglio (oggi «Attivazione: …»); il titolo non ripete il giorno MD già nell'etichetta.
- Prontezza: nome su una riga, stato come etichetta (`StatusDot` + testo), un'azione unica «Registra i consensi mancanti» al posto di un pulsante per giocatore.
- Riquadro «previsto sul fatto della settimana prima»: testo riscritto («rispetto alla settimana scorsa»), trattino sostituito da «nessun dato».

### E4 — Pannello della seduta
- «Seduta salvata.» da riquadro a tutta larghezza a pallino «Salvato alle…», come nella lavagna.
- Squadre: «A · D1 · C0 · A1» diventa «1 difensore · 1 attaccante» o porta una legenda; il menu «↔» per giocatore diventa «Sposta in…».
- Titoli interni («Squadre», «Esercizi») con `Section`; azioni in testa: una principale («In campo»), le altre in riga neutra, «Duplica su…» nel menu.

### E5 — Telefono
- Rosa e convocazione: riga compatta (numero, nome, stato) alta al massimo 56 px, che si apre al tocco per ruolo, nota e risposta. Oggi ogni giocatore occupa circa 220 px.
- Schede del prodotto in alto: sfumatura sul bordo destro quando scorrono, mai parole tagliate senza segnale.
- Avvisi a comparsa: uno alla volta, sopra la barra di navigazione, il nuovo sostituisce il precedente; mai sopra un campo di testo attivo.
- Accettazione: e2e a 390 px con 24 giocatori: altezza della pagina Rosa sotto 4.000 px; bersagli ≥ 44 px invariati.

### E6 — Libreria, miniature, grafico
- Scheda dell'esercizio: «Elimina» dentro un menu «…» accanto a «Modifica» ed «Etichette» (oggi una «×» che va a capo da sola); via «senza etichette» ripetuto su ogni scheda; pulsante «Crea con l'assistente» alto come il campo.
- «Da fare» in Oggi: testo, data e «Aggiungi» su una riga.
- Miniature delle lavagne: riquadro fisso 16:9 con il campo centrato (`PitchThumb`).
- Grafico del carico: valore sopra ogni barra, barre larghe quanto la colonna, giorno partita come colonna e non come lineetta.

### E7 — Modalità campo
- Etichette da 11–12 a 16 px, testo dell'esercizio 18 px, cronometro dominante, «Pausa» e «Da capo» a tutta larghezza, velocità nel menu. Offline invariato.

### E8 — `Select`
- Deciso (Stefano, 27/11): componente della suite su computer, menu nativo sotto il punto di rottura del telefono, dove il selettore di sistema è più comodo. Un solo componente in `@trama/ui` che sceglie da sé; tastiera completa (frecce, Invio, Esc, ricerca per lettera) e voce nel catalogo.

## Blocchi del repo `trama-match`

| PR | Contenuto | Uscita | Sessioni |
|---|---|---|---|
| ~~EM1~~ | ~~Unire la PR #18~~ **fatto** il 27/11 (`a46c0ed`); da vedere nella finestra del Mac | `main` con i token 2.0 nelle forme | — |
| EM2 | Forme: raggi dai token (angoli vivi), titoli e numeri in Barlow Condensed, marchio «T» ambra in testata, icone `lucide-react` al posto dei simboli Unicode | Gare, Gara, Analisi, Editor affiancabili alla suite | 1–2 |
| EM3 | Dialog, DateField, paletta ⌘K e pulsanti sulla specifica di `@trama/ui` | stesso aspetto e stessa tastiera della suite | 1–2 |
| EM4 | Gara: «Imposta il calcio d'inizio» una sola volta, dove si agisce; «non impostato» in Inter, monospace solo per i codici tempo | un solo avviso per pagina | 1 |
| EM5 | Editor: istruzioni dietro un «?», strumenti con nome intero e tasto nel suggerimento, niente etichette troncate | colonna destra libera a montaggio vuoto | 1 |
| EM6 | Gare: griglia a tutta larghezza; l'anteprima del video arriva con F9 di `PIANO_FUNZIONALITA.md` | nessuna colonna vuota a 1440 px | 1 |

Vincoli: `lucide-react` entra come dipendenza inclusa nel pacchetto (l'app funziona offline); `styles/tokens.test.ts` resta verde; i test di `analysis/`, `ai/` ed `editor/` non si toccano. Da vedere nella finestra del Mac prima del merge (WKWebView).

## Ordine
`E1 → E2`, poi `E3…E8` in parallelo (E3 ed E4 dopo C2 di `PIANO_CRITICITA.md`: toccano gli stessi file). In `trama-match`: `EM2 → EM3` dopo CM2, poi `EM4…EM6` in parallelo.

Totale: 13 PR da fare (EM1 già chiusa), 13–18 sessioni.

## Lista di controllo di ogni PR
- e2e e test del pacchetto verdi; contrasto ≥ 4,5:1 e bersagli ≥ 44 px ancora misurati
- schermate prima e dopo a 1280 e 390 px, tema scuro e chiaro
- una sola azione ambra; nessun titolo in maiuscolo; nessun colore scritto a mano
- tastiera: Tab, Esc, focus blu visibile
- `styles-budget.json` abbassato; `docs/STATO.md` aggiornato

## Decisioni prese (27/11/2026, Stefano)
- E2: nella lavagna resta ambra «Riproduci» sul campo.
- E8: `Select` della suite su computer, nativo sul telefono.

## Avvio in Claude Code
Repo `trama`:
> Leggi `CLAUDE.md`, `docs/STATO.md`, `docs/BRAND.md` e `docs/PIANO_ESTETICA.md`. Esegui il blocco E1: solo aspetto, nessuna funzione o rotta cambia. Prima lancia l'e2e con `SHOTS` per le schermate di partenza, poi lavora, rilancia e allega prima e dopo alla PR. A PR unita aggiorna `docs/STATO.md` e passa al blocco successivo. Fermati e chiedi se un caso non è coperto dal piano.

Repo `trama-match`: stessa frase, partendo da EM2, con `docs/PIANO_ESTETICA.md` e la specifica dei componenti in `vendor/trama/`.
