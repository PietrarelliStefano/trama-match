import { Check, Info, Layers } from "lucide-react";
import { Icon } from "../components/Icon";
import { canGoUnder, PALETTE } from "./graphics";
import { durationEdit, isAttached, thicknessStep } from "./inspectorModel";
import { keyframeCount, type Graphic, type Item } from "./model";

interface Props {
  graphic: Graphic;
  /** The item it is on, and where the playhead is in it (seconds; null when outside). */
  item: Item;
  length: number;
  localTime: () => number | null;
  /** The arrow keys move this graphic now (the last click was on the picture). */
  arrows: boolean;
  trackBusy: boolean;
  onGraphic: (patch: Partial<Graphic>) => void;
  onFollow: () => void;
  onDelete: () => void;
  /** In Disegna (A5): opens the full inspector over the video. */
  onDetails?: () => void;
}

/**
 * The few edits made right after drawing, beside the drawing itself: colour, thickness, follow the player,
 * how long it stays, under the players, delete. Everything else is in the inspector on the right (in Disegna: «Dettagli»). Preview only: nothing of it is exported.
 */
export function GraphicBar({ graphic: g, item, length, localTime, arrows, trackBusy, onGraphic, onFollow, onDelete, onDetails }: Props) {
  const thinner = thicknessStep(g, -1);
  const thicker = thicknessStep(g, 1);
  const can = (patch: Partial<Graphic> | null) => !!patch && Object.entries(patch).some(([k, v]) => g[k as keyof Graphic] !== v);
  const whole = durationEdit(g, "whole", length, null);
  const follows = keyframeCount(g) > 0;
  const untilHere = () => {
    const patch = durationEdit(g, "untilHere", length, localTime());
    if (patch) onGraphic(patch);
  };
  const wholeLabel = item.kind === "clip" ? "Tutta la clip" : item.kind === "freeze" ? "Tutto il fermo" : "Tutto il cartello";
  return (
    <div className="gbar" role="toolbar" aria-label="Modifiche rapide della grafica" onPointerDown={(e) => e.stopPropagation()}>
      <div className="gbar-colors">
        {PALETTE.map((c) => (
          <button key={c} className={`gbar-swatch${g.color === c ? " on" : ""}`} style={{ background: c }} onClick={() => onGraphic({ color: c })} aria-label={`Colore ${c}`} aria-pressed={g.color === c} />
        ))}
      </div>
      {(thinner || thicker) && (
        <div className="gbar-group" title={g.type === "text" || g.type === "timer" ? "Dimensione" : "Spessore"}>
          <button id="gbar-thin" className="gbar-btn" disabled={!can(thinner)} onClick={() => thinner && onGraphic(thinner)} aria-label="Più sottile">−</button>
          <span className="gbar-line" aria-hidden />
          <button id="gbar-thick" className="gbar-btn" disabled={!can(thicker)} onClick={() => thicker && onGraphic(thicker)} aria-label="Più spesso">+</button>
        </div>
      )}
      {item.kind === "clip" && !isAttached(g) && (
        <button id="gbar-follow" className={`gbar-btn text${follows ? " on" : ""}`} disabled={trackBusy} onClick={onFollow}
          title={follows ? "Segue già un giocatore: clic per rifare il tracciamento da dove è stata disegnata" : "Segue il giocatore da dove è stata disegnata fino a quando sparisce"}>
          {trackBusy ? "Traccio…" : follows ? <>Segue <Icon icon={Check} size={14} /></> : "Segui"}
        </button>
      )}
      <div className="gbar-group">
        <button id="gbar-whole" className={`gbar-btn text${whole ? "" : " on"}`} aria-pressed={!whole} onClick={() => whole && onGraphic(whole)} title="Resta dall'inizio alla fine">{wholeLabel}</button>
        <button id="gbar-until" className="gbar-btn text" onClick={untilHere} title="Sparisce alla testina">Fino a qui</button>
      </div>
      {canGoUnder(g.type) && item.kind !== "card" && (
        <button id="gbar-under" className={`gbar-btn text${g.under ? " on" : ""}`} aria-pressed={!!g.under} onClick={() => onGraphic({ under: !g.under })}
          title={g.under ? "Disegnata sotto ai giocatori: clic per metterla sopra" : "Sopra ai giocatori: clic per disegnarla sotto"}>
          <Icon icon={Layers} size={14} /> Sotto ai giocatori
        </button>
      )}
      {onDetails && (
        <button id="gbar-details" className="gbar-btn text" onClick={onDetails} title="Tutte le impostazioni della grafica (⌘I)">
          <Icon icon={Info} size={14} /> Dettagli
        </button>
      )}
      <button id="gbar-delete" className="gbar-btn danger" onClick={onDelete} title="Elimina (Canc)" aria-label="Elimina la grafica">
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5M6.8 7v4M9.2 7v4" /></svg>
      </button>
      {arrows && <span className="gbar-keys" title="Le frecce spostano il disegno (⇧ = passo grande). Un clic sulla timeline, o Esc, e tornano a muovere la testina.">←↑↓→</span>}
    </div>
  );
}
