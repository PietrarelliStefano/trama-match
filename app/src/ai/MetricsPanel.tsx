/**
 * «Metriche di squadra»: the shape of both teams over the match (teamMetrics.ts, computed in the analysis worker),
 * a small line chart per measure, in or out of possession. The analysed team is the thick line, the opponent dashed.
 * Hover = minute and values, click = the video goes there; goals and substitutions of the match and half time are
 * marked, stretches with too few players seen are shaded («dati scarsi»).
 */
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Project, TeamSide } from "../api/types";
import { matchMinute, type PlacedMatchEvent } from "../analysis/derive";
import { formatTime } from "../lib/format";
import type { PhaseRules } from "./rules";
import type { MetricsReader } from "./useProposer";
import { METRIC_INFO, METRICS, PHASE_INFO, SCARCE_S, MIN_PLAYERS, WINDOW_S, type Metric, type Phase, type Point, type TeamMetrics } from "./teamMetrics";
import "./MetricsPanel.css";

type Video = Project["videos"][number];

const VIEW_KEY = "trama-match.aiView";
const PHASE_KEY = "trama-match.metricsPhase";

function stored<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
  } catch {
    return fallback;
  }
}
function store(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private window: not remembered */
  }
}

/** The AI tab: the pre-analysis panel, or the team metrics (when a pre-analysis exists). */
export function AiViews({ children, metrics }: { children: ReactNode; metrics: ReactNode | null }) {
  const [view, setView] = useState<"pre" | "metrics">(() => stored(VIEW_KEY, ["pre", "metrics"] as const, "pre"));
  const choose = (v: "pre" | "metrics") => {
    setView(v);
    store(VIEW_KEY, v);
  };
  if (!metrics) return <>{children}</>;
  return (
    <div className="ai-views">
      <div className="view-mode ai-views-switch" role="tablist" aria-label="Vista AI">
        {([["pre", "Pre-analisi"], ["metrics", "Metriche di squadra"]] as const).map(([v, label]) => (
          <button key={v} role="tab" aria-selected={view === v} className={view === v ? "active" : ""} onClick={() => choose(v)}>
            {label}
          </button>
        ))}
      </div>
      {view === "pre" ? children : metrics}
    </div>
  );
}

interface Props {
  /** The analysis held by the worker (a new one = compute again). */
  source: unknown;
  load: MetricsReader;
  rules: PhaseRules;
  video: Video;
  team: TeamSide;
  names: Record<TeamSide, string>;
  colors: Record<TeamSide, string>;
  /** Match events placed on the videos (ESPN / FotMob): goals and substitutions of this video are marked. */
  events: PlacedMatchEvent[];
  getTime: () => number;
  onSeek: (t: number) => void;
}

const SHOWN: Phase[] = ["in", "out", "all"];
/** The minute under the pointer, and the chart it is on (the only one with the tooltip). */
interface Hover {
  t: number;
  metric: Metric;
}
const num = (v: number | null | undefined) => (v == null ? "–" : v.toFixed(1).replace(".", ","));

export function MetricsPanel({ source, load, rules, video, team, names, colors, events, getTime, onSeek }: Props) {
  const [metrics, setMetrics] = useState<TeamMetrics | null>(null);
  const [error, setError] = useState("");
  const [phase, setPhase] = useState<Phase>(() => stored(PHASE_KEY, SHOWN, "in"));
  const [hover, setHover] = useState<Hover | null>(null);
  const secondHalf = video.second_half ?? null;

  useEffect(() => {
    let live = true;
    setError("");
    load(secondHalf, rules)
      .then((m) => live && setMetrics(m))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [source, load, rules, secondHalf]);

  const marks = useMemo(
    () => events.filter((e) => e.videoId === video.id && (e.kind === "gol" || e.kind === "cambio" || e.kind === "rosso")),
    [events, video.id],
  );
  const opponent: TeamSide = team === "home" ? "away" : "home";
  const minute = (t: number) => matchMinute(video, t) ?? formatTime(t);

  if (error) return <p className="ai-error">Metriche non disponibili: {error}</p>;
  if (!metrics) return <div className="mx-wait muted"><div className="spinner" /> Calcolo delle metriche…</div>;
  if (!metrics.times.length) return <p className="muted">Nessun campione di gioco nella pre-analisi.</p>;

  const step = metrics.times.length > 1 ? metrics.times[1] - metrics.times[0] : 60;
  const domain: [number, number] = [metrics.times[0] - step / 2, metrics.times[metrics.times.length - 1] + step / 2];
  const coverage = metrics.coverage[team];
  const pickPhase = (p: Phase) => {
    setPhase(p);
    store(PHASE_KEY, p);
  };

  return (
    <div className="mx">
      <div className="mx-head">
        <div className="view-mode" role="tablist" aria-label="Fase">
          {SHOWN.map((p) => (
            <button key={p} role="tab" aria-selected={phase === p} className={phase === p ? "active" : ""} onClick={() => pickPhase(p)} title={PHASE_INFO[p].label}>
              {p === "in" ? "In possesso" : p === "out" ? "Non possesso" : "Tutto"}
            </button>
          ))}
        </div>
        <div className="mx-legend">
          <span><i className="mx-key" style={{ borderColor: colors[team] }} />{names[team]}</span>
          <span><i className="mx-key dashed" style={{ borderColor: colors[opponent] }} />{names[opponent]}</span>
          <span><i className="mx-key scarce" />dati scarsi</span>
        </div>
      </div>
      {coverage < 0.5 && (
        <p className="mx-warn warn-icon">
          Solo nel {Math.round(coverage * 100)}% del gioco si vedono almeno {MIN_PLAYERS} giocatori di movimento di {names[team]} sul campo: valori indicativi.
        </p>
      )}
      <Charts
        metrics={metrics}
        phase={phase}
        team={team}
        opponent={opponent}
        names={names}
        colors={colors}
        domain={domain}
        secondHalf={secondHalf}
        marks={marks}
        hover={hover}
        onHover={setHover}
        onSeek={onSeek}
        minute={minute}
        getTime={getTime}
      />
      <HalfTable metrics={metrics} phase={phase} team={team} opponent={opponent} names={names} />
      <p className="mx-note muted">
        Metri dalla pre-analisi, media mobile su {Math.round(WINDOW_S / 60)} minuti (mai a cavallo dell'intervallo); contano solo i momenti con almeno {MIN_PLAYERS} giocatori di movimento della
        squadra sul campo. «Dati scarsi»: meno di {SCARCE_S} s misurati. Una calibrazione sbagliata sposta soprattutto l'altezza della linea.
      </p>
    </div>
  );
}

interface ChartsProps {
  metrics: TeamMetrics;
  phase: Phase;
  team: TeamSide;
  opponent: TeamSide;
  names: Record<TeamSide, string>;
  colors: Record<TeamSide, string>;
  domain: [number, number];
  secondHalf: number | null;
  marks: PlacedMatchEvent[];
  hover: Hover | null;
  onHover: (h: Hover | null) => void;
  onSeek: (t: number) => void;
  minute: (t: number) => string;
  getTime: () => number;
}

const PAD_L = 30;
const PAD_R = 8;
const CHART_H = 50;
const STRIP_H = 16;

function Charts(p: ChartsProps) {
  const box = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(360);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(Math.max(200, el.clientWidth)));
    ro.observe(el);
    setWidth(Math.max(200, el.clientWidth));
    return () => ro.disconnect();
  }, []);
  const plotW = width - PAD_L - PAD_R;
  const x = (t: number) => PAD_L + ((t - p.domain[0]) / (p.domain[1] - p.domain[0])) * plotW;
  const tAt = (px: number) => p.domain[0] + ((px - PAD_L) / plotW) * (p.domain[1] - p.domain[0]);

  // Playhead: follows the video without re-rendering the charts.
  useEffect(() => {
    let raf = 0;
    let last = NaN;
    const tick = () => {
      const t = p.getTime();
      if (t !== last && head.current) {
        last = t;
        const inside = t >= p.domain[0] && t <= p.domain[1];
        head.current.style.display = inside ? "block" : "none";
        head.current.style.transform = `translateX(${x(t)}px)`;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.getTime, p.domain[0], p.domain[1], width]);

  const pointer = (e: React.MouseEvent) => {
    const r = box.current!.getBoundingClientRect();
    const px = e.clientX - r.left;
    return px >= PAD_L && px <= width - PAD_R ? tAt(px) : null;
  };

  return (
    <div className="mx-charts" ref={box} onMouseLeave={() => p.onHover(null)}>
      <svg className="mx-strip" width={width} height={STRIP_H} aria-hidden>
        {p.secondHalf != null && p.secondHalf > p.domain[0] && p.secondHalf < p.domain[1] && (
          <text x={x(p.secondHalf) + 3} y={11} className="mx-strip-half">2° T</text>
        )}
      </svg>
      {p.marks.map((m) => (
        <button
          key={m.id}
          className="mx-mark"
          style={{ left: x(m.t), color: m.side ? p.colors[m.side] : undefined }}
          title={`${m.minute} ${m.kind === "gol" ? "Gol" : m.kind === "rosso" ? "Espulsione" : "Cambio"}${m.side ? ` · ${p.names[m.side]}` : ""}${m.players.length ? `: ${m.players.join(", ")}` : ""}`}
          onClick={() => p.onSeek(Math.max(0, m.t - 12))}
        >
          {m.kind === "gol" ? "⚽" : m.kind === "rosso" ? "▮" : "⇄"}
        </button>
      ))}
      {METRICS.map((metric, i) => (
        <Chart key={metric} metric={metric} {...p} width={width} x={x} pointer={pointer} axis={i === METRICS.length - 1} />
      ))}
      <div className="mx-playhead" ref={head} style={{ top: STRIP_H }} />
    </div>
  );
}

function niceRange(values: number[]): [number, number] {
  if (!values.length) return [0, 10];
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  const stepTo = hi - lo > 20 ? 10 : 5;
  lo = Math.floor((lo - 1) / stepTo) * stepTo;
  hi = Math.ceil((hi + 1) / stepTo) * stepTo;
  return [Math.max(0, lo), hi];
}

function pathOf(points: Point[], x: (t: number) => number, y: (v: number) => number): string {
  let d = "";
  let open = false;
  for (const pt of points) {
    if (pt.value == null) {
      open = false;
      continue;
    }
    d += `${open ? "L" : "M"}${x(pt.t).toFixed(1)},${y(pt.value).toFixed(1)}`;
    open = true;
  }
  return d;
}

function Chart(p: ChartsProps & { metric: Metric; width: number; x: (t: number) => number; pointer: (e: React.MouseEvent) => number | null; axis: boolean }) {
  const { metric, phase, team, opponent, x } = p;
  const mine = p.metrics.series[team][phase][metric];
  const theirs = p.metrics.series[opponent][phase][metric];
  const [lo, hi] = niceRange([...mine, ...theirs].map((pt) => pt.value).filter((v): v is number => v != null));
  const height = p.axis ? CHART_H + 10 : CHART_H;
  const top = 4;
  const bottom = CHART_H - 2;
  const y = (v: number) => bottom - ((v - lo) / (hi - lo || 1)) * (bottom - top);
  const step = p.metrics.times.length > 1 ? p.metrics.times[1] - p.metrics.times[0] : 60;
  const info = METRIC_INFO[metric];
  // Hovered point: the nearest minute.
  const at = p.hover == null ? -1 : nearest(p.metrics.times, p.hover.t);
  const tip = at >= 0 && p.hover?.metric === metric;
  const hx = at >= 0 ? x(p.metrics.times[at]) : 0;
  const ticks = p.axis ? minuteTicks(p.domain, p.secondHalf) : [];

  return (
    <div className="mx-chart">
      <div className="mx-title" title={info.hint}>
        <b>{info.label}</b> <span className="muted">m</span>
      </div>
      <svg
        width={p.width}
        height={height}
        className="mx-svg"
        onMouseMove={(e) => {
          const t = p.pointer(e);
          p.onHover(t == null ? null : { t, metric });
        }}
        onClick={(e) => {
          const t = p.pointer(e);
          if (t != null) p.onSeek(Math.max(0, t));
        }}
      >
        {/* Few seconds measured (analysed team): shaded. */}
        {mine.map((pt, i) =>
          pt.scarce ? <rect key={i} className="mx-scarce" x={x(pt.t - step / 2)} y={top} width={Math.max(1, x(pt.t + step / 2) - x(pt.t - step / 2))} height={bottom - top} /> : null,
        )}
        {[lo, hi].map((v) => (
          <g key={v}>
            <line className="mx-grid" x1={30} x2={p.width - 8} y1={y(v)} y2={y(v)} />
            <text className="mx-axis" x={26} y={y(v) + 3} textAnchor="end">{v}</text>
          </g>
        ))}
        {ticks.map(([t, label]) => (
          <text key={t} className="mx-axis" x={x(t)} y={height - 1} textAnchor="middle">{label}</text>
        ))}
        {p.secondHalf != null && p.secondHalf > p.domain[0] && p.secondHalf < p.domain[1] && (
          <line className="mx-half" x1={x(p.secondHalf)} x2={x(p.secondHalf)} y1={0} y2={bottom} />
        )}
        {p.marks.map((m) => (
          <line key={m.id} className="mx-event" x1={x(m.t)} x2={x(m.t)} y1={top} y2={bottom} style={{ stroke: m.side ? p.colors[m.side] : undefined }} />
        ))}
        <path d={pathOf(theirs, x, y)} className="mx-line theirs" style={{ stroke: p.colors[opponent] }} />
        <path d={pathOf(mine, x, y)} className="mx-line mine" style={{ stroke: p.colors[team] }} />
        {at >= 0 && (
          <>
            <line className="mx-cross" x1={hx} x2={hx} y1={top} y2={bottom} />
            {mine[at].value != null && <circle cx={hx} cy={y(mine[at].value!)} r={3} style={{ fill: p.colors[team] }} className="mx-dot" />}
            {theirs[at].value != null && <circle cx={hx} cy={y(theirs[at].value!)} r={2.5} style={{ fill: p.colors[opponent] }} className="mx-dot" />}
          </>
        )}
      </svg>
      {tip && (
        <div className={`mx-tip${hx > p.width * 0.6 ? " left" : ""}`} style={{ left: hx }}>
          <b>{p.minute(p.metrics.times[at])}</b>
          <span>{p.names[team]} {num(mine[at].value)}</span>
          <span className="muted">{p.names[opponent]} {num(theirs[at].value)}</span>
          {mine[at].scarce && <span className="mx-tip-warn warn-icon">dati scarsi ({Math.round(mine[at].seconds)} s)</span>}
        </div>
      )}
    </div>
  );
}

function nearest(times: number[], t: number): number {
  let best = -1;
  let d = Infinity;
  for (let i = 0; i < times.length; i++) {
    const e = Math.abs(times[i] - t);
    if (e < d) {
      d = e;
      best = i;
    }
  }
  return best;
}

/** Axis labels every 15 minutes of video (the video's own clock: the match minute is in the tooltip). */
function minuteTicks(domain: [number, number], secondHalf: number | null): [number, string][] {
  const out: [number, string][] = [];
  const span = domain[1] - domain[0];
  const every = span > 3600 ? 900 : span > 1200 ? 600 : 300;
  for (let t = Math.ceil(domain[0] / every) * every; t <= domain[1]; t += every) {
    if (secondHalf != null && Math.abs(t - secondHalf) < every * 0.3) continue;
    out.push([t, formatTime(t).replace(/^00:/, "0:")]);
  }
  return out;
}

function HalfTable({ metrics, phase, team, opponent, names }: { metrics: TeamMetrics; phase: Phase; team: TeamSide; opponent: TeamSide; names: Record<TeamSide, string> }) {
  return (
    <table className="mx-table">
      <thead>
        <tr>
          <th>{PHASE_INFO[phase].short} · media</th>
          {metrics.halves.map((h) => (
            <th key={h.label} colSpan={2}>{h.label}</th>
          ))}
        </tr>
        <tr className="mx-sub">
          <th />
          {metrics.halves.map((h) => (
            <Fragment key={h.label}>
              <th title={names[team]}>{shortName(names[team])}</th>
              <th title={names[opponent]} className="muted">{shortName(names[opponent])}</th>
            </Fragment>
          ))}
        </tr>
      </thead>
      <tbody>
        {METRICS.map((metric) => (
          <tr key={metric}>
            <td title={METRIC_INFO[metric].hint}>{METRIC_INFO[metric].label}</td>
            {metrics.halves.map((h) => (
              <Fragment key={h.label}>
                <td className="tabular">{num(h.teams[team][phase].values[metric])}</td>
                <td className="tabular muted">{num(h.teams[opponent][phase].values[metric])}</td>
              </Fragment>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const shortName = (name: string) => (name.length > 10 ? `${name.slice(0, 9)}…` : name);
