import { ArrowRight, Play, X } from "lucide-react";
import { Icon } from "../components/Icon";
import { useEffect, useRef, useState } from "react";
import type { Player, TagEvent, Video } from "../api/types";
import { formatTime } from "../lib/format";
import { isEssentialGroup, usePadLevel } from "./padLevel";
import { FLAGS, MOMENTO_INFO, siglaTitle, SUB_PHASES, type Codebook, type LabelGroup, type MomentCode, type Team } from "./codebook";
import { autoOutcome, matchMinute, numbersState, outcomeGroup, scoreState, type Situation } from "./derive";
import { cellToZone, groupName, LANES, THIRDS, valueName, zoneName, zoneToCell, type Reading } from "./perspective";
import { hasLabel } from "./tagging";
import type { ModelPrinciple } from "./clipPrinciples";
import { ClipPrinciplesBox } from "./ClipPrinciplesBox";
import "./Inspector.css";

interface Props {
  ev: TagEvent;
  reading: Reading;
  book: Codebook;
  team: Team;
  video: Video;
  events: TagEvent[];
  players: Player[];
  possession: number | undefined;
  situation: Situation;
  activeGroup: number;
  onActiveGroup: (index: number) => void;
  onLabel: (groupId: string, valueId: string, exclusive: boolean) => void;
  onZone: (zone: string | null) => void;
  onPickPlayers: () => void;
  onRemovePlayer: (id: string) => void;
  /** The note of the tag `id`: the tag it was typed in, even if the selection has moved on since. */
  onNote: (id: string, note: string) => void;
  onPlay: () => void;
  onDelete: () => void;
  onClose: () => void;
  /** Game model of the Trama suite (null when Match is not linked or the model was never downloaded). */
  model?: ModelPrinciple[] | null;
  onClipChange?: (fn: (ev: TagEvent) => TagEvent) => void;
  /** «Apri in Trama Board»: only when Match is linked and the pre-analysis sees this clip. */
  onBoard?: (() => void) | null;
}

/**
 * The note being typed, bound to the tag it was typed in. Selecting another tag (the timeline changes the selection
 * before the textarea loses focus) or closing the inspector commits it to that tag, never to the new one.
 */
export class NoteDraft {
  private id: string;
  private text: string;
  private dirty = false;

  constructor(id: string, note: string, private commitTo: (id: string, note: string) => void) {
    this.id = id;
    this.text = note;
  }

  get value(): string {
    return this.text;
  }

  type(text: string): void {
    this.text = text;
    this.dirty = true;
  }

  /** Saves what was typed (blur, other tag, closing). */
  commit(): void {
    if (!this.dirty) return;
    this.dirty = false;
    this.commitTo(this.id, this.text);
  }

  /** The tag shown now, with its stored note: a different tag commits the draft first, then starts from its note. */
  show(id: string, note: string): string {
    if (id !== this.id) {
      this.commit();
      this.id = id;
      this.text = note;
    } else if (!this.dirty) this.text = note; // e.g. undo: follow the stored note unless typing
    return this.text;
  }
}

/** Descriptor groups shown for an item, outcome first (its ⌥ numbers stay fixed). */
export function groupsFor(ev: TagEvent, reading: Reading, book: Codebook): LabelGroup[] {
  const ids = [...(reading.code?.groups ?? [])];
  // A sub-phase keeps the descriptors of its moment too (e.g. the zone of the ball of «Fase di non possesso»).
  const parent = reading.code?.kind === "moment" && reading.code.parent ? book.byId.get(reading.code.parent) : null;
  for (const id of parent?.groups ?? []) if (!ids.includes(id)) ids.push(id);
  const outcome = outcomeGroup(ev);
  if (outcome && !ids.includes(outcome)) ids.unshift(outcome);
  return ids.map((id) => book.groups.get(id)).filter((g): g is LabelGroup => !!g);
}

/**
 * The sub-phase of a moment, chosen by hand (the AI proposes only the four moments): the moment's family, the phase
 * field the clip is read from and the sub-phase chosen, or null when the clip is not one of the four moments.
 */
export function subPhaseOf(ev: TagEvent, reading: Reading, team: Team): { family: string; field: "attack_phase" | "defense_phase"; chosen: string | null } | null {
  const code = reading.code;
  if (ev.kind !== "moment" || code?.kind !== "moment") return null;
  const family = code.parent ?? (SUB_PHASES[code.id] ? code.id : null);
  if (!family) return null;
  const field = (ev.owner === team) === reading.own ? "attack_phase" : "defense_phase";
  return { family, field, chosen: code.parent ? code.id : null };
}

/**
 * The clip with sub-phase `id` chosen, or back to the moment when it was already chosen: the same change from the
 * clip panel and from «Ultimi tag» (A3).
 */
export function withSubPhase(ev: TagEvent, sub: NonNullable<ReturnType<typeof subPhaseOf>>, id: string): TagEvent {
  return { ...ev, [sub.field]: sub.chosen === id ? sub.family : id };
}

export function Inspector(props: Props) {
  const { ev, reading, book, team, video, events, players, possession, situation, activeGroup } = props;
  const groups = groupsFor(ev, reading, book);
  const auto = autoOutcome(events, ev);
  const minute = matchMinute(video, ev.at ?? ev.start);
  const zone = typeof ev.labels.zona === "string" ? ev.labels.zona : "";
  const canZone = ev.kind !== "marker" && ev.moment !== "gioco_fermo";
  const byId = new Map(players.map((p) => [p.id, p]));
  const onNote = useRef(props.onNote);
  onNote.current = props.onNote;
  const [draft] = useState(() => new NoteDraft(ev.id, ev.note, (id, text) => onNote.current(id, text)));
  const [note, setNote] = useState(ev.note);
  useEffect(() => setNote(draft.show(ev.id, ev.note)), [draft, ev.id, ev.note]);
  // Closing the inspector keeps what was typed.
  useEffect(() => () => draft.commit(), [draft]);

  const info = reading.momento ? MOMENTO_INFO[reading.momento] : null;
  const subPhase = props.onClipChange ? subPhaseOf(ev, reading, team) : null;
  // The sub-phase the AI proposed (A3): marked even when the analyst chose another one.
  const aiSub = subPhase ? ev.ai_original?.[subPhase.field] ?? null : null;
  // «Essenziale» (A3): only the outcome stays open, the other descriptors under «Altri descrittori»; ⌥ and Tab
  // reach them as before, and Tab on a closed group opens them.
  const level = usePadLevel();
  const [more, setMore] = useState(false);
  const hidden = level === "essenziale" ? groups.filter((gr) => !isEssentialGroup(gr.id)).length : 0;
  const showAll = !hidden || more || !isEssentialGroup(groups[activeGroup]?.id ?? "esito");
  const facts = [
    minute,
    ev.kind === "moment" ? `${formatTime(ev.start, video.fps)} – ${ev.end > ev.start ? formatTime(ev.end, video.fps) : "in corso"}` : formatTime(ev.at ?? ev.start, video.fps),
    possession ? `Possesso n. ${possession}` : null,
    `${scoreState(situation, team)} (${situation.home}-${situation.away})`,
    numbersState(situation, team) !== "Parità numerica" ? numbersState(situation, team) : null,
  ].filter(Boolean);

  return (
    <div className="insp">
      <div className="insp-head">
        {info ? (
          <span className="insp-chip" style={{ background: info.color }} title={siglaTitle(info.label)}>{info.label}</span>
        ) : (
          <span className="insp-chip" style={{ background: reading.color }}>EV</span>
        )}
        <h3 className="insp-title">{reading.name}</h3>
        <button className="btn ghost sm icon" onClick={props.onClose} aria-label="Chiudi"><Icon icon={X} /></button>
      </div>
      <div className="insp-facts muted tabular">{facts.join(" · ")}</div>

      {subPhase && (
        <div className="insp-group">
          <div className="insp-group-name">Sottofase <span className="muted">· facoltativa</span></div>
          <div className="insp-values">
            {SUB_PHASES[subPhase.family].map((id) => {
              const c = book.byId.get(id) as MomentCode | undefined;
              if (!c || c.disabled) return null;
              const on = subPhase.chosen === id;
              return (
                <button
                  key={id}
                  className={`insp-value${on ? " on" : ""}`}
                  onClick={() => props.onClipChange!((e) => withSubPhase(e, subPhase, id))}
                >
                  {reading.own ? c.name : c.nameOpp}
                  {aiSub === id && <span className="insp-ai" title="Sottofase proposta dall'AI">AI</span>}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {groups.map((group, gi) => {
        if (!showAll && !isEssentialGroup(group.id)) return null;
        const isOutcome = group.id === outcomeGroup(ev);
        const tagged = ev.labels[group.id];
        return (
          <div key={group.id} className={`insp-group${gi === activeGroup ? " active" : ""}`} onClick={() => props.onActiveGroup(gi)}>
            <div className="insp-group-name">
              {groupName(group, ev, team)}
              {isOutcome && !tagged && auto && <span className="badge">auto: {valueName(group, auto, ev, team)}</span>}
            </div>
            <div className="insp-values">
              {group.values.map((value, vi) => (
                <button
                  key={value.id}
                  className={`insp-value${hasLabel(ev, group.id, value.id) ? " on" : ""}${isOutcome && !tagged && auto === value.id ? " auto" : ""}`}
                  onClick={() => props.onLabel(group.id, value.id, group.exclusive)}
                >
                  {gi === activeGroup && vi < 8 && <kbd>⌥{vi + 1}</kbd>}
                  {valueName(group, value.id, ev, team)}
                </button>
              ))}
            </div>
          </div>
        );
      })}

      {hidden > 0 && (
        <button className="btn ghost sm insp-more" onClick={() => setMore(!showAll)} aria-expanded={showAll}>
          {showAll ? "Meno descrittori" : `Altri descrittori (${hidden})`}
        </button>
      )}

      {/* The zone grid is small and sits beside players and flags: note and «Elimina» stay in view. */}
      <div className={`insp-side${canZone ? " with-zone" : ""}`}>
        {canZone && (
          <div className="insp-group insp-zone">
            <div className="insp-group-name">
              Zona {zone && <span className="muted">· {zoneName(zone, ev.owner, team)}</span>}
            </div>
            <ZonePicker
              value={zone ? zoneToCell(zone, ev.owner, team) : null}
              onPick={(cell) => props.onZone(cell ? cellToZone(cell, ev.owner, team) : null)}
            />
          </div>
        )}
        <div className="insp-side-rest">
          <div className="insp-group">
            <div className="insp-group-name">Giocatori</div>
            <div className="insp-values">
              {ev.players.map((id) => {
                const p = byId.get(id);
                return (
                  <button key={id} className="insp-value on" onClick={() => props.onRemovePlayer(id)} title="Togli">
                    {p ? `${p.number ?? ""} ${p.name}`.trim() : "Giocatore rimosso"} <Icon icon={X} size={12} />
                  </button>
                );
              })}
              <button className="insp-value" onClick={props.onPickPlayers}>
                <kbd>/</kbd> Aggiungi
              </button>
            </div>
          </div>

          <div className="insp-group">
            <div className="insp-group-name">Segnala</div>
            <div className="insp-values">
              {FLAGS.map((f, i) => (
                <button key={f.id} className={`insp-value${hasLabel(ev, "flag", f.id) ? " on" : ""}`} onClick={() => props.onLabel("flag", f.id, false)}>
                  <kbd>⌥{i === 0 ? 9 : 0}</kbd>
                  {f.name}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {props.model && props.model.length > 0 && props.onClipChange && (
        <ClipPrinciplesBox ev={ev} model={props.model} onChange={props.onClipChange} />
      )}

      <textarea
        id="insp-note"
        className="input insp-note"
        placeholder="Nota (es. errore di posizionamento del terzino)"
        value={note}
        onChange={(e) => {
          draft.type(e.target.value);
          setNote(e.target.value);
        }}
        onBlur={() => draft.commit()}
        rows={2}
      />

      <div className="insp-actions">
        <button className="btn sm" onClick={props.onPlay} title="Riproduci (Invio)"><Icon icon={Play} /> Riproduci</button>
        <span className="muted insp-hint">[ ] inizio/fine qui</span>
        {props.onBoard && (
          <button className="btn sm" onClick={props.onBoard} title="Crea una lavagna di Trama Board con le posizioni di questa azione">
            Apri in Trama Board
          </button>
        )}
        <button className="btn sm danger" onClick={props.onDelete} title="Elimina (Canc)">Elimina</button>
      </div>
    </div>
  );
}

function ZonePicker({ value, onPick }: { value: { col: number; row: number } | null; onPick: (cell: { col: number; row: number } | null) => void }) {
  return (
    <div className="zone" role="grid" aria-label="Zona del campo: la squadra analizzata attacca verso destra">
      {[1, 2, 3, 4, 5].map((row) =>
        [1, 2, 3].map((col) => {
          const on = value?.row === row && value?.col === col;
          return (
            <button
              key={`${row}-${col}`}
              className={`zone-cell${on ? " on" : ""}`}
              onClick={() => onPick(on ? null : { col, row })}
              title={`${THIRDS[col - 1]} · ${LANES[row - 1]}`}
              aria-pressed={on}
            />
          );
        }),
      )}
      <span className="zone-arrow" aria-hidden><Icon icon={ArrowRight} size={14} /></span>
    </div>
  );
}
