import type { CSSProperties } from "react";
import type { TagEvent } from "../api/types";
import { MOMENTO_INFO, type Codebook, type EventCode, type Momento, type MomentCode, type Team } from "./codebook";
import { PAD_LEVELS, padCodes, setPadLevel, usePadLevel } from "./padLevel";
import "./CodeWindow.css";

interface Props {
  book: Codebook;
  open: TagEvent | null;
  team: Team;
  teamName: string;
  opponentName: string;
  onMoment: (code: MomentCode, shift: boolean) => void;
  onEvent: (code: EventCode, shift: boolean) => void;
}

const SECTIONS: { momento: Momento; title: string; test: (c: MomentCode) => boolean }[] = [
  { momento: "FP", title: "Fase di possesso", test: (c) => c.moment === "possesso" && c.side === "attack" },
  { momento: "FNP", title: "Fase di non possesso", test: (c) => c.moment === "possesso" && c.side === "defense" },
  { momento: "TP", title: "Transizione positiva", test: (c) => c.moment === "transizione" && c.side === "attack" },
  { momento: "TN", title: "Transizione negativa", test: (c) => c.moment === "transizione" && c.side === "defense" },
];

/** True when the moment being recorded was started by this button. */
function isActive(open: TagEvent | null, code: MomentCode, shift: boolean, opponentOwns: boolean): boolean {
  if (!open) return false;
  if (code.moment === "gioco_fermo") return open.moment === "gioco_fermo";
  if (open.moment !== code.moment) return false;
  if (code.side === "defense") return open.defense_phase === code.id && opponentOwns;
  if (code.shiftOpp) return open.attack_phase === code.id && opponentOwns === shift;
  return open.attack_phase === code.id && !opponentOwns;
}

export function CodeWindow({ book, open, team, teamName, opponentName, onMoment, onEvent }: Props) {
  const opponentOwns = !!open && open.owner !== "" && open.owner !== team;
  // A3: the level only chooses the buttons in view; every key works at both levels (AnalisiPage → keyForCode).
  const level = usePadLevel();
  const { moments: visible, events, marker } = padCodes(book, level);
  const setPieces = visible.filter((c) => c.moment === "palla_inattiva");
  const stop = visible.find((c) => c.moment === "gioco_fermo");

  const momentButton = (c: MomentCode, shift = false, label?: string) => (
    <button
      key={`${c.id}${shift ? "-opp" : ""}`}
      className={`cw-btn${isActive(open, c, shift, opponentOwns) ? " active" : ""}`}
      onClick={() => onMoment(c, shift)}
      title={`${label ?? c.name} (${shift ? "⇧" : ""}${c.key})${c.oneTouch ? ` · un tocco: clip da ${c.lead ?? 0} s prima a ${c.lag ?? 0} s dopo` : " · continuo: dura fino al prossimo momento"}`}
    >
      <span className="cw-name">{label ?? c.name}</span>
      {c.oneTouch && <span className="cw-touch" title="Un tocco: clip fissa" aria-label="Un tocco: clip fissa">●</span>}
      <kbd>
        {shift ? "⇧" : ""}
        {c.key}
      </kbd>
    </button>
  );

  /** A code both teams can do: the key for the analysed team, ⇧ + key (the narrow button) for the opponent. */
  const pair = (key: string, main: JSX.Element, opp: JSX.Element) => (
    <div key={key} className="cw-pair">
      {main}
      {opp}
    </div>
  );
  const oppButton = (c: MomentCode) => (
    <button
      key={`${c.id}-opp`}
      className={`cw-btn opp${isActive(open, c, true, opponentOwns) ? " active" : ""}`}
      onClick={() => onMoment(c, true)}
      title={`${c.nameOpp} (⇧${c.key}) · ${opponentName}`}
      aria-label={c.nameOpp}
    >
      <span className="cw-name cw-opp-name">contro</span>
      <kbd>⇧{c.key}</kbd>
    </button>
  );
  const legend = (
    <div className="cw-legend muted">
      <span><kbd>tasto</kbd> {teamName}</span>
      <span><kbd>⇧ tasto</kbd> {opponentName}</span>
    </div>
  );

  return (
    <div className="cw">
      <div className="cw-level" role="radiogroup" aria-label="Pulsantiera">
        {PAD_LEVELS.map((l) => (
          <button key={l.id} role="radio" aria-checked={level === l.id} className={`cw-level-btn${level === l.id ? " on" : ""}`} onClick={() => setPadLevel(l.id)} title={l.title}>
            {l.label}
          </button>
        ))}
      </div>
      {SECTIONS.map((s) => {
        const codes = visible.filter(s.test);
        if (!codes.length) return null;
        return (
          <section key={s.momento} className="cw-section" style={{ "--c": MOMENTO_INFO[s.momento].color } as CSSProperties} aria-label={s.title}>
            <h3 className="cw-title" title={`${s.momento} = ${s.title}`}>
              <b>{s.momento}</b> <span className="cw-long">{s.title}</span>
            </h3>
            <div className="cw-grid">{codes.map((c) => momentButton(c))}</div>
          </section>
        );
      })}

      {setPieces.length > 0 && (
        <section className="cw-section" style={{ "--c": MOMENTO_INFO.PI.color } as CSSProperties} aria-label="Palle inattive">
          <h3 className="cw-title" title="PI = Palle inattive">
            <b>PI</b> <span className="cw-long">Palle inattive</span>
          </h3>
          <div className="cw-body">
            {legend}
            <div className="cw-pairs">
              {setPieces.map((c) => (c.shiftOpp ? pair(c.id, momentButton(c, false, shortSetPiece(c.name)), oppButton(c)) : momentButton(c)))}
            </div>
          </div>
        </section>
      )}

      <section className="cw-section events" aria-label="Eventi">
        <h3 className="cw-title" title="EV = Eventi">
          <b>EV</b> <span className="cw-long">Eventi</span>
        </h3>
        <div className="cw-body">
          {setPieces.length === 0 && legend}
          <div className="cw-pairs">
            {events.map((c) =>
              pair(
                c.id,
                <button className="cw-btn ev" style={{ "--c": c.color } as CSSProperties} onClick={() => onEvent(c, false)} title={`${c.name} (${c.key}) · ${teamName}`}>
                  <span className="cw-name">{c.name}</span>
                  <kbd>{c.key}</kbd>
                </button>,
                <button className="cw-btn ev opp" style={{ "--c": c.color } as CSSProperties} onClick={() => onEvent(c, true)} title={`${c.nameOpp} (⇧${c.key}) · ${opponentName}`} aria-label={c.nameOpp}>
                  <span className="cw-name cw-opp-name">contro</span>
                  <kbd>⇧{c.key}</kbd>
                </button>,
              ),
            )}
          </div>
        </div>
      </section>

      {(stop || marker) && (
        <section className="cw-section" style={{ "--c": MOMENTO_INFO.GF.color } as CSSProperties} aria-label="Gioco fermo e segnaposto">
          <h3 className="cw-title" title="GF = Gioco fermo">
            <b>GF</b> <span className="cw-long">Gioco fermo</span>
          </h3>
          <div className="cw-grid">
            {stop && momentButton(stop)}
            {marker && (
              <button className="cw-btn ev" style={{ "--c": marker.color } as CSSProperties} onClick={() => onEvent(marker, false)} title={`${marker.name} (${marker.key})`}>
                <span className="cw-name">{marker.name}</span>
                <kbd>{marker.key}</kbd>
              </button>
            )}
          </div>
        </section>
      )}
    </div>
  );
}

/** Beside its «contro» button a set piece does not need «a favore» (the full name stays in the tooltip). */
function shortSetPiece(name: string): string {
  return name.replace(/ a favore$/i, "");
}
