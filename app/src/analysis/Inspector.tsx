import { useEffect, useState } from "react";
import type { Player, TagEvent, Video } from "../api/types";
import { formatTime } from "../lib/format";
import { FLAGS, MOMENTO_INFO, type Codebook, type LabelGroup, type Team } from "./codebook";
import { autoOutcome, matchMinute, numbersState, outcomeGroup, scoreState, type Situation } from "./derive";
import { cellToZone, groupName, LANES, THIRDS, valueName, zoneName, zoneToCell, type Reading } from "./perspective";
import { hasLabel } from "./tagging";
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
  onNote: (note: string) => void;
  onPlay: () => void;
  onDelete: () => void;
  onClose: () => void;
}

/** Descriptor groups shown for an item, outcome first (its ⌥ numbers stay fixed). */
export function groupsFor(ev: TagEvent, reading: Reading, book: Codebook): LabelGroup[] {
  const ids = [...(reading.code?.groups ?? [])];
  const outcome = outcomeGroup(ev);
  if (outcome && !ids.includes(outcome)) ids.unshift(outcome);
  return ids.map((id) => book.groups.get(id)).filter((g): g is LabelGroup => !!g);
}

export function Inspector(props: Props) {
  const { ev, reading, book, team, video, events, players, possession, situation, activeGroup } = props;
  const groups = groupsFor(ev, reading, book);
  const auto = autoOutcome(events, ev);
  const minute = matchMinute(video, ev.at ?? ev.start);
  const zone = typeof ev.labels.zona === "string" ? ev.labels.zona : "";
  const canZone = ev.kind !== "marker" && ev.moment !== "gioco_fermo";
  const byId = new Map(players.map((p) => [p.id, p]));
  const [note, setNote] = useState(ev.note);
  useEffect(() => setNote(ev.note), [ev.id, ev.note]);

  const info = reading.momento ? MOMENTO_INFO[reading.momento] : null;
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
          <span className="insp-chip" style={{ background: info.color }}>{info.label}</span>
        ) : (
          <span className="insp-chip" style={{ background: reading.color }}>EV</span>
        )}
        <h3 className="insp-title">{reading.name}</h3>
        <button className="btn ghost sm icon" onClick={props.onClose} aria-label="Chiudi">✕</button>
      </div>
      <div className="insp-facts muted tabular">{facts.join(" · ")}</div>

      {groups.map((group, gi) => {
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

      {canZone && (
        <div className="insp-group">
          <div className="insp-group-name">
            Zona {zone && <span className="muted">· {zoneName(zone, ev.owner, team)}</span>}
          </div>
          <ZonePicker
            value={zone ? zoneToCell(zone, ev.owner, team) : null}
            onPick={(cell) => props.onZone(cell ? cellToZone(cell, ev.owner, team) : null)}
          />
        </div>
      )}

      <div className="insp-group">
        <div className="insp-group-name">Giocatori</div>
        <div className="insp-values">
          {ev.players.map((id) => {
            const p = byId.get(id);
            return (
              <button key={id} className="insp-value on" onClick={() => props.onRemovePlayer(id)} title="Togli">
                {p ? `${p.number ?? ""} ${p.name}`.trim() : "Giocatore rimosso"} ✕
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

      <textarea
        id="insp-note"
        className="input insp-note"
        placeholder="Nota (es. errore di posizionamento del terzino)"
        value={note}
        onChange={(e) => setNote(e.target.value)}
        onBlur={() => note !== ev.note && props.onNote(note)}
        rows={2}
      />

      <div className="insp-actions">
        <button className="btn sm" onClick={props.onPlay} title="Riproduci (Invio)">▶ Riproduci</button>
        <span className="muted insp-hint">[ ] inizio/fine qui</span>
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
      <span className="zone-arrow" aria-hidden>→</span>
    </div>
  );
}
