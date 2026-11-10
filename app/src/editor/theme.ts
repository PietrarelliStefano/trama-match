/**
 * The look of what the montage adds to the video (banner, title cards): crest and colours.
 * They come from the team by themselves, and each can be overridden for the sequence.
 */
import { api } from "../api/client";
import type { ProjectSummary } from "../api/types";

export type Side = "home" | "away";

/** What was chosen for a sequence; anything missing comes from the team. */
export interface StudioTheme {
  side?: Side;
  /** A crest of one's own, as a data URL: it travels inside the sequence. */
  logo?: string;
  /** Show the team's name instead of a crest. */
  noLogo?: boolean;
  /** The main colour of the crest of one's own. */
  logoAccent?: string;
  accent?: string;
  background?: string;
}

export interface StudioLook {
  side: Side;
  accent: string;
  background: string;
  /** Readable on the accent. */
  onAccent: string;
  logo: string | null;
}

const NEUTRAL_ACCENT = "#e6ad46";
const BASE_DARK = "#0b0f14";
const MIN_ACCENT_LUMINANCE = 0.1;

function rgb(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null;
}

const toHex = (c: number[]) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;

export const isHex = (value: string) => rgb(value) !== null && value.startsWith("#") && value.length === 7;

/** Perceived brightness, 0..1. */
export function luminance(hex: string): number {
  const c = rgb(hex);
  if (!c) return 0;
  const [r, g, b] = c.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Between two colours: 0 = the first, 1 = the second. */
export function mix(a: string, b: string, amount: number): string {
  const [ca, cb] = [rgb(a), rgb(b)];
  return ca && cb ? toHex(ca.map((v, i) => v + (cb[i] - v) * amount)) : a;
}

/** A team in black or navy would vanish on a dark band: brightened just enough to read, keeping its hue. */
export function visibleAccent(hex: string): string {
  if (!rgb(hex)) return NEUTRAL_ACCENT;
  let out = hex;
  for (let i = 0; i < 12 && luminance(out) < MIN_ACCENT_LUMINANCE; i++) out = mix(out, "#ffffff", 0.08);
  return out;
}

/** A near-black with a hint of the team. */
export const darkFrom = (accent: string) => mix(BASE_DARK, accent, 0.06);

/** `chosen`: the accent was picked by hand, so it stays exactly as it is. */
export function lookFrom(side: Side, accent: string, background: string | undefined, logo: string | null, chosen = false): StudioLook {
  const shown = chosen ? accent : visibleAccent(accent);
  const back = background && rgb(background) ? background : darkFrom(shown);
  return { side, accent: shown, background: back, onAccent: luminance(shown) > 0.3 ? back : "#ffffff", logo };
}

type TeamFields = Pick<ProjectSummary, "analysis_team" | "home_color" | "away_color"> & { home_logo?: string; away_logo?: string };

export function studioLook(theme: StudioTheme | undefined, project: TeamFields): StudioLook {
  const side: Side = theme?.side ?? (project.analysis_team === "away" ? "away" : "home");
  const teamColor = side === "home" ? project.home_color : project.away_color;
  const teamLogo = side === "home" ? project.home_logo : project.away_logo;
  const logo = theme?.noLogo ? null : (theme?.logo ?? (teamLogo ? api.logoUrl(teamLogo) : null));
  const accent = theme?.accent ?? (theme?.logo && theme.logoAccent ? theme.logoAccent : teamColor);
  return lookFrom(side, accent || NEUTRAL_ACCENT, theme?.background, logo, !!theme?.accent);
}

/** The strongest colour of a crest (RGBA pixels): the most common among those neither grey nor see-through. */
export function dominantColor(data: Uint8ClampedArray | number[]): string | null {
  const counts = new Map<number, { n: number; r: number; g: number; b: number }>();
  for (let i = 0; i + 3 < data.length; i += 4) {
    const [r, g, b, a] = [data[i], data[i + 1], data[i + 2], data[i + 3]];
    if (a < 200) continue;
    const [hi, lo] = [Math.max(r, g, b), Math.min(r, g, b)];
    if (hi < 40 || hi - lo < 40) continue;
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const bin = counts.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
    bin.n += 1;
    bin.r += r;
    bin.g += g;
    bin.b += b;
    counts.set(key, bin);
  }
  let best: { n: number; r: number; g: number; b: number } | null = null;
  for (const bin of counts.values()) if (!best || bin.n > best.n) best = bin;
  return best ? toHex([best.r / best.n, best.g / best.n, best.b / best.n]) : null;
}
