# Rinomina di MatchMind in Trama Match

> Stato (22 novembre 2026): decisi cartella **`TramaMatch`** e id **`it.trama.match`**; passi 1–4 fatti (PR 8–12 e `trama` 86),
> passi 5 e 6 fatti sul Mac il 22/11 (cartella spostata, app rifatta, prova finale riuscita). **Concluso**: poi tolti il rimando `engine/matchmind`, la lettura di `MATCHMIND_*` e `~/MatchMind`, le preferenze copiate e `scripts/sposta-cartella.py` (resta nella storia di git). Piano originale: La suite e i repo sono già rinominati
> (`trama`, `trama-match`, `https://trama-football.vercel.app`); qui resta tutto ciò che dentro questo programma si chiama
> ancora MatchMind: circa 165 file, l'app per Mac e la cartella dei dati sul Mac di Stefano.

## 1. Cosa cambia e cosa rischia

| Dove | Oggi | Dopo | Rischio |
|---|---|---|---|
| Testi visibili (interfaccia, menu, finestra, messaggi, avvisi dell'avviatore, README) | «MatchMind» in una trentina di punti | «Trama Match» | nessuno |
| Pacchetto Python del motore | `matchmind` (`python -m matchmind.main`, 170 import) | `trama_match` | basso: solo codice, coperto dai test |
| Ponte tra menu del Mac e pagina | `window.matchmind.command(id)` | `window.tramaMatch.command(id)` | basso: motore e pagina escono insieme |
| Intestazione degli avvisi del PDF | `X-MatchMind-Warning` | `X-Trama-Warning` | nessuno (stessa versione ai due lati) |
| Variabili d'ambiente | `MATCHMIND_HOME`, `_PORT`, `_STATIC_DIR`, `_ALLOWED_HOSTS`, `_ICON`, `_NETWORK_TESTS` | `TRAMA_MATCH_*` | medio: se una è impostata sul Mac (Terminale, avviatore) va letta ancora la vecchia |
| Preferenze dell'interfaccia nel browser/finestra | chiavi `matchmind.*` (ordine delle gare, scheda aperta, report, autori del cartello…) | `trama-match.*` | basso: si copiano una volta le vecchie nelle nuove |
| App per Mac | `MatchMind.app`, id `it.matchmind.app`, eseguibili `MatchMind` e `MatchMind-python`, icona `MatchMind.png` | `Trama Match.app`, id `it.trama.match`, `TramaMatch` / `TramaMatch-python` | medio: vedi §3 |
| Cartella sulla Scrivania | `~/Desktop/MatchMind/{Programma, Dati, Video}` | da decidere (§2) | **alto**: vedi §4 |
| Cartella dati di riserva | `~/MatchMind` (se non c'è `Dati` accanto al programma) | `~/TramaMatch`, letta la vecchia se esiste | basso |
| Log | `…/log/matchmind.log` | `…/log/trama-match.log` | nessuno |
| Portachiavi (token della suite) | servizio già «Trama Match» | invariato | nessuno |
| Comando nel repo della suite | `pnpm sync:matchmind` | `pnpm sync:match` (il vecchio resta come alias) | nessuno |

Restano com'erano, apposta: le migrazioni del database (si aggiungono, non si riscrivono), il formato dei file già
salvati (profili di regole, report, montaggi: nessuno contiene il nome del programma come chiave), i documenti storici
in `docs/STATO.md` (raccontano cosa è successo, con i nomi di allora).

## 2. Decisioni per Stefano

1. **Nome della cartella sulla Scrivania.** Proposta: **`TramaMatch`** (senza spazio). Con lo spazio («Trama Match») è più
   bello nel Finder ma ogni percorso passato a ffmpeg, agli script e ai file `ffconcat` va quotato: oggi funziona perché
   nessun percorso del programma ha spazi, e non conviene introdurne. In alternativa si **lascia `MatchMind`** e si
   rinomina solo il resto: rischio zero sui dati, ma il nome vecchio resta sulla Scrivania.
2. **Identità dell'app per Mac.** Proposta: id nuovo `it.trama.match`. Cambiarlo è pulito ma macOS la tratta come un'app
   nuova (§3). Tenere `it.matchmind.app` evita i due fastidi di §3 ma lascia il nome vecchio nelle impostazioni di sistema.
3. **Quando fare §4 sul Mac.** Serve il programma chiuso e una decina di minuti; meglio non a ridosso di una partita da
   consegnare.

## 3. App per Mac con l'id nuovo: cosa succede

- macOS chiede di nuovo il permesso di usare la Scrivania («Trama Match vorrebbe accedere ai file nella cartella
  Scrivania»): si risponde Consenti una volta.
- La finestra dell'app ha un suo archivio (WKWebView) legato all'id: le preferenze dell'interfaccia (ordine delle gare,
  scheda aperta in Gara, sezioni del report, autori del cartello titolo, riquadro delle formazioni chiuso) ripartono dai
  valori di base. I dati veri (gare, tag, montaggi, report, pre-analisi) stanno nella cartella Dati e non si toccano.
- `MatchMind.app` va tolta a mano da Applicazioni e dal Dock; `scripts/make-mac-app.sh` crea `Trama Match.app`.

## 4. La cartella dei dati: perché è il passo delicato

Le gare **non copiano i video**: ogni `project.db` salva il percorso completo del file (`video.path`, e
`video.proxy_path` per la copia leggera), e gli export salvano la cartella di destinazione (`export_job.folder`,
`outputs`). Rinominare `~/Desktop/MatchMind` cambia tutti questi percorsi: senza correggerli, ogni gara mostrerebbe
«File non trovato».

Si fa con uno script nuovo, **`scripts/sposta-cartella.py`**, provato prima nei test su una cartella finta:

1. **Controllo** che il programma sia chiuso (porta 8765 libera, nessun lavoro in corso).
2. **Copia di sicurezza** dei soli dati piccoli: ogni `project.db`, i `.json` di `Dati` (regole, pesi, Sportscode,
   collegamento a Trama) e la cartella `report`, in `Dati-copia-AAAA-MM-GG.zip` accanto alla cartella. I video e la
   cache (pre-analisi, proxy) non si copiano: restano dove sono e non cambiano.
3. **Prova a vuoto** (`--prova`): elenca quante gare, quanti percorsi verrebbero riscritti, quali video risultano già
   mancanti oggi (così si distingue un problema vecchio da uno nuovo). Non scrive nulla.
4. **Spostamento** della cartella con un rename sullo stesso disco: istantaneo, nessun file copiato.
5. **Riscrittura dei percorsi** in ogni `project.db`, in una transazione per database: solo i percorsi che iniziano con
   la vecchia cartella; quelli fuori (video su un disco esterno, in Download…) restano com'erano.
6. **Verifica**: ogni video che esisteva prima deve esistere dopo; altrimenti lo script rimette tutto com'era (cartella
   indietro e database dalla copia di sicurezza) e dice perché.
7. **App per Mac rifatta** dalla nuova posizione (`scripts/make-mac-app.sh`), perché l'avviatore contiene il percorso
   del programma.

**Tornare indietro** in qualsiasi momento: `python scripts/sposta-cartella.py --annulla` usa la copia di sicurezza e
rimette la cartella al suo nome.

Il programma, anche dopo, legge ancora `MATCHMIND_HOME` e `~/MatchMind` se esistono: un Mac non ancora spostato continua
a funzionare.

## 5. Ordine dei lavori

| Passo | Cosa | Dove | Chi |
|---|---|---|---|
| 1 | Testi visibili, finestra, menu, README, avvisi dell'avviatore | PR in `trama-match` | Claude |
| 2 | Pacchetto `trama_match`, `window.tramaMatch`, intestazione, log, variabili `TRAMA_MATCH_*` con lettura delle vecchie, chiavi delle preferenze copiate una volta | PR in `trama-match`, tutti i test | Claude |
| 3 | `make-mac-app.sh`: `Trama Match.app` con l'id deciso; `sposta-cartella.py` con i suoi test; README con i passi | PR in `trama-match` | Claude |
| 4 | `pnpm sync:match` (alias del vecchio) e documenti della suite | PR in `trama` | Claude |
| 5 | Sul Mac: chiudere MatchMind, `git pull`, `./start.sh --prepare` (reinstalla il motore col nome nuovo), `python3 scripts/sposta-cartella.py --prova`, poi senza `--prova`, poi `scripts/make-mac-app.sh`, togliere `MatchMind.app`, aprire `Trama Match.app` e consentire la Scrivania | Mac di Stefano | Stefano (Claude sul Mac collegato, se lo vuole) |
| 6 | Prova finale: apertura di due gare con i video, un export breve, «Invia a Trama», «Apri in Trama Board» | Mac di Stefano | Stefano |

I passi 1–4 non toccano il Mac: finché non si fa il 5, il programma sul Mac continua a funzionare com'è (`git pull`
compreso, grazie alla lettura delle variabili e delle cartelle vecchie).

## 6. Criteri di accettazione

- Nessun «MatchMind» nei testi visibili (un test sui testi dell'interfaccia e del motore, come quello del marchio nel
  repo della suite).
- Test del motore e dell'interfaccia verdi; build dell'interfaccia; `make-mac-app.sh` provato in CI fino alla
  scrittura di `Info.plist` (la firma e `clang` solo sul Mac).
- `sposta-cartella.py`: test su una cartella finta con due gare (video dentro e fuori dalla cartella, un video già
  mancante, un export): dopo lo spostamento i video dentro la cartella si aprono, quelli fuori sono invariati, quello
  mancante resta segnalato come prima; `--annulla` riporta tutto allo stato iniziale.
- Sul Mac: le gare si aprono con i loro video, le pre-analisi ci sono, il collegamento a Trama resta attivo senza rifare
  l'accesso (il Portachiavi è già «Trama Match»).
