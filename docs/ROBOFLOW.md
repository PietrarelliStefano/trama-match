# Un rilevatore migliore con Roboflow e RF-DETR

Guida passo passo per l'analista. Scopo: addestrare un rilevatore di **giocatori, portieri, arbitri e pallone** più
bravo di quello di oggi, con una licenza che permetta anche di vendere l'app (oggi il rilevatore viene da
`mobadam/football-player-detection`, addestrato con Ultralytics: vedi `docs/STATO.md`, «Trama Match»).

**Decisione**: Roboflow serve solo per **etichettare** e **addestrare**. Il modello addestrato (RF-DETR, licenza
Apache-2.0) si scarica, si converte in ONNX e gira **sul Mac**, senza internet, come oggi. Nessun video di partita
lascia il Mac: su Roboflow vanno solo i fotogrammi che scegli tu.

**Prudenza**: il nuovo rilevatore resta **spento** finché le misure (passo 12) non dicono che è meglio. Il rilevatore di
oggi non si tocca: si torna indietro cambiando una riga.

---

## 0. Prima misura, senza addestrare (dicembre 2026)

**Fatta il 3/12/2026**: numeri e decisione (addestramento in pausa, `ball_tiles_after_reject` accesa) in `docs/STATO.md`, voce 16 dei lavori aperti. Se l'export di Roboflow contiene anche fotogrammi non corretti, misura solo la parte che li ha (`riquadri=<export>/test/_annotations.coco.json`) o usa `fotogrammi=`.

Correggere 1.000–3.000 fotogrammi (passo 5) è troppo per una persona sola. Prima si misura ciò che c'è già, senza
etichettare nulla: il rilevatore di oggi sul set d'oro corretto finora (100 fotogrammi su 200 al 3/12/2026) e le
opzioni spente pensate per il pallone su 10 minuti di Frosinone–Sassuolo. Se un'opzione basta, l'addestramento non
serve; altrimenti si addestra in versione leggera (si corregge solo il pallone, dataset pubblico come base).

Dal Terminale, nella cartella del programma:

```bash
cd ~/Desktop/TramaMatch/Programma
```

**1. Il rilevatore di oggi sul set d'oro.** Su Roboflow, progetto del set d'oro → *Generate → New Version* (nessun
ridimensionamento, nessuna augmentation) → *Export* → **COCO** → scarica lo zip e decomprimilo in
`~/roboflow/set_oro_export` (oppure lascialo in Download, decompresso). Si dà allo script la **cartella** dell'export:
Roboflow divide le immagini in `train/`, `valid/`, `test/`, ognuna col suo `_annotations.coco.json`, e vanno lette tutte.

```bash
engine/.venv/bin/python scripts/eval/golden_score.py ../Dati/progetti/set_oro_9a9bec27277a/set_oro.json riquadri="$(dirname "$(dirname "$(find ~/roboflow ~/Downloads -name _annotations.coco.json 2>/dev/null | head -1)")")"
```

Lo script scrive quanti fotogrammi ha trovato in ogni parte: la somma deve essere il numero dei corretti.

Se lo script avvisa che alcuni fotogrammi sono «uguali a ciò che ha visto il modello», sono quelli caricati e non
ancora corretti: ripeti il comando aggiungendo in fondo `fotogrammi=` con i numeri di quelli corretti (il numero
all'inizio del nome del file), per esempio `fotogrammi=1-100`. Senza questo, i non corretti darebbero al rilevatore di
oggi un voto troppo alto.

**2. Le opzioni del pallone su Frosinone–Sassuolo** (10 minuti dal 10°, cinque analisi del tratto: com'è ora più
quattro varianti; sul Mac da mezz'ora a un'ora, lo script dice quanto manca):

```bash
engine/.venv/bin/python scripts/eval/compare_options.py ../Video/FROSINONE-SASSUOLO-SA-G07-20261016-TACT.mp4 inizio=600 durata=600 "prova=ball_fps=10;ball_tiles_after_reject;detect_tiles;detect_tiles,detect_height=1080"
```

Se il video ha un altro nome, scrivi il comando fino a `compare_options.py ` e trascina il file nella finestra del
Terminale. Le virgolette attorno a `prova=…` servono (il «;» altrimenti spezza il comando).

Manda le due tabelle stampate (solo numeri). Criterio proposto per accendere un'opzione: **palla vista almeno +5 punti**
rispetto a «com'è ora», persone per campione non meno di oggi, tempo per campione non oltre 1,5 volte.

---

## 0b. Addestramento mirato: il pallone nei tiri (dicembre 2026)

Perché: sul banco l'AI trova pochi tiri su Napoli–Frosinone (3 su 35) anche se il pallone in generale è visto quasi
sempre (89%): manca **il volo del tiro**. Un RF-DETR preaddestrato su COCO non basta (`docs/STATO.md`). Invece dei
1.000–3.000 fotogrammi qualunque del passo 5, pochi fotogrammi **attorno ai tiri**, dove si corregge **solo il pallone**.

**1. Fotogrammi già pronti** (6/12/2026) in `~/roboflow/tiri_1`, scritti così:

```bash
engine/.venv/bin/python scripts/roboflow/prepare_dataset.py gare ../Dati/progetti/8450a0824977 ../Dati/progetti/f76037df05e2 \
    --tiri --per-gara 600 --test f76037df05e2 --escludi ../Dati/progetti/set_oro_9a9bec27277a/set_oro.json \
    --rileva --altezza 1080 --uscita ~/roboflow/tiri_1
```

- 35 tiri ESPN per gara, da 2 s prima a 3 s dopo, uno ogni 0,4 s: 455 fotogrammi per gara, a 1080p;
- **train** = Frosinone–Sassuolo, **test** = Napoli–Frosinone (gara mai vista dal modello: lì si misura);
  Muggiò–Zingonia resta fuori perché è la gara del set d'oro;
- riquadri di partenza dal rilevatore di oggi: pallone proposto in 267 fotogrammi su 455 (train) e 394 su 455 (test).
- Per dimezzare il lavoro: `--tiri-passo 0.8` (un fotogramma ogni 0,8 s, 7 per tiro).

**2. Caricare.** Su Roboflow crea un progetto privato *Object Detection* `trama-tiri` e trascina la cartella
`tiri_1` in *Upload*: Roboflow riconosce il formato COCO e tiene train e test separati. (Oppure da Terminale, con la
chiave come al passo 2 e `engine/.venv/bin/pip install roboflow`, rifacendo il comando sopra in una cartella nuova
con `--upload --workspace <workspace> --progetto trama-tiri`.)

**3. Correggere solo il pallone.** Regole del passo 6 per `ball`: riquadro anche se il pallone è sfocato, allungato o
piccolissimo; tutti i palloni, anche quelli di riserva; cancella i palloni sbagliati (teste, scarpe, il dischetto); se
non si vede, niente. Giocatori e arbitri si lasciano come sono, salvo errori evidenti. Circa 15–30 s a fotogramma:
4–7 ore per i 910 fotogrammi, divisibili in più giorni. **Prima il test (Napoli)**: serve comunque, anche per misurare.

**4. Versione.** Per scegliere il punto migliore dell'addestramento serve una parte *Valid*: con una sola gara di
train, metti in Valid circa il 15% dei fotogrammi di Frosinone **a tiri interi** (tutti i fotogrammi di un tiro
dalla stessa parte). Non è una gara diversa, quindi Valid sarà ottimista: la misura vera è il test su Napoli.
Se aggiungi un dataset pubblico (passo 4, licenza chiara), va in Train. Poi passi 8–10 (export COCO, addestramento
con la strada B, meglio su Colab, `--risoluzione 768` o più per il pallone).

**5. Misurare.** Prima il rilevatore da solo sui fotogrammi di test corretti (palloni trovati, vecchio contro nuovo),
poi la pre-analisi di Napoli–Frosinone col nuovo rilevatore e il banco (`scripts/eval/banco.ts`): i tiri trovati
devono salire senza peggiorare Frosinone–Sassuolo. Lo script della prima misura si scrive quando il test è corretto.

---

## Prima di iniziare: gli agenti e i Workflows online di Roboflow

Roboflow offre anche «agenti» e Workflows che analizzano una partita nel cloud a partire da un video caricato. Vanno
bene per curiosità su una clip pubblica, **non per MatchMind**: l'app funziona offline, nei video ci sono minorenni e
ogni analisi nel cloud ha un costo. MatchMind usa Roboflow solo per etichettare e addestrare; poi il modello gira sul Mac.

---

## 1. Account e privacy

1. Account Roboflow con piano gratuito e **progetti privati**: l'hai verificato tu. Le condizioni cambiano: ricontrolla
   ogni tanto su <https://roboflow.com/pricing> che i progetti restino privati e chi può vederli. Nei fotogrammi ci sono
   **minorenni**: se un giorno il piano gratuito rendesse pubblici i progetti, passa a un piano privato oppure etichetta
   in locale con CVAT o Label Studio (gli script scrivono COCO, che entrambi leggono).
2. Crea **due progetti** di tipo *Object Detection*, privati:
   - `matchmind-rilevatore`: per addestrare;
   - `matchmind-set-oro`: solo per correggere il set d'oro (serve a misurare, mai ad addestrare).
3. Annota il nome del workspace e dei progetti come appaiono nell'indirizzo
   (`app.roboflow.com/<workspace>/<progetto>`).

## 2. Chiave API (solo sul Mac)

1. Su Roboflow: *Settings → API Keys* → copia la «Private API Key».
2. **Mai in chat, mai in un file del programma.** Nel Terminale del Mac:
   ```bash
   echo 'export ROBOFLOW_API_KEY="incolla-qui-la-chiave"' >> ~/.zshrc
   source ~/.zshrc
   ```
3. Il pacchetto per caricare (una volta): `engine/.venv/bin/pip install roboflow`.
   Senza chiave né pacchetto si può sempre caricare a mano dal sito (*Upload*, trascinando la cartella).

## 3. Il set d'oro (per MISURARE)

Circa 200 fotogrammi di **una gara scelta per misurare** (una qualunque con la pre-analisi; il video è scritto in `set_oro.json`), già scelti dallo script: casuali, attorno a
tiri e corner, difficili. Servono solo a confrontare il modello vecchio e quello nuovo: **non entrano mai
nell'addestramento**, e la loro partita resta fuori dai dati di addestramento (`--escludi <set_oro>/set_oro.json`). Se anche Frosinone–Sassuolo finisce nell'addestramento, la prova «tratto» su quella gara (sezione 12) non vale più: tienila fuori anche lei o fai la prova su un'altra gara mai usata.

```bash
engine/.venv/bin/python scripts/eval/golden_frames.py Dati/progetti/<gara di riferimento>
engine/.venv/bin/python scripts/roboflow/prepare_dataset.py oro Dati/progetti/set_oro_<gara> --uscita ~/roboflow/set_oro \
    --upload --workspace <workspace> --progetto matchmind-set-oro
```

I fotogrammi arrivano già con i riquadri del modello di oggi: si correggono (passo 6) e si esportano (passo 9).

## 4. Partire da un dataset pubblico (facoltativo)

1. Su Roboflow Universe (<https://universe.roboflow.com>) cerca «football players detection». Il più usato ha proprio
   le classi `ball`, `goalkeeper`, `player`, `referee`: sono le stesse di MatchMind, **non rinominarle**.
2. **Leggi la licenza** sulla pagina del dataset (riquadro a destra o in fondo, voce *License*):
   - **CC BY 4.0** o **Public Domain / MIT**: si può usare, anche per vendere. CC BY 4.0 vuole la **citazione**
     dell'autore e del dataset: la scrivi in `--dataset` al passo 11 (finisce in `models.json`) e nei crediti dell'app;
   - licenza assente, «non commerciale» (NC), «non derivati» (ND) o poco chiara: **non usarlo**, etichetta solo i
     fotogrammi tuoi;
   - controlla anche **da dove vengono le immagini** (la descrizione lo dice spesso): se sono riprese di un'altra
     competizione con condizioni proprie, segnalalo prima di vendere (domanda aperta, in fondo).
3. Se la licenza va bene: *Fork Dataset* (o *Download* in COCO e poi *Upload*) nel progetto privato
   `matchmind-rilevatore`. Tutte quelle immagini vanno nella parte **Train**.
4. Perché servono comunque i fotogrammi tuoi: i dataset pubblici sono quasi sempre **riprese TV** (giocatori grandi,
   primi piani, una lega professionistica). La telecamera tattica delle tue gare inquadra tutto il campo da lontano:
   giocatori piccoli, pallone di pochi pixel, altre maglie, altri campi e altra luce. Un modello che non ha mai visto
   queste immagini sbaglia proprio lì.

## 5. I fotogrammi tuoi (per ADDESTRARE)

Da **più gare** già pre-analizzate in MatchMind (meglio se di stadi, orari e meteo diversi), circa 300 per gara.
Lo script sceglie inquadrature di gioco distribuite su tutta la partita più un quarto di casi difficili, salta replay
e primi piani, mette i riquadri del modello di oggi come punto di partenza e divide **per gara**:

```bash
engine/.venv/bin/python scripts/roboflow/prepare_dataset.py gare Dati/progetti/<A> Dati/progetti/<B> Dati/progetti/<C> ... \
    --uscita ~/roboflow/gare_1 --per-gara 300 --escludi Dati/progetti/set_oro_<gara>/set_oro.json \
    --upload --workspace <workspace> --progetto matchmind-rilevatore
```

- `--escludi`: la partita del set d'oro resta fuori (lo dice lo script).
- `--valid <gara>` / `--test <gara>`: scegli tu quali gare intere vanno in verifica e in prova; altrimenti lo script
  ne mette da parte da solo circa il 15% + 15% (servono almeno 3 gare).
- `--rileva`: riquadri presi dal rilevatore installato (anche tutti i palloni con la loro misura) invece che dalla
  pre-analisi salvata. Più lento, di solito meglio da correggere.
- `manifest.json` nella cartella dice da quale gara e da quale istante viene ogni immagine.

**Quanti**: il set d'oro ~200 (solo per misurare). Per addestrare **1.000–3.000 fotogrammi tuoi** da almeno 5–10 gare,
più il dataset pubblico se la licenza lo permette. Si può partire con 1.000, misurare, poi aggiungerne.

## 6. Come etichettare (in Roboflow, *Annotate*)

Le immagini arrivano con i riquadri da **correggere**: sposta, allarga, cancella, aggiungi. Classi, sempre queste quattro:

| Classe | Cosa |
|---|---|
| `player` | ogni giocatore di movimento in campo (non chi è in panchina o si scalda a bordo campo) |
| `goalkeeper` | i due portieri |
| `referee` | arbitro e assistenti (anche sulla linea) |
| `ball` | il pallone |

Regole:
- **Riquadro stretto** attorno a tutta la persona, dalla testa ai piedi, anche se un pezzo è coperto da un altro
  giocatore: disegna dove sta il corpo, non solo la parte visibile.
- Giocatore **tagliato dal bordo** dell'immagine: riquadro sulla parte visibile, se se ne vede almeno metà.
  Meno di metà, o solo un braccio: niente riquadro.
- Due giocatori **sovrapposti**: due riquadri, anche se si toccano.
- Panchine, raccattapalle, fotografi, pubblico, steward: **niente riquadro**.
- **Pallone in aria**: riquadro anche se è sfocato o allungato dal movimento; se non si vede, niente.
- **Pallone in mano al portiere**: riquadro sul pallone (anche piccolo) e riquadro sul portiere.
- Palloni di riserva a bordo campo: riquadro `ball` anche a loro (il modello non può distinguerli; il programma sceglie
  quello in gioco). **Nel set d'oro**, invece, solo il pallone in gioco.
- **Replay, primi piani, tribune, grafiche**: non dovrebbero esserci; se ne trovi uno, *Delete* l'immagine.
- Fotogramma dubbio o troppo mosso: meglio cancellarlo che etichettarlo male.

Un fotogramma con 22 giocatori corretti richiede 1–3 minuti. Il set d'oro va fatto con più cura di tutto il resto.

## 7. Divisione per gara (importante)

Train, Valid e Test devono contenere **gare diverse**: mai fotogrammi della stessa partita da due parti, altrimenti le
misure risultano migliori del vero. Gli script dividono già per gara; in Roboflow, al momento di creare la versione,
**non usare il «rebalance» automatico** (rimescola le immagini): tieni la divisione dei lotti caricati. Il dataset
pubblico va tutto in Train.

## 8. Versione del dataset

*Generate → New Version*:
- *Preprocessing*: **nessun ridimensionamento** (o «Fit» senza deformare); niente «Auto-Orient» da cambiare.
- *Augmentation*: nessuna (RF-DETR fa le sue durante l'addestramento).

## 9. Esportare

- Set d'oro: progetto `matchmind-set-oro` → *Export* → **COCO** → scarica lo zip, decomprimi
  (il file è `test/_annotations.coco.json`).
- Addestramento: progetto `matchmind-rilevatore` → versione → *Export* → **COCO** → zip, decomprimi in
  `~/roboflow/dataset_v1` (cartelle `train/`, `valid/`, `test/`).

## 10. Addestrare: due strade

**Strada A, su Roboflow** (se il piano lo consente: non darlo per scontato con il piano gratuito).
*Train* sulla versione → scegli **RF-DETR** se è tra i modelli proposti. Funziona per MatchMind **solo se poi puoi
scaricare i pesi** (*Download weights* / *Export model*): il modello deve girare sul Mac, non nel cloud.
- se scarichi un **ONNX**: vai al passo 11;
- se scarichi un **checkpoint** (`.pt` / `.pth`): convertilo con la strada B, solo l'ultimo comando
  (`--solo-export`, con lo stesso modello e la stessa risoluzione dell'addestramento).

**Strada B, in proprio** (funziona sempre). Ambiente a parte (scarica PyTorch, qualche GB):

```bash
python3 -m venv ~/rfdetr-venv
~/rfdetr-venv/bin/pip install "rfdetr[train,onnx]"
~/rfdetr-venv/bin/python scripts/roboflow/train_rfdetr.py ~/roboflow/dataset_v1 --modello medium --risoluzione 768 --epoche 60 \
    --batch 4 --accumula 4 --uscita ~/roboflow/run_v1
# solo conversione di un checkpoint già addestrato:
~/rfdetr-venv/bin/python scripts/roboflow/train_rfdetr.py --solo-export <checkpoint.pth> --modello medium --risoluzione 768 --uscita ~/roboflow/run_v1
```

- Sul Mac M1 l'addestramento è lento (ore o giorni per qualche migliaio di immagini). Meglio **Google Colab** con GPU:
  carica lo zip del dataset e la cartella `scripts/roboflow/`, poi in una cella
  `!pip install "rfdetr[train,onnx]"` e `!python train_rfdetr.py dataset_v1 --modello medium --risoluzione 768 --epoche 60 --batch 8 --accumula 2 --uscita run_v1`;
  scarica `run_v1/onnx/` (ONNX e `classi.json`). Su Colab vanno solo i fotogrammi già su Roboflow, mai video.
- **Modelli**: `nano`, `small`, `medium`, `base`, `large`. Si parte da `medium`.
- **Risoluzione** (multiplo di 32; di 56 per `base`): quella del modello (576 per medium) è la più veloce; per il pallone
  prova 768 o 896. 1280 vede meglio il pallone ma costa circa 5 volte 576: prima misura i tempi (passo 12). In
  alternativa resta la risoluzione normale con l'opzione `detect_tiles` (due ritagli, il doppio del tempo).
- Alla fine lo script stampa dove è l'ONNX, la dimensione d'ingresso e l'ordine delle classi (`classi.json`).

## 11. Installare in MatchMind (spento)

```bash
engine/.venv/bin/python scripts/roboflow/install_model.py ~/roboflow/run_v1/onnx/<modello>.onnx \
    --dataset "fotogrammi propri (N gare) + <nome dataset Universe>, <autore>, CC BY 4.0"
```

Copia il file in `Dati/models/detector_rfdetr.onnx`, scrive la voce `detector_rfdetr` in `models.json` (dimensione,
classi, licenza «Apache-2.0 (RF-DETR) — dataset: …»), lo apre e lo prova su un fotogramma finto. Il rilevatore di oggi
resta quello in uso. Se il modello viene dalla strada A senza `classi.json`, aggiungi
`--classi ball,goalkeeper,player,referee` (ordine delle uscite; per un dataset con queste 4 classi è quello alfabetico).

## 12. Misurare (prima di accendere)

```bash
# tempi sul Mac (Core ML compreso)
engine/.venv/bin/python scripts/eval/bench_models.py
# set d'oro corretto: vecchio contro nuovo, fianco a fianco
engine/.venv/bin/python scripts/eval/compare_detectors.py oro Dati/progetti/set_oro_<gara>/set_oro.json --riquadri ~/roboflow/set_oro_export/test/_annotations.coco.json
# 10 minuti di Frosinone–Sassuolo con la pre-analisi intera
engine/.venv/bin/python scripts/eval/compare_detectors.py tratto <video Frosinone–Sassuolo> --inizio 600 --durata 600
```

Manda le tabelle stampate (sono numeri, niente immagini).

**Criteri per accenderlo** (proposti; si decidono insieme sui numeri):
- set d'oro: **pallone entro 10 px trovato almeno +10 punti** rispetto a oggi, con «giusti» non più di 5 punti sotto;
  **persone trovate ≥ oggi** e persone giuste non più di 2 punti sotto; portieri e arbitri non peggio di oggi;
- Frosinone–Sassuolo, 10 minuti: **palla vista % almeno +5 punti** (sulla partita intera oggi è 76%), persone per campione
  non meno di oggi, quota di campioni con meno di 16 persone non più alta, tracce non più corte;
- tempi sul M1: pre-analisi di una partita intera **non oltre 1,5 volte** quella di oggi (riga «Partita intera» di
  `bench_models.py`).

## 13. Accendere (e spegnere)

```bash
engine/.venv/bin/python scripts/roboflow/install_model.py <modello.onnx> --dataset "…" --attiva
```

oppure scrivi a mano in `Dati/visione.json`: `{"detector": "rfdetr"}`. Vale per le **nuove** pre-analisi (le vecchie
restano come sono; il documento dell'analisi ricorda con quale rilevatore è stato fatto). Per tornare indietro:
`"detector": "yolo"`, o togli la riga. Se il file del modello manca, la pre-analisi si ferma con un messaggio chiaro
invece di usare in silenzio l'altro rilevatore.

---

## Domande aperte

- **Licenze dei dati**: licenza del dataset Universe scelto e condizioni delle immagini da cui è fatto (spesso riprese
  TV di una competizione professionistica); i fotogrammi delle tue gare: chi ha i diritti sulle riprese e il consenso
  per i minorenni, se il modello addestrato su di esse viene venduto.
- **Piano Roboflow**: progetti privati confermati sul piano gratuito (da ricontrollare nel tempo); se l'addestramento
  RF-DETR su Roboflow e lo scaricamento dei pesi sono inclusi o a pagamento.
- **Punti del campo** e **sagome** restano con le licenze di oggi (Soccana senza licenza chiara, yolo11s-seg AGPL-3.0):
  vanno sostituiti allo stesso modo prima di vendere.
