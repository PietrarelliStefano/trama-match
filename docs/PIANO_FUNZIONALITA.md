# Trama: piano di azione delle funzionalità nuove

Stato al 27/11/2026, su `trama` (`c1907dc`) e `trama-match` (`82ae643`). Origine: analisi dei due repo del 27/11/2026 (documento `mind/ANALISI_2026-11-27.md` del progetto «Sviluppo» su Claude, §2). Lo stesso file sta in `docs/` dei due repo: ognuno esegue i suoi blocchi.

## Obiettivo
Aggiungere le otto funzioni che mancano e non dipendono da ciò che è in attesa (pagamenti, account dei giocatori). Ogni blocco è una specifica breve: prima di scrivere codice Claude Code la espande nel documento di progettazione indicato e la fa approvare.

## Requisiti comuni
- La roadmap dice «prima le correzioni dalla prova sul campo, poi le funzioni nuove»: questo piano parte **dopo** A2, salvo F2 che serve ai colleghi in prova.
- Accessi e limiti nel database (RLS), mai solo nel client. Mai nomi verso l'AI. Dati di minorenni: vedi i rischi di F1 e F4.
- Logica pura nei pacchetti (`method`, `core-data`), con `MemoryCoreData` allineato e test di confronto con le RPC.
- Trama Match: nessun passo indietro su analisi, editor ed export; un video originale non si copia né si modifica.

## Blocchi del repo `trama`

| PR | Funzione | Dipende da | Sessioni |
|---|---|---|---|
| F1 | Convocazione come immagine | — | 1–2 |
| F2 | Rosa da CSV o incollata da Excel | — | 1 |
| F3 | Statistiche di stagione | — | 2 |
| ~~F4~~ | ~~Promemoria per lo staff~~ rimandato (Stefano, 27/11) | — | — |
| F5 | Stato della connessione e dei salvataggi in coda | C2 di `PIANO_CRITICITA.md` | 1 |

### F1 — Convocazione come immagine
- **Obiettivo:** mandare la convocazione su WhatsApp in dieci secondi, senza account dei giocatori.
- **Requisiti:** da Partite › Convocazione, «Condividi»: immagine PNG 1:1 e 9:16 nella grafica «Regia» (avversario, data, ora e luogo del ritrovo, elenco dei convocati, stemma e colore del club da `BoardSettings.brand`), con condivisione di sistema dove c'è e scaricamento altrove. Nessun link pubblico (decisione di Stefano, 27/11).
- **Modello dati:** nessuna tabella e nessuna migrazione: l'immagine nasce sul dispositivo dai dati che lo staff già vede e non passa dal server.
- **Disegno:** in `board-export`, accanto ai cartelli (`cards.ts`): stessi caratteri e token, funzione pura dal documento della convocazione al fotogramma.
- **Casi limite:** più di 25 convocati (due colonne, poi carattere ridotto); nomi lunghi; convocazione cambiata dopo l'invio (l'immagine porta data e ora di creazione); partita senza luogo.
- **Rischio:** l'immagine porta nomi di minorenni e una volta inviata non si ritira. Per questo niente link pubblico; un'opzione «cognome e iniziale» accanto a «nome completo».
- **Accettazione:** test del disegno (nessun testo fuori dal riquadro con 30 nomi); e2e: immagine scaricata nei due formati, nessuna richiesta di rete durante la creazione.
- **Documento:** `docs/SQUAD_BASE.md`, nuova sezione.

### F2 — Rosa da CSV o incollata da Excel
- **Obiettivo:** un collega carica 20 giocatori in un minuto senza il backup di TrainMind.
- **Requisiti:** in Squadra › «Importa o ripristina», file CSV o testo incollato; riconoscimento del separatore e delle colonne (cognome, nome, numero, ruolo, piede, anno di nascita) con abbinamento modificabile; riepilogo prima di importare, come per il backup.
- **Regole:** solo l'anno di nascita (una data completa si riduce all'anno); ruoli tradotti con `roleOf`; doppioni per cognome, nome e anno segnalati, mai sovrascritti.
- **Logica:** pura in `core-data` (accanto a `ical.ts`), con test su file con BOM, punto e virgola, virgolette, righe vuote.
- **Accettazione:** e2e: incolla di 20 righe da un foglio → 20 giocatori in rosa; limite del piano rispettato dal database.

### F3 — Statistiche di stagione
- **Obiettivo:** vedere su una pagina ciò che oggi si registra partita per partita.
- **Requisiti:** Partite › «Stagione»: per giocatore presenze, minuti, gol, assist, ammonizioni, espulsioni, percentuale di allenamenti; diffidati e squalificati in evidenza; per la squadra gol fatti e subiti, punti, andamento. Ordinabile, filtrabile per competizione, con stampa.
- **Modello dati:** nessuna tabella nuova; RPC `season_stats(p_team, p_season)` sui dati di `match_players`, presenze ed eventi, con gli stessi permessi dello staff. Stessa funzione pura in `@trama/method` e in `MemoryCoreData`, con test di confronto.
- **Casi limite:** ospiti di seduta e aggregati fuori dai conteggi di rosa; partite senza risultato; giocatore arrivato a stagione in corso; due competizioni con regole di squalifica diverse.
- **Accettazione:** sui dati dell'e2e i totali coincidono con la somma dei report delle partite.
- **Documento:** `docs/SQUAD_BASE.md`.

### F4 — Promemoria per lo staff (rimandato)
Decisione di Stefano del 27/11: niente per ora. La specifica resta come riferimento.
- **Obiettivo:** «Mancano 2 RPE» e «2 convocati non hanno risposto» arrivano senza aprire «Oggi».
- **Scelta da fare:** email serale (Resend e cron Vercel ci sono già, funziona ovunque) oppure notifiche push della PWA (immediate, ma su iPhone solo con l'app installata e servono chiavi VAPID e una tabella delle sottoscrizioni). Proposta: email adesso, push come secondo passo.
- **Requisiti:** preferenza per utente e per squadra (spento di base), orario scelto; contenuto = le voci di «Da fare» ancora aperte, **solo conteggi, mai nomi**; un collegamento per voce che apre il passo giusto.
- **Modello dati:** tabella `notification_prefs` (utente, squadra, canale, ora); RPC `due_reminders()` eseguibile solo con la chiave segreta, come `beta_digest()`.
- **Casi limite:** niente da segnalare = nessuna email; fuso orario; utente uscito dallo staff; disiscrizione dal collegamento in fondo.
- **Accettazione:** test RLS (nessuno legge le preferenze altrui; la RPC non risponde alla chiave pubblica); test della funzione pura che compone l'email.
- **Documento:** `docs/TRAIN_STAGIONE_E_GIOCATORI.md`, nuova sezione.

### F5 — Stato della connessione e dei salvataggi
- **Obiettivo:** sapere sempre se ciò che vedo è salvato, non solo in modalità campo.
- **Requisiti:** un indicatore unico nella colonna (e nella striscia del telefono): «Salvato», «Salvo…», «Senza rete: 3 modifiche in attesa», «Conflitto» (apre la finestra di C2). Sostituisce i messaggi «Seduta salvata.» sparsi (vedi E4 di `PIANO_ESTETICA.md`).
- **Tecnica:** un solo registro dei salvataggi in corso a cui si iscrivono seduta, piano gara, settimana e coda del campo.
- **Accettazione:** e2e con rete spenta: l'indicatore conta le modifiche e si azzera al ritorno.

## Blocchi del repo `trama-match`

| PR | Funzione | Dipende da | Sessioni |
|---|---|---|---|
| F6 | Export verticale 9:16 e 1:1 | — | 3–4 |
| F7 | Coda notturna tra più gare | — | 2 |
| F8 | Esporta e importa gara | — | 1–2 |
| F9 | Anteprima nella scheda della gara | — | 1 |

### F6 — Export verticale
- **Obiettivo:** clip per reel e storie senza passare da un altro programma.
- **Requisiti:** `SequenceDoc.format` (`16:9` predefinito, `9:16`, `1:1`); per ogni clip una finestra di ritaglio: fissa, oppure agganciata a un punto tracciato, giocatore o pallone (stesso `tracks` delle grafiche, levigata). L'inseguimento c'è dalla prima versione (decisione di Stefano, 27/11); anteprima con il riquadro di ritaglio sul video intero e vista «come uscirà».
- **Ordine di disegno:** grafiche e maschere sul fotogramma intero come oggi → ritaglio → banner, cartelli e lente ridisposti per il formato. Così coordinate, tracciamento e «sotto ai giocatori» non cambiano.
- **Motore:** `render.py` aggiunge il ritaglio per fotogramma dopo la composizione; `plan.ts` manda la finestra come manda `lensFrames`; cartelli e banner ridisegnati da `graphics.ts` nelle misure del formato (riferimento: i cartelli verticali di `board-export`).
- **Casi limite:** finestra che esce dal fotogramma (si ferma al bordo); stacco di regia dentro la clip (la finestra salta, non scivola); dissolvenze tra clip con finestre diverse; fermo immagine; video non 16:9.
- **Accettazione:** test di `plan.ts` e `render.py` su un caso d'oro: stessi fotogrammi in anteprima ed export; un montaggio 16:9 esistente esce identico a prima.
- **Documento:** `docs/PROGETTAZIONE.md`, fase 2.

### F7 — Coda notturna
- **Obiettivo:** «analizza queste tre partite stanotte».
- **Requisiti:** in Gare, «Coda»: elenco ordinabile di lavori di più gare (pre-analisi, proxy, export), sempre uno alla volta; riepilogo al mattino (fatti, falliti con il motivo, durata); il Mac non va in stop finché la coda lavora (`caffeinate`).
- **Modello dati:** coda a livello di `$TRAMA_MATCH_HOME` (file o SQLite proprio), non dentro una gara; lo stato di ogni lavoro resta nel `project.db` come oggi.
- **Casi limite:** app chiusa a metà (riparte dal lavoro interrotto, già previsto da `JobRunner.resume`); video mancante (salta e segnala); disco pieno; modelli assenti (409 come oggi, il lavoro resta in coda).
- **Accettazione:** test del motore con tre gare finte: ordine rispettato, un fallimento non ferma gli altri, riepilogo corretto.

### F8 — Esporta e importa gara
- **Obiettivo:** copia di sicurezza e invio dei casi di taratura senza Terminale.
- **Requisiti:** «Esporta gara» → zip con `project.db`, `cache/analysis`, montaggi e report; mai i video. «Importa gara» → nuova gara con id nuovo; i video risultano mancanti e si ricollegano dal percorso, con il flusso che esiste già.
- **Sicurezza:** all'importazione nomi dei file controllati (niente percorsi che escono dalla cartella), dimensione massima, schema del database portato avanti dalle migrazioni; un archivio di versione più nuova è rifiutato con un messaggio chiaro.
- **Accettazione:** andata e ritorno su una gara di prova: tag, proposte, montaggi e report uguali; un archivio manomesso è rifiutato.

### F9 — Anteprima nella scheda della gara
- **Requisiti:** un fotogramma del primo video (al calcio d'inizio se impostato, altrimenti al 10%) in `cache/poster.jpg`, creato dal `JobRunner` dopo il proxy; rotta `GET /api/projects/{id}/poster`; nella scheda in Gare con i loghi delle squadre quando ci sono.
- **Casi limite:** video mancante (resta l'ultima anteprima), gara senza video (segnaposto con i colori delle squadre).
- **Accettazione:** test del motore; schermata di Gare con tre gare.

## Già in lista, ordine confermato
Export della lavagna in un worker, riordino delle fasi col trascinamento, modelli di spazi (rondo, partita a tema), clip di Match nelle sedute dopo la privacy.

## Ordine
`F2` subito (serve ai colleghi), poi dopo A2: `F1 → F3 → F5`. In `trama-match`: `F9 → F8 → F7 → F6` (dal più piccolo al più grande; F6 è il più utile, ma tocca l'export e conviene farlo con il test d'oro CM4 già in piedi).

Totale: 8 PR, 12–15 sessioni.

## Decisioni prese (27/11/2026, Stefano)
- F1: solo immagine, nessun link pubblico.
- F4: rimandato.
- F6: il ritaglio segue un punto tracciato dalla prima versione.

## Avvio in Claude Code
> Leggi `CLAUDE.md`, `docs/STATO.md` e `docs/PIANO_FUNZIONALITA.md`. Per il blocco F2: scrivi prima la specifica completa nel documento di progettazione indicato (obiettivo, requisiti, modello dati, API, casi limite, criteri di accettazione) e mostramela; dopo il mio sì, implementa su un ramo nuovo con i test dell'accettazione, apri la PR e aspetta la CI. Fermati e chiedi se un caso non è coperto dal piano.

In `trama-match` stessa frase, partendo da F9.
