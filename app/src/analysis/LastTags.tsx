import { Play, X } from "lucide-react";
import { useState } from "react";
import { Icon } from "../components/Icon";
import type { TagEvent, Video } from "../api/types";
import { formatTime } from "../lib/format";
import { MOMENTO_INFO, siglaTitle, SUB_PHASES, type Codebook, type MomentCode, type Team } from "./codebook";
import { subPhaseOf, withSubPhase } from "./Inspector";
import { matchMinute } from "./derive";
import { readEvent } from "./perspective";

interface Props {
  /** The last tags, newest first (reviewList.lastTags). */
  tags: TagEvent[];
  /** The moment being recorded, if any: shown as such. */
  openId: string | null;
  video: Pick<Video, "part" | "kickoff_offset" | "second_half">;
  team: Team;
  book: Codebook;
  selectedId: string | null;
  /** Opens the tag in the inspector (and the video goes there). */
  onSelect: (ev: TagEvent) => void;
  onPlay: (ev: TagEvent) => void;
  onDelete: (ev: TagEvent) => void;
  /** A3: the tag with its sub-phase chosen here (one undo step, as from the clip). */
  onChange: (ev: TagEvent) => void;
  /** All the tags of the video: «Rivedere». */
  onAll: () => void;
  total: number;
}

/** «Taggare»: the last five tags under the pulsantiera, to check a key was taken and fix it at once. */
export function LastTags({ tags, openId, video, team, book, selectedId, onSelect, onPlay, onDelete, onChange, onAll, total }: Props) {
  // A3: the sub-phases are in view on the newest tag that lacks one; on the others behind «sottofase da scegliere».
  const [opened, setOpened] = useState<string | null>(null);
  return (
    <section className="lt" aria-label="Ultimi tag">
      <div className="lt-head">
        <span className="lt-title">Ultimi tag</span>
        {total > 0 && (
          <button className="btn ghost sm lt-all" onClick={onAll} title="Tutti i tag e le proposte del video, con filtri e ordine">
            Tutti ({total}) →
          </button>
        )}
      </div>
      {tags.length === 0 ? (
        <p className="muted lt-empty">Ancora nessun tag in questo video: premi un tasto della pulsantiera mentre guardi.</p>
      ) : (
        <ul className="lt-list">
          {tags.map((ev, i) => {
            const r = readEvent(ev, team, book);
            const sub = subPhaseOf(ev, r, team);
            const missing = !!sub && !sub.chosen;
            const choosing = missing && (i === 0 || opened === ev.id);
            const color = r.momento ? MOMENTO_INFO[r.momento].color : r.color;
            const recording = ev.id === openId;
            const t = ev.at ?? ev.start;
            return (
              <li key={ev.id} className={`lt-row${ev.id === selectedId ? " selected" : ""}`}>
                <button className="lt-main" onClick={() => onSelect(ev)} onDoubleClick={() => onPlay(ev)} title="Apri il tag per modificarlo (doppio clic: riproduci)">
                  <span className="lt-time mono">{matchMinute(video, t) ?? formatTime(t)}</span>
                  <span className="lt-chip" style={{ background: color }} title={siglaTitle(r.momento ?? "EV")}>{r.momento ?? "EV"}</span>
                  <span className="lt-name">{r.name}</span>
                  {recording && <span className="lt-rec" title="In registrazione: dura fino al prossimo momento">● in corso</span>}
                </button>
                <button className="btn ghost sm icon lt-act" onClick={() => onPlay(ev)} disabled={ev.end <= ev.start} title="Riproduci il tag" aria-label={`Riproduci ${r.name}`}><Icon icon={Play} /></button>
                <button className="btn ghost sm icon lt-act" onClick={() => onDelete(ev)} title="Elimina il tag (poi «Annulla» o ⌘Z)" aria-label={`Elimina ${r.name}`}><Icon icon={X} /></button>
                {missing && !choosing && (
                  <button className="btn ghost sm lt-pick" onClick={() => setOpened(ev.id)} title="Scegli la sottofase di questo momento">
                    sottofase da scegliere
                  </button>
                )}
                {choosing && sub && (
                  <div className="lt-subs" role="group" aria-label={`Sottofase di ${r.name}`}>
                    <span className="lt-subs-label muted">Sottofase:</span>
                    {SUB_PHASES[sub.family].map((id) => {
                      const c = book.byId.get(id) as MomentCode | undefined;
                      if (!c || c.disabled) return null;
                      return (
                        <button key={id} className="lt-sub" onClick={() => { onChange(withSubPhase(ev, sub, id)); setOpened(null); }}>
                          {r.own ? c.name : c.nameOpp}
                        </button>
                      );
                    })}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
