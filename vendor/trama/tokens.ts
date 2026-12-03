/**
 * Trama design tokens (docs/BRAND.md, approved 19/11/2026): the only place where colours, fonts and
 * shapes are written. Packages and apps read them from here (CSS variables in `tokens.css`, generated
 * from these constants, or the constants themselves for canvas and export).
 */

/** Interface colours by role (BRAND §3). Dark is the default theme of editor and analysis. */
export const ui = {
  dark: {
    /** Brand and main action (filled): never white text on it. */
    accent: "#E6AD46",
    accentInk: "#1D1503",
    /** Amber as text or link. */
    accentText: "#E6AD46",
    accentHover: "#F0BE60",
    /** Amber veil (box selection). */
    accentVeil: "rgba(230, 173, 70, 0.12)",
    /** Selection on the pitch, confirmations («salvata»). */
    select: "#4DB582",
    /** Keyboard focus ring only, never for actions. */
    focus: "#5B97FF",
    danger: "#F2615C",
    dangerFill: "#C93C37",
    dangerInk: "#FFFFFF",
    /** Warnings: always with an icon (orange, not amber). */
    warning: "#F08A3C",
    /** Identity 3.0 (03/12, BRAND §13): graphite, a neutral dark without the blue tint of the old Notte. */
    bg: "#111213",
    panel: "#18191B",
    /** Floating panels at 92 % (blurred where supported). */
    panelGlass: "rgba(24, 25, 27, 0.92)",
    panelRaised: "#26272A",
    /** Tokens 2.0 (23/11): three surfaces, from the page's sections up to raised rows and menus. */
    surface1: "#18191B",
    surface2: "#1F2023",
    surface3: "#26272A",
    /** Rules between rows and sections (quieter than `line`, which stays for borders). */
    rule: "#2B2C2F",
    line: "#333539",
    /** Borders of input fields: ≥ 3:1 against the panel. */
    fieldBorder: "#6E7074",
    /** Background of hovered buttons and of inputs on glass panels. */
    hover: "rgba(255, 255, 255, 0.06)",
    /** Behind modal dialogs. */
    scrim: "rgba(0, 0, 0, 0.55)",
    /** Warm-neutral chalk (identity 3.0; was #E5E8EC). */
    text: "#ECEBE6",
    /** ≥ 8.5:1 on the background (tokens 2.0 rule; was #A6AFB9 on Notte). */
    textMuted: "#B2B1AB",
    /** Recovery days and information: a quiet blue-grey, never an action. */
    slate: "#8FA3B8",
    /** Match days: the amber of `accent`, as a mark (alias, so the meaning is in the name). */
    match: "#E6AD46",
    /** Colour of each product in the suite's navigation (BRAND §1), readable on this theme's panels. */
    productTrain: "#4DB582",
    productBoard: "#3FB8E6",
    productSquad: "#C98BD9",
  },
  light: {
    accent: "#E6AD46",
    accentInk: "#1D1503",
    /** Darker than the old #8A5E0E so it stays ≥ 4.5:1 on the bone surfaces of the paper theme. */
    accentText: "#76500A",
    accentHover: "#D49A30",
    accentVeil: "rgba(230, 173, 70, 0.16)",
    select: "#1D6A46",
    focus: "#2A62C9",
    // Text and marks in red: ≥ 4.5:1 also on the page background (plan E1: sections sit on it, no panel behind).
    danger: "#B8352F",
    dangerFill: "#C93C37",
    dangerInk: "#FFFFFF",
    warning: "#A14E0E",
    /** Identity 3.0 (03/12, BRAND §13): paper, bone white instead of the old Gesso. */
    bg: "#F2EFE7",
    panel: "#FBFAF6",
    panelGlass: "rgba(251, 250, 246, 0.94)",
    panelRaised: "#ECE8DE",
    surface1: "#FBFAF6",
    surface2: "#F3F0E8",
    surface3: "#E9E5DA",
    rule: "#D9D3C5",
    line: "#CFC8B8",
    fieldBorder: "#8A8473",
    hover: "rgba(0, 0, 0, 0.04)",
    scrim: "rgba(0, 0, 0, 0.45)",
    text: "#1D1C19",
    textMuted: "#5B574E",
    slate: "#4F6478",
    match: "#E6AD46",
    productTrain: "#1D6A46",
    productBoard: "#1A6A8F",
    productSquad: "#7B3F8C",
  },
} as const;

export type Theme = keyof typeof ui;
export type UiRole = keyof (typeof ui)["dark"];
/** One theme of the interface: a colour per role. */
export type UiPalette = Record<UiRole, string>;

/** Colours of the pitch drawing (BRAND §3, «non sono colori dell'interfaccia»). */
export const field = {
  grass: "#3D8A4B",
  grassStripe: "#44934F",
  grassChecker: "#46964F",
  /** Dark grass behind MatchMind's video. */
  grassDark: "#14281A",
  /** Flat dark surface (`plain`). */
  plain: "#26332B",
  /** Paper for print (`print`) and its lines. */
  paper: "#FFFFFF",
  paperLine: "#1E1E1E",
  /** Pitch lines: chalk white. */
  line: "rgba(255, 255, 255, 0.88)",
  linePlain: "rgba(255, 255, 255, 0.8)",
  /** Default teams: A blue, B red, jollies yellow (never amber for a team). */
  teamA: "#2F6FDB",
  teamABorder: "#1B3F86",
  teamB: "#E4572E",
  teamBBorder: "#8A2C12",
  teamN: "#F2C230",
  teamNBorder: "#A16207",
  /** Pill of the label above a player, with dark text. */
  tagPill: "#F2C230",
  yellowCard: "#F5C518",
  redCard: "#E5484D",
  /**
   * Identity 3.0 (03/12, BRAND §13): the Trama pitch, default of new boards from I3. Match's dark grass, no stripes,
   * thin chalk lines, flat discs with a chalk ring; team A light and team B dark, so they stay apart in grey.
   */
  trama: {
    grass: "#14281A",
    /** Chalk at 55 % on the grass, flattened to an opaque colour so crossing lines do not add up. */
    line: "#899589",
    /** Pitch markings as a share of the old line width. */
    lineWeight: 0.7,
    /** Arrows and texts on the pitch. */
    ink: "#E8EEE4",
    teamA: "#7FB2F5",
    teamAText: "#0F1215",
    teamB: "#D9502C",
    teamBText: "#0F1215",
    /** Jollies: pale yellow, lighter than team A so the three stay apart in grey (≥ 1.5:1). */
    teamN: "#F5DF6E",
    teamNText: "#0F1215",
    /** Ring of the discs of both teams. */
    ring: "#E8EEE4",
  },
} as const;

/** Objects and effects drawn on the pitch (renderer palette, kept here with the rest). */
export const pitchObjects = {
  white: "#FFFFFF",
  black: "#000000",
  ink: "#1E1E1E",
  /** Numbers and labels on light shirts (contrast ≥ 4.5:1). */
  textDark: "#111111",
  goalkeeper: "#1E1E1E",
  cone: "#FF8A1F",
  coneBorder: "#7A3A00",
  marker: "#F2C230",
  pole: "#E4572E",
  mannequin: "#2B2B2B",
  equipment: "#FFFFFF",
  goalFill: "rgba(255, 255, 255, 0.35)",
  ballBorder: "#111111",
  shadow: "rgba(0, 0, 0, 0.35)",
  arrowShadow: "rgba(0, 0, 0, 0.28)",
  press: "#FF5A5A",
  spotlight: "rgba(0, 0, 0, 0.45)",
  textOutline: "rgba(0, 0, 0, 0.6)",
  /** New zones, polygons and drawing previews. */
  zone: "#FFE15A",
  /** Stands of the stadium frame (export only): grey Lavagna tones. */
  standOuter: "#161A1F",
  stand: "#2A3038",
  standRow: "#3A424C",
  standTrack: "#1E2329",
} as const;

/**
 * Video cards and banner of the export (title card, line-up card, numbered banner per phase),
 * taken from MatchMind's montage and redrawn for identity 3.0 (BRAND e1): the app's graphite, barely tinted by the
 * club colour, texts in cool greys. The club colour comes from `BoardSettings.brand` (or the brand amber).
 */
export const card = {
  /** Background of cards, frame and banner (identity 3.0, BRAND e1): the graphite of the app, with a hint of the club. */
  base: "#111213",
  /** The dark bar of the phase strip, beside the light number block. */
  bar: "#1F2023",
  /** Large titles and the team name. */
  title: "#F2F6FA",
  /** Small spaced headings above the title. */
  eyebrow: "#9FB0C2",
  /** Body text and descriptions. */
  body: "#B4BFCC",
  /** Labels of credits, «ALLENATORE»… */
  faint: "#7A8A9C",
  /** Light block of the phase box (BRAND §10 «Regia»): the phase number, and its ink. */
  phaseBlock: "#F2F4F6",
  phaseInk: "#0F1215",
  /** Lightening a club colour that would vanish on the dark background. */
  lift: "#FFFFFF",
  rule: "rgba(255, 255, 255, 0.16)",
  ruleSoft: "rgba(255, 255, 255, 0.07)",
  /** Shadow detaching a crest, a disc or a name from what is behind. */
  shadow: "rgba(0, 0, 0, 0.55)",
  /** Rim of a disc: light on dark colours, dark on very light ones. */
  rimLight: "rgba(255, 255, 255, 0.92)",
  rimDark: "rgba(8, 12, 16, 0.85)",
} as const;

/**
 * Colours offered for players, arrows and zones in the editor: the teams, the selection green, the
 * brand amber, white, ink and a violet for a third group.
 */
export const swatches = [
  field.teamB,
  field.teamA,
  field.teamN,
  "#4DB582",
  "#E6AD46",
  pitchObjects.white,
  pitchObjects.ink,
  "#9B5DE5",
] as const;

/** Colour of each app of the suite (BRAND §1): icon, logo and small marks only. */
export const app = {
  match: "#E6AD46",
  train: "#4DB582",
  /** Sky blue, decided on 20/11 (was chalk #E5E8EC). */
  board: "#3FB8E6",
  squad: "#C98BD9",
  scout: "#5B97FF",
} as const;

/**
 * The «Continua con Google» button as Google's branding guidelines ask (light version): white surface, grey
 * border, dark text, the G in its own colours. Third-party colours, used only there (BRAND §6).
 */
export const googleButton = {
  surface: "#FFFFFF",
  border: "#747775",
  text: "#1F1F1F",
} as const;

/** Fonts (BRAND §4): bundled from @fontsource (`fonts.css`), never from a CDN. */
export const font = {
  /**
   * Barlow Condensed (identity 3.0, BRAND §4 and §13): the wordmark, the Regia bars (eyebrows, numbered banner),
   * numbers and texts on the pitch, phase number and clock of the player, figures in canvases and PDFs. Titles are
   * Archivo (`title`) since I4; the e2e keeps the condensed letters to a closed list.
   */
  display: "'Barlow Condensed', 'Arial Narrow', Arial, sans-serif",
  /** Identity 3.0: titles, sections, navigation and dialogs. Archivo at full width. */
  title: "'Archivo Variable', Archivo, Inter, system-ui, sans-serif",
  /** Identity 3.0: big figures, MD days and banners. Archivo at 62 % width (`type.data*.stretch`). */
  figures: "'Archivo Variable', 'Arial Narrow', Arial, sans-serif",
  /** Everything else. */
  text: "Inter, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
  mono: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
} as const;

/**
 * Type scale (tokens 2.0, BRAND §4; faces of identity 3.0, §13): size in px, font, weight, width (`stretch`) and
 * letter spacing of each level. Titles in Archivo at full width, data in Archivo at 62 % with tabular figures,
 * the rest in Inter.
 */
export const type = {
  /** Page title. */
  page: { size: 40, font: font.title, weight: 680, lineHeight: 1.05, stretch: "100%", tracking: "-0.01em" },
  /** Section title. */
  section: { size: 16, font: font.title, weight: 680, lineHeight: 1.2, stretch: "100%", tracking: "-0.005em" },
  /** Body text. */
  text: { size: 14, font: font.text, weight: 400, lineHeight: 1.45, stretch: "100%", tracking: "0" },
  /** Labels of fields, columns and small headings. */
  label: { size: 13, font: font.text, weight: 600, lineHeight: 1.3, stretch: "100%", tracking: "0" },
  /** Data: a number in a row, a stat, the big figure of a page. */
  dataSm: { size: 24, font: font.figures, weight: 700, lineHeight: 1, stretch: "62%", tracking: "0" },
  dataMd: { size: 36, font: font.figures, weight: 750, lineHeight: 1, stretch: "62%", tracking: "0" },
  dataLg: { size: 120, font: font.figures, weight: 800, lineHeight: 0.9, stretch: "62%", tracking: "-0.01em" },
} as const;

/**
 * Motion (tokens 2.0, BRAND §11): durations in ms, the exit curve, and the spring for reorders and for
 * what follows the hand (Motion's `type: "spring"` options).
 */
export const motion = {
  /** Side panels and drawers opening or closing. */
  panel: 240,
  /** Ticks, toggles and other small state changes. */
  tick: 180,
  /** Fast exit curve (cubic Bézier). */
  ease: [0.22, 1, 0.36, 1],
  /** Spring for reordering rows and dragging. */
  spring: { stiffness: 520, damping: 40, mass: 1 },
} as const;

/** Radii in px (BRAND §5). */
export const radius = { sm: 6, md: 10, lg: 14, pill: 999 } as const;

/**
 * Diagonal cut of the broadcast bars, in px (BRAND §10, visual language «Regia»): the right edge of
 * bars, main buttons and the wordmark block is slanted by this much. Small controls keep `radius`.
 */
export const cut = { sm: 8, md: 12, lg: 22 } as const;

/** Spacing in px, on a 4 px base (BRAND §5). */
export const space = { 1: 4, 2: 8, 3: 12, 4: 16, 6: 24, 8: 32 } as const;

/** Shadows (BRAND §5). */
export const shadow = {
  panel: "0 10px 30px rgba(0, 0, 0, 0.35)",
  modal: "0 24px 60px rgba(0, 0, 0, 0.5)",
} as const;

/**
 * Icons (BRAND §6, Identità I6): one stroke for the suite's drawn icons (`icons/line/*.svg`, 24 px grid) and for
 * `lucide-react`, which takes it from `--trama-icon-stroke`. `size` is the usual size on the page, in px.
 */
export const icon = { stroke: 1.75, size: 20, grid: 24 } as const;

/** The suite's frame (Identità d1): width of the column of names on a computer, in px. */
export const frame = { rail: 208 } as const;

/** Smallest touch target on iPad, in px (BRAND §5). */
export const touchTarget = 44;

/**
 * Breakpoints of the pages, in px (docs/PIANO_CRITICITA.md, C8): `max-width` at these widths, `min-width` one pixel
 * more. CSS custom properties do not work inside `@media`, so the stylesheets write the numbers and
 * `breakpoints.test.ts` allows only these.
 */
export const breakpoints = { phone: 640, tablet: 900, desk: 1024 } as const;
