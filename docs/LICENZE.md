# Licenze di modelli, librerie e fonti dati per la vendita

Verifica del 3/12/2026 (corsia 3). Domanda: **Trama Match può essere venduto così com'è?** Risposta breve: **non ancora**. Il codice e quasi tutte le librerie sono a posto. I problemi sono tre: i modelli YOLO (AGPL-3.0), i dati presi da servizi non ufficiali (ESPN, FotMob, Understat), e due modelli di cui non si conosce la licenza. Questo documento non è un parere legale. Prima di vendere serve la revisione di un avvocato, soprattutto sui punti in rosso.

Come è stato fatto il controllo:
- Ciò che il programma usa l'ho letto dal repo: `engine/pyproject.toml`, `app/package.json`, `scripts/install-ai.sh`, `engine/trama_match/opendata/`, `external/samples.py`, `fonts/`.
- Le licenze vengono dai file di licenza e dai README dei progetti (RF-DETR letto il 3/12/2026). Per le altre ho usato ciò che i progetti dichiaravano a metà 2026.
- **Non sono riuscito a leggere** le schede su Hugging Face né la pagina licenze di Ultralytics: i loro indirizzi non sono raggiungibili da questa sessione. I punti che dipendono da quelle pagine sono segnati «da verificare».

Legenda: 🟢 si può vendere · 🟡 si può vendere con un obbligo o un controllo · 🔴 blocca la vendita finché non si risolve.

## 1. Modelli AI

| Modello (`models.json`) | Da dove viene | Licenza | Stato |
|---|---|---|---|
| `detector` (giocatori, palla, arbitri) | `huggingface.co/mobadam/football-player-detection`, YOLO addestrato con Ultralytics | La scheda dichiara Apache-2.0 (lo scrive `install-ai.sh`). Ultralytics però considera i pesi addestrati con YOLO coperti da AGPL-3.0, salvo licenza Enterprise | 🔴 da verificare |
| `pitch` (punti del campo) | `huggingface.co/Adit-jain/Soccana_Keypoint`, YOLO pose | **Nessuna licenza** in `install-ai.sh`; senza licenza vale «tutti i diritti riservati» | 🔴 |
| `segment` (sagome, facoltativo) | `ultralytics/assets` yolo11s-seg | AGPL-3.0 (lo scrive anche `install-ai.sh`) | 🔴 |
| `detector_rfdetr` (spento) | Addestrato da noi con `rfdetr` su dati etichettati in Roboflow | Codice `rfdetr` Apache-2.0. Pesi base Nano/Small/Medium/Large Apache-2.0; Atto/Femto/Pico/XL/2XL e NAS sotto «PML 1.0», commerciale fuori da Roboflow solo con Enterprise | 🟢 se si parte da N/S/M/L |

Cosa vuol dire:
- **AGPL-3.0 e un programma venduto.** Trama Match non incorpora la libreria `ultralytics`: la usa solo `install-ai.sh`, in un ambiente temporaneo, per convertire i pesi in ONNX. Il motore li esegue con `onnxruntime` (MIT). Restano però i pesi. Secondo Ultralytics, un modello addestrato con YOLO e distribuito dentro un prodotto chiuso richiede la licenza Enterprise, oppure la pubblicazione del prodotto sotto AGPL. Che dei pesi siano «opera derivata» è discutibile, ma Ultralytics lo sostiene apertamente e l'avvocato deve dire la sua.
- **Il fatto che sia l'utente a scaricare i modelli** (oggi `install-ai.sh` li scarica sul suo Mac) riduce il rischio ma non lo toglie: l'installatore fa parte del prodotto venduto.
- **Le immagini usate per addestrare** `detector` e `pitch` (dataset tipo SoccerNet o Roboflow Universe) hanno licenze proprie, spesso «solo ricerca»: vanno lette sulle schede.

**Strada consigliata** (coerente con `docs/ROBOFLOW.md`): sostituire `detector` con **RF-DETR** addestrato da noi partendo dai pesi Apache-2.0 (Nano–Large), su immagini nostre o con licenza commerciale. Poi sostituire `pitch` con un modello di punti del campo con licenza chiara: RF-DETR Keypoint (Apache-2.0, ancora in anteprima) oppure uno addestrato da noi. Togliere `segment`, che è facoltativo, oppure rifarlo con RF-DETR-Seg (Apache-2.0). Fino ad allora: o licenza Enterprise di Ultralytics, o niente vendita con i modelli YOLO.

Roboflow serve solo a etichettare e addestrare (regola in CLAUDE.md). Va controllato che il piano Roboflow usato permetta l'uso commerciale dei pesi esportati: i piani gratuiti rendono pubblici i dataset.

## 2. Librerie del motore (Python)

| Libreria | Licenza | Obbligo | Stato |
|---|---|---|---|
| FastAPI, Starlette, Pydantic | MIT | Avviso di licenza | 🟢 |
| Uvicorn | BSD-3-Clause | Avviso | 🟢 |
| NumPy, SciPy | BSD-3-Clause | Avviso | 🟢 |
| OpenCV (`opencv-python-headless` ≥ 4.9) | Apache-2.0 (da OpenCV 4.5). Le ruote pip includono FFmpeg in LGPL | Avviso; per la parte LGPL vale quanto detto per ffmpeg qui sotto | 🟢 |
| onnxruntime | MIT | Avviso | 🟢 |
| ReportLab (open source) | BSD | Avviso | 🟢 |
| pypdfium2 / PDFium | Apache-2.0 / BSD-3-Clause | Avviso | 🟢 |
| kloppy | BSD-3-Clause | Avviso | 🟢 |
| anthropic (SDK) | MIT | Avviso | 🟢 |
| pywebview | BSD-3-Clause | Avviso | 🟢 |
| keyring | MIT | Avviso | 🟢 |
| **ffmpeg / ffprobe** (eseguibili esterni) | LGPL-2.1, oppure **GPL** se compilato con x264/x265 (come la build di Homebrew) | Lanciati come processo separato: il programma non è un'opera derivata. Se però si **distribuisce** un ffmpeg con l'app, va scelta una build LGPL senza x264/x265 (VideoToolbox basta sul Mac), con il suo sorgente e l'avviso | 🟡 |
| Python stesso (copiato come `TramaMatch-python`) | PSF License | Avviso | 🟢 |

## 3. Interfaccia (web)

| Componente | Licenza | Stato |
|---|---|---|
| React, React DOM | MIT | 🟢 |
| lucide-react | ISC | 🟢 |
| Inter, Barlow Condensed, JetBrains Mono (`@fontsource`) | SIL Open Font License 1.1 (i pacchetti `@fontsource` sono MIT, i font OFL) | 🟢 |
| Inter, Archivo e Barlow Condensed nel PDF (`engine/trama_match/fonts/`, sottoinsiemi dei file originali) | SIL Open Font License 1.1 (testo in `fonts/OFL.txt`) | 🟢 |
| DejaVu Sans (PDF, `engine/trama_match/fonts/`) | Licenza Bitstream Vera / DejaVu (libera, anche commerciale; la licenza è già nel repo) | 🟢 |
| Vite, TypeScript, Vitest, ESLint (solo sviluppo) | MIT / Apache-2.0 | 🟢 (non distribuiti) |
| `vendor/trama/` e `brand/trama-mark.svg` | Della suite Trama (nostra) | 🟢 |

Obbligo comune: una schermata o un file «Licenze di terze parti» con gli avvisi di MIT, BSD, Apache-2.0, ISC e OFL. Si può generare dalle dipendenze, per esempio con `pip-licenses` e `license-checker`, ed è da includere nell'app per Mac.

## 4. Fonti dati

| Fonte | Uso nel programma | Termini | Stato |
|---|---|---|---|
| **ESPN** `site.api.espn.com` e loghi `a.espncdn.com` | Rose, numeri, cambi, minuti, eventi, calendario, loghi (`opendata/espn.py`) | Servizio **non ufficiale** e non documentato. I termini d'uso di ESPN vietano l'uso commerciale e l'estrazione automatica dei contenuti. I loghi delle squadre sono marchi dei club | 🔴 |
| **FotMob** `fotmob.com/api` | Posti in campo, piede, allenatore (`opendata/fotmob.py`, `squad.py`) | API non pubblica; i termini vietano lo scraping e l'uso commerciale | 🔴 |
| **Understat** | Formazioni di riserva, xG (`opendata/understat.py`) | Nessuna licenza dichiarata, nessuna API pubblica; uso commerciale non concesso | 🔴 |
| **football-data.co.uk** | Risultati e quote storiche (`opendata/football_data.py`) | Dati gratuiti; il sito chiede di citarlo, ma non dà un permesso esplicito per un prodotto venduto | 🟡 chiedere il permesso |
| **Metrica Sports sample data** | Partita di esempio (`external/samples.py`) | Pubblicati per ricerca e didattica, senza una licenza commerciale esplicita | 🟡 togliere dalla versione venduta, o chiedere |
| **StatsBomb Open Data** | Seconda partita di esempio | Licenza propria: uso libero anche commerciale con citazione obbligatoria di StatsBomb (e il logo nei prodotti pubblicati) | 🟡 citare |
| Griglia **xT di Karun Singh** (`ai/patterns.ts`) | Valori della griglia per l'efficacia | Pubblicata su blog e GitHub. I valori sono numeri, ma per prudenza va citata e controllata la licenza del repository | 🟡 |
| Video delle partite | Solo referenziati, mai copiati (regola del progetto) | I diritti sono di chi li fornisce (club, piattaforme): li ha l'analista, non il programma | 🟢 |

Cosa vuol dire:
- **ESPN, FotMob e Understat non si possono usare in un prodotto venduto** senza un accordo. Il rischio non è teorico: i loro termini lo escludono, e un blocco del servizio fermerebbe il riconoscimento della partita, le rose e il report.
- **Strade possibili**:
  - un fornitore con licenza commerciale: API-Football, Sportmonks, Opta o Stats Perform, StatsBomb a pagamento;
  - oppure trasformare quelle fonti in un **«importa da file»**: la rosa la inserisce o la importa l'analista, già possibile in parte col cartello formazione a mano;
  - oppure un'opzione che l'utente attiva a suo rischio, che però resta fragile.
- **Loghi delle squadre**: anche con un fornitore che li dà, sono marchi. Nei montaggi li usa l'analista per il club per cui lavora, e quell'uso interno è normalmente tollerato. Il prodotto non deve distribuirli in pacchetto.

## 5. Servizi online

| Servizio | Termini | Stato |
|---|---|---|
| **Claude API** (Anthropic) | Termini commerciali: l'output appartiene al cliente, l'uso in un prodotto è permesso. Ogni utente mette la **sua** chiave (`claude.py`, Portachiavi) | 🟢 |
| **Roboflow** (solo addestramento) | Vedi §1: dipende dal piano | 🟡 |
| **Suite Trama** (`trama_link`) | Nostra | 🟢 |

## 6. Cosa fare prima di vendere, in ordine

1. 🔴 **Modelli**: sostituire `detector` e `pitch` con RF-DETR addestrato da noi (pesi base Apache-2.0, immagini con licenza commerciale), e togliere o rifare `segment`. Oppure comprare la licenza Enterprise di Ultralytics e chiarire la licenza di Soccana_Keypoint con il suo autore. Il confronto sul set d'oro c'è già: `scripts/eval/compare_detectors.py`.
2. 🔴 **Dati partita**: scegliere un fornitore con licenza commerciale, oppure passare a un'importazione fatta dall'analista. Togliere le chiamate a ESPN, FotMob e Understat dalla versione venduta.
3. 🟡 **ffmpeg**: se va dentro l'app, una build LGPL senza x264/x265, con sorgente e avviso.
4. 🟡 **Partite di esempio**: tenere StatsBomb con la citazione, togliere Metrica o chiedere il permesso.
5. 🟡 **Avvisi**: schermata «Licenze di terze parti» generata dalle dipendenze (Python e npm) e dai font.
6. 🟡 **Citazioni**: StatsBomb, football-data.co.uk se resta, la griglia xT di Karun Singh.
7. Revisione di un avvocato sui punti 1 e 2 prima della prima vendita.

## 7. Da verificare (non letto in questa sessione)
- La scheda di `mobadam/football-player-detection`: licenza, modello di partenza, dataset.
- La scheda di `Adit-jain/Soccana_Keypoint`: licenza, dataset.
- La pagina licenze di Ultralytics: cosa copre oggi la licenza Enterprise e quanto costa.
- Il testo di PML 1.0 di Roboflow, se mai si usassero le taglie RF-DETR Atto/Femto/Pico/XL.
- I termini attuali di ESPN, FotMob e Understat, e il permesso di football-data.co.uk.
