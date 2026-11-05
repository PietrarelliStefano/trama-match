import type { CSSProperties } from "react";
import type { TagEvent } from "../api/types";
import { MOMENTO_INFO, type Codebook, type EventCode, type Momento, type MomentCode, type Team } from "./codebook";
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
  const visible = book.moments.filter((c) => !c.disabled);
  const setPieces = visible.filter((c) => c.moment === "palla_inattiva");
  const stop = visible.find((c) => c.moment === "gioco_fermo");
  const events = book.events.filter((c) => !c.disabled && c.kind === "event");
  const marker = book.events.find((c) => !c.disabled && c.kind === "marker");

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

  return (
    <div className="cw">
      {SECTIONS.map((s) => {
        const codes = visible.filter(s.test);
        if (!codes.length) return null;
        return (
          <section key={s.momento} className="cw-section" style={{ "--c": MOMENTO_INFO[s.momento].color } as CSSProperties}>
            <h3 className="cw-title">
              <b>{s.momento}</b> {s.title}
            </h3>
            <div className="cw-grid">{codes.map((c) => momentButton(c))}</div>
          </section>
        );
      })}

      {setPieces.length > 0 && (
        <section className="cw-section" style={{ "--c": MOMENTO_INFO.PI.color } as CSSProperties}>
          <h3 className="cw-title">
            <b>PI</b> Palle inattive
          </h3>
          <div className="cw-two">
            <div className="cw-col-head muted">A favore · {teamName}</div>
            <div className="cw-col-head muted">Contro · {opponentName}</div>
            {setPieces.map((c) => [momentButton(c, false, c.name), momentButton(c, true, c.nameOpp)])}
          </div>
        </section>
      )}

      {stop && (
        <section className="cw-section" style={{ "--c": MOMENTO_INFO.GF.color } as CSSProperties}>
          <div className="cw-grid">{momentButton(stop)}</div>
        </section>
      )}

      <section className="cw-section events">
        <h3 className="cw-title">
          <b>EV</b> Eventi
        </h3>
        <div className="cw-two">
          <div className="cw-col-head muted">{teamName}</div>
          <div className="cw-col-head muted">{opponentName} (⇧)</div>
          {events.map((c) => [
            <button key={c.id} className="cw-btn ev" style={{ "--c": c.color } as CSSProperties} onClick={() => onEvent(c, false)} title={`${c.name} (${c.key})`}>
              <span className="cw-name">{c.name}</span>
              <kbd>{c.key}</kbd>
            </button>,
            <button key={`${c.id}-opp`} className="cw-btn ev" style={{ "--c": c.color } as CSSProperties} onClick={() => onEvent(c, true)} title={`${c.nameOpp} (⇧${c.key})`}>
              <span className="cw-name">{c.nameOpp}</span>
              <kbd>⇧{c.key}</kbd>
            </button>,
          ])}
        </div>
        {marker && (
          <div className="cw-grid marker">
            <button className="cw-btn ev" style={{ "--c": marker.color } as CSSProperties} onClick={() => onEvent(marker, false)}>
              <span className="cw-name">{marker.name}</span>
              <kbd>{marker.key}</kbd>
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
