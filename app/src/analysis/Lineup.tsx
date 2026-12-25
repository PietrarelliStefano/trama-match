import { ArrowLeft, ArrowRight, ChevronDown, ChevronRight, TriangleAlert } from "lucide-react";
import { Icon } from "../components/Icon";
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { MatchEvent, Player, Project, TeamSide, Video } from "../api/types";
import { applySubstitutions, drawnAttack, lineupsCollapsed, formationChoices, inkOn, layoutLineup, matchClock, placesFit, shortName, substitutionsDone, substitutionsOf, type Spot } from "./lineupLayout";
import "./Lineup.css";
import { Select } from "../components/Select";

interface Props {
  players: Player[];
  project: Project;
  /** The analysed team. */
  team: TeamSide;
  /** The video on screen: its clock decides who is on the pitch. */
  video: Pick<Video, "part" | "kickoff_offset" | "second_half">;
  /** Match events (only the substitutions are used here). */
  events: MatchEvent[];
  /** The analyst picks one of the formations when the sources disagree. */
  onFormation: (side: TeamSide, formation: string) => void;
  /** Where the analysed team attacks at the start of the video. */
  direction: "left" | "right";
  /** Second-half start of a whole-match video: the teams change ends then. Null = no change. */
  secondHalf: number | null;
  /** The analyst chose to keep the analysed team attacking to the right. */
  teamRight: boolean;
  getTime: () => number;
}

/** Both teams lined up on one pitch, each in the half it defends at this moment of the video. */
export function MatchLineups({ players, project, team, video, events, onFormation, direction, secondHalf, teamRight, getTime }: Props) {
  const subs = useMemo(() => substitutionsOf(events), [events]);
  // Poll the clock (cheap) and redraw only when the half or the players on the pitch change; going back in the video undoes them.
  const [flipped, setFlipped] = useState(() => secondHalf != null && getTime() >= secondHalf);
  const [done, setDone] = useState(0);
  useEffect(() => {
    const check = () => {
      const t = getTime();
      setFlipped(secondHalf != null && t >= secondHalf);
      setDone(substitutionsDone(subs, matchClock(video, t)));
    };
    check();
    const id = window.setInterval(check, 250);
    return () => window.clearInterval(id);
  }, [secondHalf, getTime, subs, video]);
  const [hover, setHover] = useState<{ id: string; rect: DOMRect } | null>(null);
  // Closed, the room goes to the buttons above: remembered, and closed by itself the first time in a short window.
  const [collapsed, setCollapsed] = useState(() => lineupsCollapsed(readStored(), window.innerHeight));
  const toggle = () => {
    setCollapsed((c) => {
      try {
        window.localStorage.setItem(COLLAPSED_KEY, c ? "0" : "1");
      } catch {
        // No storage (private window): the choice lasts until the page goes.
      }
      return !c;
    });
    setHover(null);
  };

  const analysedRight = drawnAttack(direction, flipped, teamRight);
  const homeRight = team === "home" ? analysedRight : !analysedRight;
  const lineupOf = (side: TeamSide, formation: string, attacksRight: boolean) => {
    const roster = players.filter((p) => p.team === side);
    const lineup = layoutLineup(roster, formation, attacksRight, placesFit(project.formation_sources, side, formation));
    return { ...lineup, spots: applySubstitutions(lineup.spots, roster, subs.slice(0, done).filter((s) => s.side === side)) };
  };
  const home = useMemo(() => lineupOf("home", project.home_formation ?? "", homeRight), [players, project.home_formation, project.formation_sources, homeRight, subs, done]); // eslint-disable-line react-hooks/exhaustive-deps
  const away = useMemo(() => lineupOf("away", project.away_formation ?? "", !homeRight), [players, project.away_formation, project.formation_sources, homeRight, subs, done]); // eslint-disable-line react-hooks/exhaustive-deps
  const sides = [
    { side: "home" as const, name: project.home_name, color: project.home_color, lineup: home },
    { side: "away" as const, name: project.away_name, color: project.away_color, lineup: away },
  ];
  const [left, right] = homeRight ? sides : [sides[1], sides[0]];
  const empty = !home.spots.length && !away.spots.length;

  // Without lineups a slim bar, not an empty pitch-sized box: the room goes to the buttons above.
  if (empty) {
    return (
      <section className="lineups empty" aria-label="Formazioni">
        <p className="lineups-empty"><b>Formazioni</b> <span className="muted">Nessuna formazione: importa le rose da ESPN in Prepara.</span></p>
      </section>
    );
  }

  const toggleButton = (
    <button className="btn ghost sm lineups-toggle" onClick={toggle} aria-expanded={!collapsed} title={collapsed ? "Mostra le formazioni" : "Nascondi le formazioni: più spazio alla pulsantiera"}>
      <span aria-hidden="true">{collapsed ? <Icon icon={ChevronRight} /> : <Icon icon={ChevronDown} />}</span> Formazioni
    </button>
  );
  if (collapsed) {
    return (
      <section className="lineups collapsed" aria-label="Formazioni">
        <header className="lineups-head">
          {toggleButton}
          <span className="lineups-summary muted">
            {[left, right].map((s) => `${s.name}${s.lineup.formation ? ` ${s.lineup.formation}` : ""}`).join(" · ")}
          </span>
        </header>
      </section>
    );
  }

  return (
    <section className="lineups" aria-label="Formazioni">
      <header className="lineups-head">
        {toggleButton}
        <div className="lineups-team">
          <i className="lineups-swatch" style={{ background: left.color }} />
          <b className={left.side === team ? "" : "lineups-other"}>{left.name}</b>
          <FormationChip side={left.side} formation={left.lineup.formation} sources={project.formation_sources} onFormation={onFormation} />
          <span className="muted" title="Verso dove attacca adesso"><Icon icon={ArrowRight} size={14} /></span>
        </div>
        {secondHalf != null && <span className="lineups-half muted">{flipped ? "2° tempo" : "1° tempo"}</span>}
        <div className="lineups-team end">
          <span className="muted" title="Verso dove attacca adesso"><Icon icon={ArrowLeft} size={14} /></span>
          <FormationChip side={right.side} formation={right.lineup.formation} sources={project.formation_sources} onFormation={onFormation} />
          <b className={right.side === team ? "" : "lineups-other"}>{right.name}</b>
          <i className="lineups-swatch" style={{ background: right.color }} />
        </div>
      </header>
      <div className="lineups-pitch">
          <svg className="lineups-marks" viewBox="0 0 105 68" preserveAspectRatio="none" aria-hidden="true">
            <rect x={0} y={0} width={105} height={68} />
            <line x1={52.5} y1={0} x2={52.5} y2={68} />
            <ellipse cx={52.5} cy={34} rx={9.15} ry={9.15} />
            <rect x={0} y={13.84} width={16.5} height={40.32} />
            <rect x={88.5} y={13.84} width={16.5} height={40.32} />
            <rect x={0} y={24.84} width={5.5} height={18.32} />
            <rect x={99.5} y={24.84} width={5.5} height={18.32} />
          </svg>
          {sides.map(({ side, color, lineup }) =>
            lineup.spots.map(({ player, x, y, front, sub }) => (
              <div
                key={player.id}
                // Facing strikers and neighbouring lines never have their names on the same side.
                className={`lineups-spot${(front % 2 === 0) === (side === "home") ? " above" : ""}`}
                style={{ left: `${x * 100}%`, top: `${y * 100}%` }}
                title={sub ? undefined : [player.number, player.name, player.pos].filter((v) => v != null && v !== "").join(" · ")}
                aria-label={sub ? `${player.name}, entrato al ${sub.minute} per ${sub.out.name}` : undefined}
                onMouseEnter={sub ? (e) => setHover({ id: player.id, rect: e.currentTarget.querySelector(".lineups-dot")!.getBoundingClientRect() }) : undefined}
                onMouseLeave={sub ? () => setHover(null) : undefined}
              >
                <span className="lineups-dot" style={{ background: color, color: inkOn(color) }}>
                  {player.number ?? ""}
                  {sub && <SubBadge />}
                </span>
                <span className="lineups-name">{shortName(player.name)}</span>
              </div>
            )),
          )}
      </div>
      {hover && <SubDetails spot={[...home.spots, ...away.spots].find((s) => s.player.id === hover.id)} rect={hover.rect} />}
    </section>
  );
}

const COLLAPSED_KEY = "trama-match.formazioni.chiuse";

function readStored(): string | null {
  try {
    return window.localStorage.getItem(COLLAPSED_KEY);
  } catch {
    return null;
  }
}

/** The starting formation; when the sources disagree, a warning and the choice between them. */
function FormationChip({ side, formation, sources, onFormation }: { side: TeamSide; formation: string; sources?: string; onFormation: Props["onFormation"] }) {
  const choices = formationChoices(sources, side);
  if (!choices.length) return formation ? <span className="lineups-formation" title="Modulo iniziale">{formation}</span> : null;
  const detail = choices.map((c) => `${c.sources.join(", ")}: ${c.formation}`).join(" · ");
  return (
    <span className="lineups-conflict" title={`Le fonti non concordano sul modulo iniziale (${detail}). Scegli quello giusto guardando il video.`}>
      <span className="lineups-warning" aria-hidden="true"><Icon icon={TriangleAlert} size={14} /></span>
      <Select
        className="lineups-formation"
        value={formation}
        aria-label="Modulo iniziale: le fonti non concordano"
        onChange={(value) => onFormation(side, value)}
      >
        {choices.map((c) => (
          <option key={c.formation} value={c.formation}>{c.formation} · {c.sources.join(", ")}</option>
        ))}
      </Select>
    </span>
  );
}

/** Two opposite arrows, the same sign as the substitutions on the timeline. */
function SubBadge() {
  return (
    <span className="lineups-sub-badge" aria-hidden="true">
      <svg viewBox="0 0 12 12" width="9" height="9" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M1.5 4h8M7 1.5 9.5 4 7 6.5M10.5 8h-8M5 5.5 2.5 8 5 10.5" />
      </svg>
    </span>
  );
}

const CARD_WIDTH = 190;

/** On the page body: the panel clips what leaves it, and a dot on the edge must still show its card. */
function SubDetails({ spot, rect }: { spot?: Spot; rect: DOMRect }) {
  if (!spot?.sub) return null;
  const { minute, out } = spot.sub;
  const left = Math.max(8, Math.min(rect.left + rect.width / 2 - CARD_WIDTH / 2, window.innerWidth - CARD_WIDTH - 8));
  return createPortal(
    <div className="lineups-card" role="tooltip" style={{ left, bottom: window.innerHeight - rect.top + 8, width: CARD_WIDTH }}>
      <div className="lineups-card-title"><span>Cambio</span><b className="tabular">{minute}</b></div>
      <div className="lineups-card-row">
        <span className="muted">Esce</span>
        <span>{out.number != null && <b className="tabular">{out.number} </b>}{out.name}</span>
      </div>
    </div>,
    document.body,
  );
}
