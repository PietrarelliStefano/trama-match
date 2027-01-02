import { ArrowDown, ArrowUp, Check as CheckIcon, ChevronDown, ChevronRight, RotateCcw, X } from "lucide-react";
import { Icon } from "../components/Icon";
import { useEffect, useRef, useState } from "react";
import type { TagEvent } from "../api/types";
import { formatTime } from "../lib/format";
import { darkens, GRAPHIC_LABELS, PALETTE, resize, RING_BAND, SPOT_BAND, sizeOf, withSize, LENS_RADIUS, LENS_ZOOM } from "./graphics";
import { controlsFor, GROUP_TITLES, groupOrder, groupSummary, loadOpen, saveOpen, type ControlId, type GroupId, type OpenGroups } from "./inspectorModel";
import { dominantColor, isHex, type Side, type StudioLook, type StudioTheme } from "./theme";
import { addToBench, editPlayer, FORMATIONS, LINEUP_LABEL, removeFromBench, setFormation, swapPlayers, toBench, toEleven, type LineupCard, type LineupPlayer } from "./lineupCard";
import { isVertical, type Crop, type CropFollow, type VideoFormat } from "./crop";
import { ANIM_PRESETS, FREEZE_PRESETS, itemLength, keyframeCount, SPEEDS, straightenArrow, titleLabel, type BannerInfo, type BannerSettings, type CardItem, type ClipItem, type TitleCard, type Graphic, type Item } from "./model";
import { Select, selectValue } from "../components/Select";

interface Props {
  item: Item | null;
  graphic: Graphic | null;
  graphicItem: Item | null;
  isFirst: boolean;
  sourceEvent: TagEvent | null;
  stale: boolean;
  localTime: () => number | null;
  onItem: (patch: Partial<Item>) => void;
  onTrimTo: (edge: "start" | "end", delta: number) => void;
  onGraphic: (patch: Partial<Graphic>) => void;
  onDuplicateGraphic: () => void;
  onDeleteItem: () => void;
  onDeleteGraphic: () => void;
  onDuration: (seconds: number) => void;
  onSelectGraphic: (id: string) => void;
  /** Change another graphic of the same group. */
  onOther: (id: string, patch: Partial<Graphic>) => void;
  onOthers: (changes: [string, Partial<Graphic>][]) => void;
  onDeleteOne: (id: string) => void;
  onConnect: (a: string, b: string) => void;
  onGroupFill: (group: string, on: boolean) => void;
  /** False when this video has no pre-analysis: players cannot be told from the pitch. */
  playersKnown: boolean;
  analysisStatus: string;
  /** False when the picture here has no trustworthy calibration of the pitch. */
  groundKnown: boolean;
  /** Lay the graphic on the grass, or stand it back up in the plane of the picture. */
  onGround: (on: boolean) => void;
  onAnalyse: () => void;
  trackingId: string | null;
  trackStatus: string;
  trackBusy: boolean;
  onTrackMode: (id: string | null) => void;
  onAutoTrack: (ids: string[], fromStart: boolean) => void;
  banner: BannerSettings | undefined;
  /** What the selected item's banner says, when it has one. */
  bannerInfo: BannerInfo | null;
  look: StudioLook;
  theme: StudioTheme | undefined;
  teams: Record<Side, string>;
  onTheme: (patch: StudioTheme) => void;
  /** Changes the line-up of the selected card; `what` names the field being typed in, so that it is one undo step. */
  onLineup: (lineup: LineupCard, what?: string) => void;
  /** Reads the line-up of the selected card again from the roster of the sequence's team. */
  onLineupReset: () => void;
  /** Whether the sequence's team has a roster with its starters. */
  hasRoster: boolean;
  /** Nothing in the sequence yet: the inspector explains how to start. */
  empty?: boolean;
  /** Vertical and square formats (F6): the window of each clip and freeze frame. */
  format?: VideoFormat;
  crop?: CropControls;
  /** R2: «Spiegazione nel report» of the selected clip (editor/ClipReportNote.tsx). */
  reportNote?: React.ReactNode;
}

export interface CropControls {
  busy: boolean;
  status: string;
  /** Waiting for a click on the player in the picture. */
  picking: boolean;
  onCrop: (crop: Crop) => void;
  onPickPlayer: () => void;
  onFollowBall: () => void;
}

const num = (v: number) => Math.round(v * 100) / 100;

export function EditorInspector(props: Props) {
  const { item, graphic, graphicItem } = props;
  if (graphic && graphicItem) return <GraphicPanel {...props} graphic={graphic} item={graphicItem} />;
  if (item) return <ItemPanel {...props} item={item} />;
  return (
    <div className="ei">
      {/* Empty montage: the column stays free (EM5); how it works is behind «?» in the toolbar. */}
      {!props.empty && <p className="muted ei-note">Seleziona una clip o una grafica, nella timeline o sul video, per modificarla.</p>}
      {props.banner?.on && <StudioLookFields {...props} />}
    </div>
  );
}

/** How the montage works: shown by the «?» of the Editor's toolbar (EM5), no longer in the right-hand column. */
export function EditorHelp() {
  return (
      <ul className="ei-help">
        <li>Aggiungi clip dal pannello a sinistra (+ o doppio clic), anche esterne al tagging.</li>
        <li>Trascina le clip nella timeline per riordinarle, tira i bordi per accorciarle.</li>
        <li><kbd>S</kbd> taglia alla testina · <kbd>F</kbd> fermo immagine di 3 s · <kbd>P</kbd> presenta.</li>
        <li><kbd>D</kbd> (o «Disegna») mostra solo il video, gli strumenti e la barra sopra il disegno; dopo un fermo immagine si apre da sé. <kbd>⌘I</kbd> o «Dettagli» apre tutte le impostazioni, <kbd>Esc</kbd> torna al montaggio con la testina dov'era.</li>
        <li>Scegli uno strumento sopra il video (ognuno ha la sua lettera: <kbd>A</kbd> freccia, <kbd>C</kbd> cerchio, <kbd>T</kbd> testo…) e disegna sul fotogramma; scorri con due dita sul video per cercare il fotogramma.</li>
        <li><kbd>⇧</kbd> + lettera, ⇧-clic o doppio clic tengono lo strumento attivo per più disegni di fila; <kbd>Esc</kbd> lo lascia.</li>
        <li>Clicca un disegno per spostarlo; il pallino bianco curva la freccia, la rotazione è qui a destra.</li>
        <li><kbd>Spazio</kbd> riproduci · <kbd>←</kbd> <kbd>→</kbd> ±1 s · <kbd>,</kbd> <kbd>.</kbd> fotogramma · <kbd>Canc</kbd> elimina · <kbd>⌘Z</kbd> annulla.</li>
      </ul>
  );
}

const CREDITS_KEY = "trama-match.title.credits";

/** The analysts' names, carried over to the next title card. A convenience: losing them costs a retype. */
export function rememberedCredits(): string {
  try {
    return localStorage.getItem(CREDITS_KEY) ?? "";
  } catch {
    return "";
  }
}

function rememberCredits(names: string) {
  try {
    localStorage.setItem(CREDITS_KEY, names);
  } catch {
    // Private window: nothing to keep them in.
  }
}

/** A picture as a data URL, no wider or taller than `max`: it travels inside the sequence. */
export function logoDataUrl(file: Blob, max = 1200): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const fit = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(img.naturalWidth * fit);
      canvas.height = Math.round(img.naturalHeight * fit);
      canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL("image/png"));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Immagine non leggibile"));
    };
    img.src = url;
  });
}

function TitleFields({ title, onItem }: { title: TitleCard; onItem: Props["onItem"] }) {
  const set = (patch: Partial<TitleCard>) => {
    const next = { ...title, ...patch };
    onItem({ title: next, label: titleLabel(next) } as Partial<CardItem>);
  };
  const line = (id: string, label: string, key: "eyebrow" | "team" | "credit_label" | "credits") => (
    <label className="field">
      <span>{label}</span>
      <input id={id} className="input" value={title[key]} onChange={(e) => {
        if (key === "credits") rememberCredits(e.target.value);
        set({ [key]: e.target.value });
      }} />
    </label>
  );
  return (
    <>
      {line("ei-title-eyebrow", "Intestazione", "eyebrow")}
      {line("ei-title-team", "Squadra", "team")}
      <label className="field">
        <span>Fase (massimo due righe)</span>
        <textarea id="ei-title-phase" className="input ei-text" rows={2} value={title.phase} onChange={(e) => set({ phase: e.target.value })} />
      </label>
      <label className="field">
        <span>Descrizione</span>
        <textarea id="ei-title-text" className="input ei-text" rows={2} value={title.text} onChange={(e) => set({ text: e.target.value })} />
      </label>
      {line("ei-title-credit-label", "Etichetta autori", "credit_label")}
      {line("ei-title-credits", "Autori", "credits")}
    </>
  );
}

const playerName = (p: LineupPlayer) => [p.number ?? "", p.name || "senza nome"].filter((x) => x !== "").join(" · ");

/** One player of a line-up card: number, surname, who he changes places with, and the way to or from the bench. */
function LineupRow({ card, player, starter, onLineup }: { card: LineupCard; player: LineupPlayer; starter: boolean; onLineup: Props["onLineup"] }) {
  const others = [...card.starters, ...card.bench].filter((p) => p.id !== player.id);
  return (
    <div className="ei-lineup-row">
      <input className="input mono" inputMode="numeric" value={player.number ?? ""} aria-label="Numero" placeholder="n°"
        onChange={(e) => {
          const digits = e.target.value.replace(/\D/g, "").slice(0, 3);
          onLineup(editPlayer(card, player.id, { number: digits ? Number(digits) : null }), `number:${player.id}`);
        }} />
      <input className="input" value={player.name} aria-label="Cognome" placeholder="Cognome"
        onChange={(e) => onLineup(editPlayer(card, player.id, { name: e.target.value }), `name:${player.id}`)} />
      <Select className="select ei-lineup-swap" value="" aria-label={`Scambia ${playerName(player)} con…`} title="Scambia di posto con…"
        onChange={(value) => value && onLineup(swapPlayers(card, player.id, value))}>
        <option value="">⇄</option>
        <optgroup label="Titolari">
          {others.filter((p) => card.starters.some((x) => x.id === p.id)).map((p) => <option key={p.id} value={p.id}>{playerName(p)}</option>)}
        </optgroup>
        <optgroup label="Panchina">
          {others.filter((p) => card.bench.some((x) => x.id === p.id)).map((p) => <option key={p.id} value={p.id}>{playerName(p)}</option>)}
        </optgroup>
      </Select>
      {starter ? (
        <button className="btn sm" onClick={() => onLineup(toBench(card, player.id))} title="Manda in panchina (il posto resta vuoto)" aria-label={`Manda ${playerName(player)} in panchina`}><Icon icon={ArrowDown} /></button>
      ) : card.starters.length < 11 ? (
        <button className="btn sm" onClick={() => onLineup(toEleven(card, player.id))} title="Metti tra i titolari, al centro del campo: poi trascinalo al suo posto" aria-label={`Metti ${playerName(player)} tra i titolari`}><Icon icon={ArrowUp} /></button>
      ) : (
        <button className="btn sm" onClick={() => onLineup(removeFromBench(card, player.id))} title="Togli dalla panchina" aria-label={`Togli ${playerName(player)} dalla panchina`}><Icon icon={X} /></button>
      )}
    </div>
  );
}

/** The line-up card: what it says, the formation, and each player. Places on the pitch are changed by dragging the discs. */
function LineupFields({ card, teams, look, hasRoster, onLineup, onLineupReset }: { card: LineupCard } & Pick<Props, "teams" | "look" | "hasRoster" | "onLineup" | "onLineupReset">) {
  const listed = FORMATIONS.includes(card.formation);
  // From the keeper forward, each line from the left: as one reads a team sheet.
  const starters = [...card.starters].sort((a, b) => Math.round(a.x * 12) - Math.round(b.x * 12) || a.y - b.y);
  const blank = [...card.starters, ...card.bench].every((p) => !p.name && p.number == null);
  return (
    <>
      {!hasRoster && blank && (
        <p className="notice ei-note" id="ei-lineup-empty">
          {teams[look.side]} non ha ancora una rosa. Importa le rose in Prepara e poi premi «Rileggi dalla rosa»; intanto puoi scrivere numeri e cognomi a mano.
        </p>
      )}
      {card.side !== look.side && (
        <p className="notice ei-note">Questa formazione è di {teams[card.side]}, ma logo e colori sono di {teams[look.side]}: «Rileggi dalla rosa» la sostituisce.</p>
      )}
      <label className="field">
        <span>Intestazione</span>
        <input id="ei-lineup-label" className="input" value={card.label} placeholder={LINEUP_LABEL} list="ei-lineup-labels" onChange={(e) => onLineup({ ...card, label: e.target.value }, "label")} />
        <datalist id="ei-lineup-labels">
          <option value="Formazione" />
          <option value="Probabile formazione" />
          <option value="Formazione tipo" />
        </datalist>
      </label>
      <label className="field">
        <span>Squadra</span>
        <input id="ei-lineup-team" className="input" value={card.team} onChange={(e) => onLineup({ ...card, team: e.target.value }, "team")} />
      </label>
      <div className="field">
        <span>Modulo</span>
        <div className="ei-row">
          <Select id="ei-lineup-formation" className="select" value={listed ? card.formation : ""} aria-label="Modulo" onChange={(value) => value && onLineup(setFormation(card, value))}>
            {!listed && <option value="">Altro…</option>}
            {FORMATIONS.map((f) => <option key={f} value={f}>{f}</option>)}
          </Select>
          <input id="ei-lineup-formation-text" className="input mono" key={card.formation} defaultValue={card.formation} spellCheck={false} aria-label="Modulo, scritto a mano" placeholder="es. 4-3-3"
            onBlur={(e) => onLineup(setFormation(card, e.target.value))}
            onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
        </div>
        <p className="muted ei-note">Cambiando modulo i giocatori si rimettono in linea. Per spostarne uno, trascina il suo pallino sul campo.</p>
      </div>
      <label className="field">
        <span>Allenatore (facoltativo)</span>
        <input id="ei-lineup-coach" className="input" value={card.coach} onChange={(e) => onLineup({ ...card, coach: e.target.value }, "coach")} />
      </label>
      <label className="ei-check">
        <input id="ei-lineup-bench" type="checkbox" checked={card.showBench} onChange={(e) => onLineup({ ...card, showBench: e.target.checked })} />
        Mostra la panchina
      </label>

      <div className="ei-section" id="ei-lineup-starters">
        <h4>Titolari ({card.starters.length})</h4>
        {starters.map((p) => <LineupRow key={p.id} card={card} player={p} starter onLineup={onLineup} />)}
      </div>
      <div className="ei-section" id="ei-lineup-subs">
        <h4>Panchina ({card.bench.length})</h4>
        {card.bench.map((p) => <LineupRow key={p.id} card={card} player={p} starter={false} onLineup={onLineup} />)}
        <div className="ei-buttons">
          <button className="btn sm" onClick={() => onLineup(addToBench(card))}>Aggiungi un giocatore</button>
        </div>
      </div>
      <div className="ei-section">
        <div className="ei-buttons">
          <button id="ei-lineup-reset" className="btn sm" onClick={onLineupReset} title="Rifà il cartello dalla rosa di Prepara: titolari, panchina, modulo e posti. Le modifiche fatte qui si perdono (si può annullare).">Rileggi dalla rosa</button>
        </div>
      </div>
    </>
  );
}

/** The main colour of a crest just chosen. */
function logoColor(url: string): Promise<string | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 64;
      const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
      ctx.drawImage(img, 0, 0, 64, 64);
      resolve(dominantColor(ctx.getImageData(0, 0, 64, 64).data));
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

/** Crest and colours of banner and title cards, for the whole sequence: they come from the team, and can be changed. */
function StudioLookFields({ look, theme, teams, onTheme }: Props) {
  const file = useRef<HTMLInputElement>(null);
  // The name is only known until the page is left: after that the crest is just "a file of one's own".
  const [fileName, setFileName] = useState("");
  const colorRow = (label: string, id: string, value: string, custom: string | undefined, key: "accent" | "background") => (
    <div className="field">
      <span>{label}</span>
      <div className="ei-look-color">
        <input id={id} type="color" className="color-input sm" value={value} onChange={(e) => onTheme({ [key]: e.target.value })} aria-label={label} />
        <input id={`${id}-hex`} className="input mono" key={value} defaultValue={value} spellCheck={false} aria-label={`${label}, codice`}
          onBlur={(e) => { if (isHex(e.target.value.trim())) onTheme({ [key]: e.target.value.trim() }); }}
          onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
        <button className="btn sm" disabled={!custom} onClick={() => onTheme({ [key]: undefined })} title="Torna al colore della squadra">Auto</button>
      </div>
    </div>
  );
  return (
    <div className="ei-section ei-look">
      <h4>Logo e colori (banner e cartelli)</h4>
      <label className="field">
        <span>Squadra</span>
        <Select id="ei-look-side" className="select" value={look.side} onChange={(value) => onTheme({ side: value as Side, logo: undefined, logoAccent: undefined, noLogo: undefined, accent: undefined, background: undefined })}>
          <option value="home">{teams.home}</option>
          <option value="away">{teams.away}</option>
        </Select>
      </label>
      <div className="field">
        <span>Logo</span>
        <div className="ei-look-logo">
          {look.logo ? <img src={look.logo} alt="" /> : <span className="muted ei-note">Nome della squadra</span>}
          {/* The browser's own file button is in English: hidden, with a button of ours in its place. */}
          <input id="ei-look-file" ref={file} type="file" accept="image/*" hidden tabIndex={-1} onChange={(e) => {
            const picked = e.target.files?.[0];
            e.target.value = "";
            if (!picked) return;
            // Big enough for the title card, not more: it is saved with every edit.
            void logoDataUrl(picked, 800)
              .then(async (logo) => {
                onTheme({ logo, noLogo: undefined, logoAccent: (await logoColor(logo)) ?? undefined });
                setFileName(picked.name);
              })
              .catch(() => setFileName(""));
          }} />
        </div>
        <div className="ei-look-file">
          <button id="ei-look-pick" className="btn sm" onClick={() => file.current?.click()}>Scegli un file…</button>
          <span className="muted ei-sub" id="ei-look-file-name" title={theme?.logo ? fileName : undefined}>{theme?.logo ? fileName || "File caricato" : "Nessun file"}</span>
        </div>
        <div className="ei-buttons">
          {theme?.logo && <button className="btn sm" onClick={() => onTheme({ logo: undefined, logoAccent: undefined })}>Logo della squadra</button>}
          {look.logo
            ? <button className="btn sm" onClick={() => onTheme({ noLogo: true })}>Togli il logo</button>
            : <button className="btn sm" onClick={() => onTheme({ noLogo: undefined })}>Rimetti il logo</button>}
        </div>
      </div>
      {colorRow("Colore", "ei-look-accent", look.accent, theme?.accent, "accent")}
      {colorRow("Sfondo", "ei-look-back", look.background, theme?.background, "background")}
    </div>
  );
}

function BannerFields(props: Props & { item: Item }) {
  const { item, bannerInfo, onItem } = props;
  return (
    <div className="ei-banner">
      <div className="ei-head">
        <span className="badge">Banner</span>
        {bannerInfo && <span className="muted tabular">{bannerInfo.number} / {bannerInfo.total}</span>}
      </div>
      <label className="ei-check">
        <input id="ei-banner-show" type="checkbox" checked={!item.banner_hidden} onChange={(e) => onItem({ banner_hidden: e.target.checked ? undefined : true })} />
        Mostra su questa clip
      </label>
      {!item.banner_hidden && (
        <>
          <label className="field">
            <span>Titolo</span>
            <input id="ei-banner-title" className="input" value={item.banner_title ?? ""} placeholder={bannerInfo?.title}
              onChange={(e) => onItem({ banner_title: e.target.value || undefined })} />
          </label>
          <label className="field">
            <span>Descrizione</span>
            <input id="ei-banner-text" className="input" value={item.banner_text ?? ""} placeholder={bannerInfo?.text}
              onChange={(e) => onItem({ banner_text: e.target.value || undefined })} />
          </label>
        </>
      )}
      <StudioLookFields {...props} />
    </div>
  );
}

const FOLLOW_LABELS: Record<CropFollow, string> = { fixed: "Ferma", player: "Segue un giocatore", ball: "Segue il pallone" };

/** Where the window of a vertical or square video stands on this clip: still, or following a player or the ball. */
function CropFields({ item, format, controls }: { item: Item; format: VideoFormat; controls: CropControls }) {
  const crop: Crop = item.crop ?? { x: 0.5 };
  const follow: CropFollow = crop.follow && crop.track?.length ? crop.follow : "fixed";
  const isClip = item.kind === "clip";
  return (
    <div className="field ei-crop">
      <span>Inquadratura {format}</span>
      <div className="ei-chips" role="group" aria-label="Inquadratura">
        <button className={`btn sm${follow === "fixed" && !controls.picking ? " on" : ""}`} onClick={() => controls.onCrop({ ...crop, follow: "fixed" })}>Ferma</button>
        {isClip && (
          <button id="ei-crop-player" className={`btn sm${follow === "player" || controls.picking ? " on" : ""}`} disabled={controls.busy} onClick={controls.onPickPlayer}
            title="Clicca poi il giocatore nell'anteprima: la finestra lo segue da quel momento">
            Segui un giocatore
          </button>
        )}
        {isClip && (
          <button id="ei-crop-ball" className={`btn sm${follow === "ball" ? " on" : ""}`} disabled={controls.busy} onClick={controls.onFollowBall}
            title="Dalla pre-analisi AI: la finestra segue il pallone e salta agli stacchi di regia">
            Segui il pallone
          </button>
        )}
      </div>
      {follow === "fixed" && (
        <label className="ei-crop-range">
          <span className="muted">Posizione</span>
          <input id="ei-crop-x" type="range" min={0} max={1} step={0.005} value={crop.x} onChange={(e) => controls.onCrop({ ...crop, x: Number(e.target.value), follow: "fixed" })} />
        </label>
      )}
      <span className="muted ei-crop-note">
        {controls.busy ? "Tracciamento in corso…"
          : controls.picking ? "Clicca il giocatore da seguire nell'anteprima."
          : controls.status || (follow !== "fixed" ? `${FOLLOW_LABELS[follow]}; si ferma al bordo del fotogramma.` : "La parte chiara dell'anteprima è quella che esce.")}
      </span>
    </div>
  );
}

function ItemPanel(props: Props & { item: Item }) {
  const { item, isFirst, sourceEvent, stale, onItem, onTrimTo, onDeleteItem, onDuration } = props;
  const clip = item.kind === "clip" ? (item as ClipItem) : null;
  return (
    <div className="ei">
      <div className="ei-head">
        <span className="badge">{item.kind === "freeze" ? "Fermo immagine" : item.kind === "card" ? (item.numbers ? "Cartello numeri" : item.lineup ? "Cartello formazione" : "Cartello") : "Clip"}</span>
        <span className="muted tabular">{formatTime(itemLength(item))}</span>
      </div>
      {item.kind === "card" && item.numbers ? <>
        <label className="field">
          <span>Intestazione</span>
          <input id="ei-numbers-label" className="input" value={item.numbers.label} onChange={(e) => onItem({ numbers: { ...item.numbers!, label: e.target.value } })} />
        </label>
        <p className="muted ei-note">Risultati e medie vengono da ESPN, contati come nella pagina «Risultati e numeri» del report. Sono fissati nel cartello: per aggiornarli aggiungi un nuovo cartello «Numeri».</p>
        <StudioLookFields {...props} />
      </>
      : item.kind === "card" && item.lineup ? <><LineupFields card={item.lineup} {...props} /><StudioLookFields {...props} /></>
      : item.kind === "card" && item.title ? <><TitleFields title={item.title} onItem={onItem} /><StudioLookFields {...props} /></> : (
      <label className="field">
        <span>Titolo</span>
        {item.kind === "card" ? (
          <textarea id="ei-label" className="input ei-text" rows={2} value={item.label} onChange={(e) => onItem({ label: e.target.value })} autoFocus />
        ) : (
          <input id="ei-label" className="input" value={item.label} onChange={(e) => onItem({ label: e.target.value })} />
        )}
      </label>
      )}

      {isVertical(props.format) && props.crop && item.kind !== "card" && <CropFields item={item} format={props.format} controls={props.crop} />}

      {props.banner?.on && item.kind !== "card" && <BannerFields {...props} />}

      {item.kind !== "card" && props.reportNote}

      {clip && (
        <>
          <div className="ei-row ei-trim">
            <div className="field">
              <span>Inizio</span>
              <div className="ei-nudge">
                <button className="btn sm" onClick={() => onTrimTo("start", -0.5 / clip.speed)}>−0,5</button>
                <span className="mono">{formatTime(clip.src_in, 25)}</span>
                <button className="btn sm" onClick={() => onTrimTo("start", 0.5 / clip.speed)}>+0,5</button>
              </div>
            </div>
            <div className="field">
              <span>Fine</span>
              <div className="ei-nudge">
                <button className="btn sm" onClick={() => onTrimTo("end", -0.5 / clip.speed)}>−0,5</button>
                <span className="mono">{formatTime(clip.src_out, 25)}</span>
                <button className="btn sm" onClick={() => onTrimTo("end", 0.5 / clip.speed)}>+0,5</button>
              </div>
            </div>
          </div>
          <label className="field">
            <span>Velocità</span>
            <Select id="ei-speed" className="select" value={clip.speed} onChange={(value) => onItem({ speed: Number(value) } as Partial<ClipItem>)}>
              {SPEEDS.map((s) => <option key={s} value={s}>{s === 1 ? "Normale" : `${String(s).replace(".", ",")}× ${s < 1 ? "(rallenty)" : ""}`}</option>)}
            </Select>
          </label>
          {stale && sourceEvent && (
            <div className="notice ei-stale">
              <span className="warn-icon">Il tag d'origine è stato modificato in Analisi.</span>
              <button
                className="btn sm"
                onClick={() => onItem({ src_in: sourceEvent.start, src_out: sourceEvent.end, event_start: sourceEvent.start, event_end: sourceEvent.end } as Partial<ClipItem>)}
              >
                Allinea al tag
              </button>
            </div>
          )}
        </>
      )}

      {item.kind !== "clip" && (
        <div className="field">
          <span>Durata (s)</span>
          <DurationField value={item.duration} onCommit={onDuration} />
          <div className="ei-chips">
            {FREEZE_PRESETS.map((v) => (
              <button key={v} className={`btn sm${item.duration === v ? " on" : ""}`} onClick={() => onDuration(v)}>{String(v).replace(".", ",")}</button>
            ))}
          </div>
        </div>
      )}

      <div className="ei-row">
        <label className="field">
          <span>Ingresso</span>
          <Select id="ei-transition" className="select" value={item.transition} disabled={isFirst} onChange={(value) => onItem({ transition: value as Item["transition"] })}>
            <option value="cut">Stacco</option>
            <option value="dissolve">Dissolvenza</option>
          </Select>
        </label>
        <label className="field">
          <span>Durata (s)</span>
          <input id="ei-trans-d" className="input" type="number" min={0.2} max={3} step={0.1} value={num(item.transition_duration)}
            disabled={isFirst || item.transition !== "dissolve"} onChange={(e) => onItem({ transition_duration: Math.max(0.2, Number(e.target.value) || 0.2) })} />
        </label>
      </div>
      <div className="ei-foot">
        <button className="btn sm danger" onClick={onDeleteItem} title="Toglie dal montaggio (Canc): tag e video restano">Togli dal montaggio</button>
      </div>
    </div>
  );
}

/**
 * What a duration field holds once confirmed: a number of seconds within the limits, or null
 * (empty, or not a number) to keep the duration as it is.
 */
export function parseDuration(text: string, min = 0.5, max = 60): number | null {
  const value = Number(text.trim().replace(",", "."));
  if (!text.trim() || !Number.isFinite(value) || value <= 0) return null;
  return Math.round(Math.max(min, Math.min(max, value)) * 100) / 100;
}

/** Typed freely, applied on Enter or on leaving the field: while it is being typed in, a half-written value changes nothing. */
function DurationField({ value, onCommit }: { value: number; onCommit: (seconds: number) => void }) {
  const [text, setText] = useState(String(num(value)));
  useEffect(() => setText(String(num(value))), [value]);
  const commit = () => {
    const next = parseDuration(text);
    if (next === null || next === num(value)) setText(String(num(value)));
    else onCommit(next);
  };
  return (
    <input id="ei-freeze" className="input" type="number" min={0.5} max={60} step={0.5} value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
        if (e.key === "Escape") setText(String(num(value)));
      }} />
  );
}

const deg = (r: number) => Math.round((r * 180) / Math.PI);

/** One of the three groups of a graphic's inspector: a header that opens and closes it, and says the essential when closed. */
function Group({ id, open, summary, onToggle, children }: { id: GroupId; open: boolean; summary: string; onToggle: (id: GroupId) => void; children: React.ReactNode }) {
  return (
    <section className={`ei-group${open ? " open" : ""}`} id={`eg-group-${id}`}>
      <button type="button" className="ei-group-head" aria-expanded={open} aria-controls={`eg-group-${id}-body`} onClick={() => onToggle(id)}>
        <span className="ei-group-caret" aria-hidden>{open ? <Icon icon={ChevronDown} /> : <Icon icon={ChevronRight} />}</span>
        <span className="ei-group-title">{GROUP_TITLES[id]}</span>
        {summary && <span className="ei-group-sum muted tabular">{summary}</span>}
      </button>
      {open && <div className="ei-group-body" id={`eg-group-${id}-body`}>{children}</div>}
    </section>
  );
}

/** A slider on one line: its name, then the slider. */
function Slide({ id, label, ...range }: { id: string; label: string; min: number; max: number; step?: number; value: number; onChange: (v: number) => void }) {
  const { onChange, ...rest } = range;
  return (
    <label className="ei-slide">
      <span>{label}</span>
      <input id={id} type="range" {...rest} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

function Check({ id, label, checked, onChange }: { id: string; label: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="ei-check">
      <input id={id} type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

function GraphicPanel(props: Props & { graphic: Graphic; item: Item }) {
  const { graphic: g, item, localTime, onGraphic, onDuplicateGraphic, onDeleteGraphic, playersKnown, analysisStatus, onAnalyse, groundKnown, onGround, trackingId, trackStatus, trackBusy, onTrackMode, onAutoTrack } = props;
  const max = itemLength(item);
  const tracking = trackingId === g.id;
  const size = sizeOf(g);
  const keys = keyframeCount(g);
  const fade = g.fadeIn === g.fadeOut ? g.fadeIn : -1;
  const shown = controlsFor(g, { kind: item.kind, playersKnown });
  const has = (id: ControlId) => shown.head.includes(id) || shown.look.includes(id) || shown.time.includes(id) || shown.follow.includes(id);
  const [open, setOpen] = useState<OpenGroups>(() => loadOpen(storage()));
  const [eachFade, setEachFade] = useState(false);
  const toggle = (id: GroupId) => setOpen((now) => {
    const next = { ...now, [id]: !now[id] };
    saveOpen(storage(), next);
    return next;
  });
  const here = () => {
    const t = localTime();
    return t == null ? null : Math.max(0, Math.min(max, t));
  };

  const follow = (
    <>
      {has("attached") && <p className="muted ei-note">Segue da solo i pallini a cui è collegata.</p>}
      {(has("auto") || has("manual")) && (
        <div className="ei-buttons">
          {has("auto") && (
            <button id="eg-follow" className="btn sm" disabled={trackBusy} onClick={() => onAutoTrack([g.id], true)}
              title="Segue il giocatore dal fotogramma in cui è stata disegnata fino a quando sparisce: con la pre-analisi AI se c'è, altrimenti sull'immagine">
              {trackBusy ? "Tracciamento in corso…" : keys > 0 ? "Segui di nuovo" : "Segui il giocatore"}
            </button>
          )}
          <button id="eg-track" className={`btn sm${tracking ? " on" : ""}`} aria-pressed={tracking} onClick={() => onTrackMode(tracking ? null : g.id)}
            title="Dai tu le posizioni: vai ai vari momenti e trascina il pallino numerato sul giocatore">
            {tracking ? "Fine" : has("auto") ? "A mano" : "Sposta nel tempo"}
          </button>
          {has("clearTrack") && <button id="eg-untrack" className="btn sm" onClick={() => onGraphic({ tracks: undefined })} title="Torna ferma dov'è stata disegnata">Lascia ferma</button>}
        </div>
      )}
      {tracking && (
        <>
          <p className="muted ei-note">Vai ai vari momenti e trascina il pallino numerato sul giocatore: ogni rilascio salva una posizione, in mezzo il movimento è calcolato.</p>
          {has("auto") && (
            <button id="eg-autotrack" className="btn sm" disabled={trackBusy} onClick={() => onAutoTrack([g.id], false)} title="Dalla testina alla fine del disegno">
              {trackBusy ? "Tracciamento in corso…" : "Traccia da qui in automatico"}
            </button>
          )}
        </>
      )}
      {has("auto") && !playersKnown && keys === 0 && !tracking && <p className="muted ei-note">Senza pre-analisi AI il giocatore è seguito sull'immagine: funziona, ma si perde più spesso.</p>}
      {trackStatus && <p className="ei-note" role="status">{trackStatus}</p>}
    </>
  );

  const look = (
    <>
      <div className="ei-swatches">
        {PALETTE.map((c) => (
          <button key={c} className={`ei-swatch${g.color === c ? " on" : ""}`} style={{ background: c }} onClick={() => onGraphic({ color: c })} aria-label={`Colore ${c}`} aria-pressed={g.color === c} />
        ))}
        <input id="eg-color" type="color" className="color-input sm" value={g.color} onChange={(e) => onGraphic({ color: e.target.value })} aria-label="Altro colore" title="Altro colore" />
      </div>
      {has("size") && <Slide id="eg-size" label="Dimensione" min={24} max={110} value={g.size ?? 44} onChange={(v) => onGraphic({ size: v })} />}
      {has("band") && <Slide id="eg-band" label="Bordo" min={0} max={0.6} step={0.02} value={g.band ?? SPOT_BAND} onChange={(v) => onGraphic({ band: v })} />}
      {has("ringBand") && <Slide id="eg-band" label="Anello" min={0.1} max={0.7} step={0.02} value={g.band ?? RING_BAND} onChange={(v) => onGraphic({ band: v })} />}
      {has("width") && <Slide id="eg-width" label="Spessore" min={2} max={30} value={g.width} onChange={(v) => onGraphic({ width: v })} />}
      {has("fill") && (
        <Slide id="eg-fill" label={g.type === "spotlight" ? "Scurisci" : g.beam ? "Luce" : "Riempimento"} min={0} max={0.9} step={0.05} value={g.fill ?? 0} onChange={(v) => onGraphic({ fill: v })} />
      )}
      {has("labelSize") && <Slide id="eg-lsize" label="Etichetta" min={18} max={90} value={g.size ?? 34} onChange={(v) => onGraphic({ size: v })} />}
      {(has("dashed") || has("straighten")) && (
        <div className="ei-pair">
          {has("dashed") && <Check id="eg-dash" label="Tratteggiata" checked={!!g.dashed} onChange={(on) => onGraphic({ dashed: on })} />}
          {has("straighten") && (
            <button className="btn sm" onClick={() => { const s = straightenArrow(g); onGraphic({ type: s.type, points: s.points, tracks: s.tracks, anchors: s.anchors }); }}>Raddrizza</button>
          )}
        </div>
      )}
      {has("under") && (
        <>
          <div className="ei-pair">
            <Check id="eg-under" label="Sotto ai giocatori" checked={!!g.under} onChange={(on) => onGraphic({ under: on })} />
            <Check id="eg-ground" label="Sul campo (3D)" checked={g.ground !== undefined} onChange={onGround} />
          </div>
          {g.under && !playersKnown && (
            <>
              <p className="muted ei-note">Serve la pre-analisi AI di questo video: senza, il disegno resta sopra ai giocatori.</p>
              <button id="eg-analyse" className="btn sm" disabled={!!analysisStatus} onClick={onAnalyse}>{analysisStatus || "Avvia la pre-analisi"}</button>
            </>
          )}
          {g.ground !== undefined && !groundKnown && <p className="muted ei-note">Qui la prospettiva del campo non è affidabile (o manca la pre-analisi): il disegno resta piatto.</p>}
        </>
      )}
      {has("cone") && (
        <div className="ei-pair">
          <Check id="eg-cone" label="Cono di luce" checked={!!g.cone} onChange={(on) => onGraphic({ cone: on })} />
          <Check id="eg-darken" label="Scurisci il resto" checked={darkens(g)} onChange={(on) => onGraphic({ darken: on })} />
        </div>
      )}
      {(has("ring") || has("beam") || has("flash")) && (
        <div className="ei-pair">
          {has("ring") && <Check id="eg-ring" label="Anello" checked={!!g.ring && !g.beam} onChange={(on) => onGraphic({ ring: on, beam: false, glow: on ? g.glow : undefined })} />}
          {has("beam") && <Check id="eg-beam" label="Faro 3D" checked={!!g.beam} onChange={(on) => onGraphic({ beam: on, ring: on ? false : g.ring })} />}
          {has("flash") && <Check id="eg-flash" label="Flash all'entrata" checked={!!g.flash} onChange={(on) => onGraphic({ flash: on })} />}
        </div>
      )}
      {has("glow") && (
        <div className="ei-listrow">
          <Check id="eg-glow" label="Luce che ruota" checked={!!g.glow} onChange={(on) => onGraphic({ glow: on ? "white" : undefined })} />
          {g.glow && (
            <Select id="eg-glowc" className="select" value={g.glow} onChange={(value) => onGraphic({ glow: value as Graphic["glow"] })} aria-label="Colore della luce">
              <option value="white">Bianca</option>
              <option value="match">Colore dell'anello</option>
            </Select>
          )}
        </div>
      )}
      {has("rotation") && (
        <div className="ei-listrow">
          <Slide id="eg-rot" label={`Rotazione ${deg(g.rotation ?? 0)}°`} min={-180} max={180} value={deg(g.rotation ?? 0)} onChange={(v) => onGraphic({ rotation: (v * Math.PI) / 180 })} />
          <button className="btn sm" disabled={!g.rotation} onClick={() => onGraphic({ rotation: 0 })} title="Azzera la rotazione" aria-label="Azzera la rotazione"><Icon icon={RotateCcw} /></button>
        </div>
      )}
      {has("zoom") && (
        <>
          <Slide id="eg-zoom" label={`Zoom ${(g.zoom ?? LENS_ZOOM).toFixed(1).replace(".", ",")}×`} min={1.5} max={4} step={0.1} value={g.zoom ?? LENS_ZOOM} onChange={(v) => onGraphic({ zoom: v })} />
          <Slide id="eg-radius" label="Grandezza" min={0.02} max={0.4} step={0.005} value={g.radius ?? LENS_RADIUS} onChange={(v) => onGraphic({ radius: v })} />
          <div className="ei-pair">
            <Check id="eg-square" label="Rettangolare" checked={!!g.square} onChange={(on) => onGraphic({ square: on })} />
            <button className="btn sm" onClick={() => onGraphic({ points: [g.points[0], g.points[0]] })}>Riporta sul punto</button>
          </div>
        </>
      )}
      {has("sizeWH") && size && (
        <>
          <Slide id="eg-size-w" label="Larghezza" min={0.005} max={0.6} step={0.005} value={size.w} onChange={(v) => onGraphic({ points: withSize(g, v, size.h).points })} />
          <Slide id="eg-size-h" label="Profondità" min={0.005} max={0.6} step={0.005} value={size.h} onChange={(v) => onGraphic({ points: withSize(g, size.w, v).points })} />
        </>
      )}
      {has("resize") && (
        <div className="ei-listrow">
          <span>Grandezza</span>
          <button className="btn sm" onClick={() => onGraphic({ points: resize(g, 0.85).points })} title="Più piccolo" aria-label="Più piccolo">−</button>
          <button className="btn sm" onClick={() => onGraphic({ points: resize(g, 1.18).points })} title="Più grande" aria-label="Più grande">+</button>
        </div>
      )}
    </>
  );

  const time = (
    <>
      <div className="ei-row">
        <label className="field">
          <span>Compare a (s)</span>
          <input id="eg-start" className="input" type="number" min={0} max={max} step={0.1} value={num(g.start)}
            onChange={(e) => onGraphic({ start: Math.max(0, Math.min(max - 0.1, Number(e.target.value) || 0)) })} />
        </label>
        <label className="field">
          <span>Durata (s)</span>
          <input id="eg-dur" className="input" type="number" min={0.1} max={max} step={0.1} value={num(g.duration)}
            onChange={(e) => onGraphic({ duration: Math.max(0.1, Math.min(max - g.start, Number(e.target.value) || 0.1)) })} />
        </label>
      </div>
      <div className="ei-buttons">
        <button className="btn sm" onClick={() => { const t = here(); if (t != null) onGraphic({ start: t, duration: Math.max(0.1, g.start + g.duration - t) }); }}>Compare qui</button>
        <button className="btn sm" onClick={() => { const t = here(); if (t != null && t > g.start) onGraphic({ duration: t - g.start }); }}>Sparisce qui</button>
        <button className="btn sm" onClick={() => onGraphic({ start: 0, duration: max })}>{item.kind === "clip" ? "Tutta la clip" : "Tutta la durata"}</button>
      </div>
      <div className="field">
        <span>Entrata e uscita (s)</span>
        <div className="ei-chips">
          <button className={`btn sm${fade === 0 ? " on" : ""}`} onClick={() => onGraphic({ fadeIn: 0, fadeOut: 0 })}>Nessuna</button>
          {ANIM_PRESETS.map((v) => (
            <button key={v} className={`btn sm${fade === v ? " on" : ""}`} onClick={() => onGraphic({ fadeIn: v, fadeOut: v })}>{String(v).replace(".", ",")}</button>
          ))}
          <button id="eg-fade-each" className={`btn sm${has("fadeEach") || eachFade ? " on" : ""}`} aria-pressed={has("fadeEach") || eachFade} disabled={has("fadeEach")} onClick={() => setEachFade((on) => !on)}
            title="Entrata e uscita con durate diverse">Diverse…</button>
        </div>
      </div>
      {(has("fadeEach") || eachFade) && (
        <div className="ei-row">
          <label className="field">
            <span>Entrata (s)</span>
            <input id="eg-fin" className="input" type="number" min={0} max={5} step={0.1} value={num(g.fadeIn)} onChange={(e) => onGraphic({ fadeIn: Math.max(0, Number(e.target.value) || 0) })} />
          </label>
          <label className="field">
            <span>Uscita (s)</span>
            <input id="eg-fout" className="input" type="number" min={0} max={5} step={0.1} value={num(g.fadeOut)} onChange={(e) => onGraphic({ fadeOut: Math.max(0, Number(e.target.value) || 0) })} />
          </label>
        </div>
      )}
    </>
  );

  const bodies: Record<GroupId, React.ReactNode> = { follow, look, time };
  return (
    <div className="ei ei-graphic">
      <div className="ei-head">
        <span className="badge">{g.fillOnly ? "Area colorata" : GRAPHIC_LABELS[g.type]}</span>
        <span className="muted ei-sub">su: {item.label}</span>
      </div>
      {has("text") && (
        <>
          <label className="field">
            <span>Testo</span>
            <textarea id="eg-text" className="input ei-text" rows={2} value={g.text ?? ""} onChange={(e) => onGraphic({ text: e.target.value })} />
          </label>
          <Check id="eg-nobox" label="Senza sfondo" checked={!!g.noBox} onChange={(on) => onGraphic({ noBox: on })} />
        </>
      )}
      {has("label") && (
        <label className="ei-slide">
          <span>Etichetta</span>
          <input id="eg-label" className="input" placeholder="es. 2 contro 2" value={g.label ?? ""} onChange={(e) => onGraphic({ label: e.target.value })} />
        </label>
      )}
      {groupOrder(item.kind).filter((id) => shown[id].length > 0).map((id) => (
        <Group key={id} id={id} open={open[id]} onToggle={toggle} summary={open[id] && id !== "follow" ? "" : groupSummary(id, g, max, keys)}>
          {bodies[id]}
        </Group>
      ))}

      {g.group && <GroupPanel {...props} />}

      <div className="ei-foot">
        <button id="eg-duplicate" className="btn sm" onClick={onDuplicateGraphic}>Duplica</button>
        <button id="eg-delete" className="btn sm danger" onClick={onDeleteGraphic} title="Elimina (Canc)">{g.group ? "Elimina tutto il gruppo" : "Elimina grafica"}</button>
      </div>
    </div>
  );
}

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Linked markers: each one, the lines between them, the area inside. */
function GroupPanel({ graphic: g, item, onSelectGraphic, onOther, onOthers, onDeleteOne, onConnect, onGroupFill, onAutoTrack, onTrackMode, trackingId, trackBusy }: Props & { graphic: Graphic; item: Item }) {
  const members = item.graphics.filter((o) => o.group === g.group);
  const markers = members.filter((o) => o.type === "circle");
  const lines = members.filter((o) => o.type === "line");
  const hasFill = members.some((o) => o.fillOnly);
  const number = (id: string | null | undefined) => markers.findIndex((m) => m.id === id) + 1;
  const resizeAll = (factor: number) => onOthers(markers.map((m) => [m.id, { points: resize(m, factor).points }]));
  // The size of the marker selected, or of the first when a line is selected.
  const model = sizeOf(g.type === "circle" ? g : markers[0]);
  const connect = () => {
    const a = selectValue("eg-link-a");
    const b = selectValue("eg-link-b");
    onConnect(a, b);
  };
  return (
    <div className="ei-section">
      <h4>Zona collegata</h4>
      <div className="ei-listrow">
        <span>Tutti i pallini</span>
        <button id="eg-all-small" className="btn sm" onClick={() => resizeAll(0.85)} title="Rimpicciolisci tutti">−</button>
        <button id="eg-all-big" className="btn sm" onClick={() => resizeAll(1.18)} title="Ingrandisci tutti">+</button>
        <button id="eg-all-same" className="btn sm" disabled={!model} title="Dà a tutti la misura di quello selezionato"
          onClick={() => model && onOthers(markers.map((m) => [m.id, { points: withSize(m, model.w, model.h).points }]))}>Stessa misura</button>
      </div>
      {lines.length > 0 && (
        <label className="field">
          <span>Spessore delle linee</span>
          <input id="eg-lines-width" type="range" min={2} max={30} value={lines[0].width} onChange={(e) => onOthers(lines.map((l) => [l.id, { width: Number(e.target.value) }]))} />
        </label>
      )}
      {markers.map((m, i) => (
        <div key={m.id} className="ei-listrow">
          <span><button className="btn ghost sm" onClick={() => onSelectGraphic(m.id)}>Pallino {i + 1}{m.id === g.id ? " ●" : ""}</button></span>
          <button className="btn sm" onClick={() => onOther(m.id, { points: resize(m, 0.85).points })} title="Rimpicciolisci">−</button>
          <button className="btn sm" onClick={() => onOther(m.id, { points: resize(m, 1.18).points })} title="Ingrandisci">+</button>
          <button className={`btn sm${trackingId === m.id ? " on" : ""}`} aria-pressed={trackingId === m.id} onClick={() => { onSelectGraphic(m.id); onTrackMode(trackingId === m.id ? null : m.id); }}>{m.tracks ? <>Segue <Icon icon={CheckIcon} size={14} /></> : "Segui"}</button>
        </div>
      ))}
      <button id="eg-trackall" className="btn sm" disabled={trackBusy || item.kind !== "clip"} onClick={() => onAutoTrack(markers.map((m) => m.id), true)}>
        {trackBusy ? "Tracciamento in corso…" : "Traccia tutti i giocatori"}
      </button>
      {lines.map((l) => (
        <div key={l.id} className="ei-listrow">
          <span className="tabular">Linea {number(l.anchors?.[0])} ↔ {number(l.anchors?.[1])}</span>
          <button className="btn sm" onClick={() => onDeleteOne(l.id)} title="Elimina questo collegamento" aria-label="Elimina questo collegamento"><Icon icon={X} /></button>
        </div>
      ))}
      {markers.length > 1 && (
        <div className="ei-listrow">
          <span>Collega</span>
          <Select id="eg-link-a" className="select" aria-label="Primo pallino" defaultValue={markers[markers.length - 1].id}>{markers.map((m, i) => <option key={m.id} value={m.id}>{i + 1}</option>)}</Select>
          <Select id="eg-link-b" className="select" aria-label="Secondo pallino" defaultValue={markers[0].id}>{markers.map((m, i) => <option key={m.id} value={m.id}>{i + 1}</option>)}</Select>
          <button className="btn sm" onClick={connect}>+</button>
        </div>
      )}
      {markers.length > 2 && (
        <label className="ei-check">
          <input id="eg-area" type="checkbox" checked={hasFill} onChange={(e) => onGroupFill(g.group!, e.target.checked)} />
          Area colorata dentro
        </label>
      )}
    </div>
  );
}
