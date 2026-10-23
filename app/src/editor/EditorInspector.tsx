import type { TagEvent } from "../api/types";
import { formatTime } from "../lib/format";
import { GRAPHIC_LABELS, PALETTE } from "./graphics";
import { itemLength, SPEEDS, type ClipItem, type Graphic, type Item } from "./model";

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
}

const num = (v: number) => Math.round(v * 100) / 100;

export function EditorInspector(props: Props) {
  const { item, graphic, graphicItem } = props;
  if (graphic && graphicItem) return <GraphicPanel {...props} graphic={graphic} item={graphicItem} />;
  if (item) return <ItemPanel {...props} item={item} />;
  return (
    <div className="ei">
      <h3>Montaggio</h3>
      <ul className="ei-help muted">
        <li>Aggiungi clip dal pannello a sinistra (+ o doppio clic).</li>
        <li>Trascina le clip nella timeline per riordinarle, tira i bordi per accorciarle.</li>
        <li><kbd>S</kbd> taglia alla testina · <kbd>F</kbd> fermo immagine di 3 s.</li>
        <li>Scegli uno strumento sopra il video e disegna sul fotogramma.</li>
        <li><kbd>Spazio</kbd> play · <kbd>←</kbd> <kbd>→</kbd> ±1 s · <kbd>,</kbd> <kbd>.</kbd> fotogramma · <kbd>Canc</kbd> elimina · <kbd>⌘Z</kbd> annulla.</li>
      </ul>
    </div>
  );
}

function ItemPanel({ item, isFirst, sourceEvent, stale, onItem, onTrimTo, onDeleteItem }: Props & { item: Item }) {
  const clip = item.kind === "clip" ? (item as ClipItem) : null;
  return (
    <div className="ei">
      <div className="ei-head">
        <span className="badge">{item.kind === "freeze" ? "Fermo immagine" : "Clip"}</span>
        <span className="muted tabular">{formatTime(itemLength(item))}</span>
      </div>
      <label className="field">
        <span>Titolo</span>
        <input id="ei-label" className="input" value={item.label} onChange={(e) => onItem({ label: e.target.value })} />
      </label>

      {clip && (
        <>
          <div className="ei-row">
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
            <select id="ei-speed" className="select" value={clip.speed} onChange={(e) => onItem({ speed: Number(e.target.value) } as Partial<ClipItem>)}>
              {SPEEDS.map((s) => <option key={s} value={s}>{s === 1 ? "Normale" : `${String(s).replace(".", ",")}× ${s < 1 ? "(rallenty)" : ""}`}</option>)}
            </select>
          </label>
          {stale && sourceEvent && (
            <div className="notice ei-stale">
              Il tag d'origine è stato modificato in Analisi.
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

      {item.kind === "freeze" && (
        <label className="field">
          <span>Durata (s)</span>
          <input id="ei-freeze" className="input" type="number" min={0.5} max={60} step={0.5} value={item.duration}
            onChange={(e) => onItem({ duration: Math.max(0.5, Number(e.target.value) || 0.5) })} />
        </label>
      )}

      <div className="ei-row">
        <label className="field">
          <span>Ingresso</span>
          <select id="ei-transition" className="select" value={item.transition} disabled={isFirst} onChange={(e) => onItem({ transition: e.target.value as Item["transition"] })}>
            <option value="cut">Stacco</option>
            <option value="dissolve">Dissolvenza</option>
          </select>
        </label>
        <label className="field">
          <span>Durata (s)</span>
          <input id="ei-trans-d" className="input" type="number" min={0.2} max={3} step={0.1} value={item.transition_duration}
            disabled={isFirst || item.transition !== "dissolve"} onChange={(e) => onItem({ transition_duration: Math.max(0.2, Number(e.target.value) || 0.2) })} />
        </label>
      </div>
      <div className="ei-actions">
        <button className="btn sm danger" onClick={onDeleteItem}>Elimina dal montaggio</button>
      </div>
    </div>
  );
}

function GraphicPanel({ graphic: g, item, localTime, onGraphic, onDuplicateGraphic, onDeleteGraphic }: Props & { graphic: Graphic; item: Item }) {
  const max = itemLength(item);
  const textual = g.type === "text" || g.type === "timer";
  const fillable = g.type === "circle" || g.type === "rect" || g.type === "zone" || g.type === "spotlight";
  const dashable = g.type === "line" || g.type === "arrow" || g.type === "curve" || g.type === "freehand";
  const here = () => {
    const t = localTime();
    return t == null ? null : Math.max(0, Math.min(max, t));
  };
  return (
    <div className="ei">
      <div className="ei-head">
        <span className="badge">{GRAPHIC_LABELS[g.type]}</span>
        <span className="muted ei-sub">su: {item.label}</span>
      </div>
      {g.type === "text" && (
        <label className="field">
          <span>Testo</span>
          <textarea id="eg-text" className="input ei-text" rows={2} value={g.text ?? ""} onChange={(e) => onGraphic({ text: e.target.value })} autoFocus />
        </label>
      )}
      <div className="field">
        <span>Colore</span>
        <div className="ei-swatches">
          {PALETTE.map((c) => (
            <button key={c} className={`ei-swatch${g.color === c ? " on" : ""}`} style={{ background: c }} onClick={() => onGraphic({ color: c })} aria-label={c} />
          ))}
          <input id="eg-color" type="color" className="color-input sm" value={g.color} onChange={(e) => onGraphic({ color: e.target.value })} aria-label="Altro colore" />
        </div>
      </div>
      {textual ? (
        <label className="field">
          <span>Dimensione</span>
          <input id="eg-size" type="range" min={24} max={110} value={g.size ?? 44} onChange={(e) => onGraphic({ size: Number(e.target.value) })} />
        </label>
      ) : (
        <label className="field">
          <span>Spessore</span>
          <input id="eg-width" type="range" min={2} max={18} value={g.width} onChange={(e) => onGraphic({ width: Number(e.target.value) })} />
        </label>
      )}
      {fillable && (
        <label className="field">
          <span>{g.type === "spotlight" ? "Oscuramento" : "Riempimento"}</span>
          <input id="eg-fill" type="range" min={0} max={0.85} step={0.05} value={g.fill ?? 0} onChange={(e) => onGraphic({ fill: Number(e.target.value) })} />
        </label>
      )}
      {dashable && (
        <label className="ei-check">
          <input id="eg-dash" type="checkbox" checked={!!g.dashed} onChange={(e) => onGraphic({ dashed: e.target.checked })} />
          Tratteggiata
        </label>
      )}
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
        <button className="btn sm" onClick={() => onGraphic({ start: 0, duration: max })}>Tutta la clip</button>
      </div>
      <div className="ei-row">
        <label className="field">
          <span>Dissolvenza in (s)</span>
          <input id="eg-fin" className="input" type="number" min={0} max={2} step={0.1} value={g.fadeIn} onChange={(e) => onGraphic({ fadeIn: Math.max(0, Number(e.target.value) || 0) })} />
        </label>
        <label className="field">
          <span>Dissolvenza out (s)</span>
          <input id="eg-fout" className="input" type="number" min={0} max={2} step={0.1} value={g.fadeOut} onChange={(e) => onGraphic({ fadeOut: Math.max(0, Number(e.target.value) || 0) })} />
        </label>
      </div>
      <div className="ei-actions">
        <button className="btn sm" onClick={onDuplicateGraphic}>Duplica</button>
        <button className="btn sm danger" onClick={onDeleteGraphic}>Elimina grafica</button>
      </div>
    </div>
  );
}
