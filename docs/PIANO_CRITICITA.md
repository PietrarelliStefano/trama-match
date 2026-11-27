# Trama: piano di azione delle criticità

Stato al 27/11/2026, su `trama` (`c1907dc`) e `trama-match` (`82ae643`). Origine: analisi dei due repo del 27/11/2026 (documento `mind/ANALISI_2026-11-27.md` del progetto «Sviluppo» su Claude, §1). Lo stesso file sta in `docs/` dei due repo: ognuno esegue i suoi blocchi.

## Obiettivo
Chiudere tutte le criticità dell'analisi, dalle alte alle basse, senza cambiare funzioni, rotte o formati dei documenti (`board/n`, `session/n`).

## Requisiti comuni
- Un ramo e una PR per blocco, merge solo con CI verde; una worktree per sessione, mai `git stash`.
- Migrazioni solo aggiunte in coda; prima di ogni `db:push`: `db:dump`, poi `db:restore-check`.
- Stringhe in `it.ts`, colori solo dai token, `styles.css` può solo calare.
- Ogni blocco aggiorna `docs/STATO.md`; ciò che cambia una regola aggiorna anche `CLAUDE.md`.
- C1 e C2 vanno chiusi **prima** della prova sul campo A1.

## Blocchi del repo `trama`

| PR | Priorità | Contenuto | Uscita | Sessioni |
|---|---|---|---|---|
| C1 | alta | Limiti dell'AI: dimensione del corpo, schema di `context`, conteggio dei token prima della chiamata | una richiesta gonfiata è rifiutata prima di arrivare al modello | 1 |
| C2 | alta | Versione sui salvataggi (seduta, piano gara, settimana) e rilettura al ritorno in primo piano | due dispositivi non si sovrascrivono in silenzio | 2 |
| C3 | alta | `jspdf` ≥ 4.2.1 | `pnpm audit --prod` senza avvisi; PDF dell'e2e uguali | 1 |
| C4 | media | Intestazioni di sicurezza in `apps/web/vercel.json` | CSP attiva sull'anteprima Vercel senza errori in console | 1 |
| C5 | media | e2e in CI; test d'integrazione con i due account di prova | job e2e verde su ogni PR | 1 |
| C6 | media | Service worker: nome della cache dall'intero elenco, cache iniziale più leggera | due build diverse danno sempre due nomi diversi | 1 |
| C7 | bassa | Eliminazione dell'account ed esportazione dei dati dall'app | un account di prova si cancella da solo, senza righe orfane | 1–2 |
| C8 | bassa | Pulizie: nomi vecchi, `index.html`, icone PWA, punti di rottura, bundle | vedi dettaglio | 1 |

### C1 — Limiti dell'AI (`apps/web/api/ai.ts`, `api/_ai/contract.ts`)
- Rifiuto con 413 se il corpo supera 200 KB (controllo su `content-length` e sui byte letti in `readBody`).
- `context` validato con uno schema Zod che tiene **solo** i campi di `AiContext`, con tetti su stringhe e array; i campi sconosciuti si scartano, non passano. Oggi `dataOf` copia tutto ciò che arriva.
- Conteggio dei token d'ingresso con l'endpoint di conteggio dell'SDK prima di `ai_begin`; soglia per tipo di richiesta, rifiuto con 413 (`too_long`) e messaggio in italiano nell'app.
- Vincolo da scrivere in un test: `soglia × prezzo d'ingresso ≤ 8 × stima` del tipo, così il tetto di `ai_end` non taglia mai una spesa reale.
- Casi limite: `kind: "board"` senza `context`; chat con 30 messaggi da 8.000 caratteri (già tagliati, ma la somma va contata); richiesta rifiutata = nessun credito scalato.
- Fuori dal repo (Stefano): tetto di spesa mensile sulla console del fornitore AI.
- Accettazione: test in `ai.test.ts` per corpo troppo grande, campo sconosciuto scartato, soglia di token; le richieste normali dell'e2e passano invariate.

### C2 — Versione sui salvataggi (`supabase/migrations`, `packages/core-data`, `modules/train`, `modules/squad`)
- Migrazione: colonna `version integer not null default 1` su `sessions`, `match_plans`, `train_weeks`, alzata da un trigger a ogni `update`.
- `CoreApi`: i salvataggi prendono la versione letta; l'`update` filtra su `version`; zero righe toccate = `ConflictError`. Stessa regola in `MemoryCoreData`, con test su entrambe.
- App: su conflitto, finestra con «Ricarica» (prende la versione del server) e «Tieni la mia» (salva sopra, con la versione nuova). Mai una sovrascrittura silenziosa.
- Rilettura su `visibilitychange` quando la pagina non ha modifiche in sospeso; con modifiche in sospeso si salva e, se c'è conflitto, si apre la finestra.
- Casi limite: primo salvataggio (riga assente → `insert`); `saveSessionOutcome` e presenze toccano colonne diverse e non devono dare conflitto con il documento; coda offline della modalità campo (`FieldOp`): le operazioni restano granulari e non portano versione; `useSaveOnLeave` alla chiusura della pagina: un conflitto lì non si può mostrare, la modifica resta nella bozza locale e la finestra compare al rientro.
- Accettazione: test RLS in `supabase/tests`; passo e2e con due contesti del browser sulla stessa seduta: il secondo salvataggio apre la finestra e nessun dato si perde.

### C3 — `jspdf`
- Aggiornare in `apps/web/package.json`, leggere le note di rilascio della 4.x per `pdf.ts`, `planPdf.ts`, `boardPdf.ts`, `pdfFonts.ts`.
- Accettazione: i quattro PDF dell'e2e (seduta, seduta da campo, piano gara, raccolta) confrontati pagina per pagina con quelli di prima.

### C4 — Intestazioni di sicurezza
- `vercel.json` › `headers`: `Content-Security-Policy` (`default-src 'self'`; `script-src 'self'`; `style-src 'self' 'unsafe-inline'`; `img-src 'self' data: blob:`; `media-src 'self' blob:`; `worker-src 'self' blob:`; `connect-src 'self'` più l'host del progetto Supabase in https e wss; `frame-ancestors 'none'`), `Referrer-Policy: strict-origin-when-cross-origin`, `X-Content-Type-Options: nosniff`, `Permissions-Policy` minima.
- Primo rilascio in `Content-Security-Policy-Report-Only`, poi attiva nella stessa PR dopo la prova sull'anteprima.
- Rischio: export video (WebCodecs, blob), PDF e Web Component con stili in linea. Vanno provati tutti sull'anteprima Vercel: `vite preview` non applica le intestazioni.

### C5 — e2e in CI
- `playwright` come dipendenza di sviluppo di `apps/web` (oggi è preso da un'installazione globale); job `e2e` in `.github/workflows/ci.yml` con Chromium e build senza variabili Supabase; schermate come artefatto.
- Stefano: due account di prova e i segreti `SUPABASE_TEST_USER_A/B` su GitHub; il job d'integrazione gira solo su `main`.

### C6 — Service worker (`apps/web/pwa.ts`)
- Nome della cache = SHA-256 dell'intero elenco dei file (oggi dipende solo dall'ultimo).
- Fuori dalla cache iniziale i pezzi caricati a richiesta e pesanti (PDF, `html2canvas`, muxer video): entrano alla prima richiesta. La modalità campo offline deve continuare ad avere tutto ciò che le serve: test dedicato.

### C7 — Account e dati personali
- RPC `delete_my_account()` (`security definer`, `search_path` vuoto): cancella l'utente; le regole già scritte nel nucleo fanno il resto. Un'organizzazione con altri membri chiede prima di passare la proprietà.
- «Scarica i miei dati»: JSON con ciò che l'utente possiede (il backup della squadra esiste già, si riusa).
- Interfaccia in Staff e impostazioni, con conferma scritta. Testi rivisti quando arriva l'informativa.

### C8 — Pulizie
- `package.json` (radice e `apps/web`): descrizioni con i nomi Trama; via `sync:matchmind` dopo aver controllato che nessun documento lo citi.
- `index.html`: titolo «Trama Football», `theme-color` dai token, `apple-touch-icon` PNG 180 px e icona `maskable` nel manifest (generate da `trama-mark.svg` in build).
- Punti di rottura: tre token (`phone`, `tablet`, `desk`) e le sei soglie attuali ricondotte a quelli, con le schermate dell'e2e prima e dopo.
- Bundle: `manualChunks` per i pacchetti della lavagna, obiettivo pezzo principale sotto 500 KB.
- Rami: script che elenca i rami già uniti; la cancellazione e l'opzione «elimina dopo il merge» le fa Stefano dalle impostazioni di GitHub.

## Blocchi del repo `trama-match`

| PR | Priorità | Contenuto | Uscita | Sessioni |
|---|---|---|---|---|
| ~~CM1~~ | media | ~~Decidere la PR #18~~ **fatto** il 27/11: unita su `main` (`a46c0ed`) | `main` allineato | — |
| CM2 | media | ESLint con le regole della suite, ruff nel CI, `vite` 6 e `vitest` 3, pacchetto `trama-match-app` | `npm audit` pulito, lint verde | 1–2 |
| CM3 | media | `api/app.py` diviso in router per area (gare, video, analisi, export, report, impostazioni, trama), comportamento identico | test del motore invariati e verdi | 1–2 |
| CM4 | media | Test d'oro comune per maschera dei giocatori, chroma key e regola del colore: stessi fotogrammi e stesse maschere attese letti da TypeScript e da Python | una divergenza tra anteprima ed export rompe un test | 2 |
| CM5 | bassa | Rifiuto delle richieste con `Origin` non locale, accanto al controllo sull'Host | test con origine esterna → 403; finestra del Mac e browser invariati | 1 |
| CM6 | bassa | Chiave AI **solo** nel Portachiavi come il token di Trama, con passaggio automatico da `segreti.json`; nessun ripiego su file | chiave letta dal Portachiavi; file rimosso dopo il passaggio; senza Portachiavi i commenti AI del report sono spenti con un messaggio chiaro | 1 |

Note: CM3 prima di CM5 (il controllo sta in un punto solo). CM6, decisione di Stefano del 27/11: Match si usa solo dall'app per Mac, quindi niente ripiego; avviato dal browser senza Portachiavi, il report funziona ma senza commenti AI.

## Ordine
`C1 → C2` (prima di A1) → `C3, C4, C5` in parallelo → `C6, C7, C8`. In `trama-match`: `CM2 → CM3 → CM5`, `CM4` e `CM6` in parallelo.

Totale: 13 PR da fare (CM1 già chiusa), 14–18 sessioni.

## Lista di controllo di ogni PR
- formattazione, lint, tipi e test verdi; in `trama` anche `pnpm test:db` ed e2e
- nessun cambio visibile dove il blocco non lo prevede (schermate dell'e2e uguali)
- nessun segreto nel repo; nessun nome di modello nei commit
- `docs/STATO.md` aggiornato

## Serve Stefano
- tetto di spesa sulla console del fornitore AI (C1)
- due account di prova e segreti su GitHub (C5)
- pulizia dei rami e impostazione di GitHub (C8)

## Avvio in Claude Code
Repo `trama`:
> Leggi `CLAUDE.md`, `docs/STATO.md` e `docs/PIANO_CRITICITA.md`. Esegui il blocco C1 su un ramo nuovo, con i test indicati nell'accettazione, apri la PR e aspetta la CI. A PR unita aggiorna `docs/STATO.md` e passa al blocco successivo nell'ordine del piano. Fermati e chiedi quando un punto è segnato «Serve Stefano» o quando un caso limite non è coperto dal piano.

Repo `trama-match`: stessa frase, partendo da CM2.
