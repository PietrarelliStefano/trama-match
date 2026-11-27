/**
 * Dates as the analyst writes them: day/month/year. Everything is done by hand
 * (no Intl, no locale of the system), so it reads the same in every WebKit.
 * The stored form is ISO, "yyyy-mm-dd".
 *
 * Two written forms in the whole app (see GLOSSARIO.md), and no others:
 *  - `shortItalianDate`  «7 nov 2026»: lists, cards, headers, sentences («Modificata 7 nov 2026»);
 *    with the time `dateTimeLabel` «7 nov 2026, 14:32» where the hour matters (exports, jobs, reports).
 *  - `formatItalianDate` «07/11/2026»: compact and aligned contexts (tables, the date field, file names with «-»).
 * `longItalianDate` «giovedì 5 novembre 2026» only for labels read aloud.
 */

const pad = (n: number, size = 2) => String(n).padStart(size, "0");

export const MONTHS = [
  "gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno",
  "luglio", "agosto", "settembre", "ottobre", "novembre", "dicembre",
];
/** Monday first, as on Italian calendars. */
export const WEEKDAYS = ["lun", "mar", "mer", "gio", "ven", "sab", "dom"];
const WEEKDAY_NAMES = ["lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato", "domenica"];

export const MIN_YEAR = 1900;
export const MAX_YEAR = 2100;

export function daysInMonth(year: number, month: number): number {
  if (month === 2) return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

export function toIso(year: number, month: number, day: number): string {
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
}

/** Year, month (1-12) and day of a valid ISO date; null for anything else. */
export function isoParts(iso: string): { year: number; month: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return null;
  const year = Number(m[1]), month = Number(m[2]), day = Number(m[3]);
  if (year < MIN_YEAR || year > MAX_YEAR || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  return { year, month, day };
}

/** Today in the computer's own time zone. */
export function todayIso(now: Date = new Date()): string {
  return toIso(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

/** The date `days` later (earlier when negative); "" if it is not a date or leaves the calendar. */
export function shiftDays(iso: string, days: number): string {
  const p = isoParts(iso);
  if (!p) return "";
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day + days));
  const out = toIso(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  return isoParts(out) ? out : "";
}

/** Same day in another month, pulled back to the last day when the month is shorter. */
export function shiftMonths(iso: string, months: number): string {
  const p = isoParts(iso);
  if (!p) return "";
  const index = p.year * 12 + (p.month - 1) + months;
  const year = Math.floor(index / 12), month = (index % 12) + 1;
  const out = toIso(year, month, Math.min(p.day, daysInMonth(year, month)));
  return isoParts(out) ? out : "";
}

/** 0 = Monday … 6 = Sunday. */
export function weekdayOf(iso: string): number {
  const p = isoParts(iso);
  if (!p) return 0;
  return (new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay() + 6) % 7;
}

/** "05/11/2026"; "" for an empty or invalid value. */
export function formatItalianDate(iso: string): string {
  const p = isoParts(iso);
  return p ? `${pad(p.day)}/${pad(p.month)}/${pad(p.year, 4)}` : "";
}

/** "giovedì 5 novembre 2026", for labels read aloud. */
export function longItalianDate(iso: string): string {
  const p = isoParts(iso);
  return p ? `${WEEKDAY_NAMES[weekdayOf(iso)]} ${p.day} ${MONTHS[p.month - 1]} ${p.year}` : "";
}

export interface ParseOptions {
  /** ISO date taken as today (for «oggi», «ieri» and years written with two digits). */
  today?: string;
  /** Accept "5/11" as the 5th of November of this year. Off while typing: the year may still be coming. */
  yearOptional?: boolean;
}

/**
 * What the analyst typed → ISO date, "" for an empty field, null when it is not a date.
 * Accepts 5/11/26, 05-11-2026, 5.11.2026, 5 11 2026, 2026-11-05, «oggi», «ieri», «domani».
 */
export function parseItalianDate(text: string, options: ParseOptions = {}): string | null {
  const today = isoParts(options.today ?? "") ? (options.today as string) : todayIso();
  const clean = text.trim().toLowerCase();
  if (!clean) return "";
  if (clean === "oggi") return today;
  if (clean === "ieri") return shiftDays(today, -1) || null;
  if (clean === "domani") return shiftDays(today, 1) || null;
  if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(clean)) {
    const [y, m, d] = clean.split("-").map(Number);
    return valid(y, m, d);
  }
  const m = /^(\d{1,2})\s*[/.\-\s]\s*(\d{1,2})(?:\s*[/.\-\s]\s*(\d{2}|\d{4}))?$/.exec(clean);
  if (!m) return null;
  const thisYear = Number(today.slice(0, 4));
  let year: number;
  if (m[3] === undefined) {
    if (!options.yearOptional) return null;
    year = thisYear;
  } else if (m[3].length === 2) {
    // Two digits: the century that keeps the date within twenty years from now, otherwise the one before.
    year = Math.floor(thisYear / 100) * 100 + Number(m[3]);
    if (year > thisYear + 20) year -= 100;
  } else {
    year = Number(m[3]);
  }
  return valid(year, Number(m[2]), Number(m[1]));
}

function valid(year: number, month: number, day: number): string | null {
  const iso = toIso(year, month, day);
  return isoParts(iso) ? iso : null;
}

/** The weeks of a month for a calendar: rows of seven ISO dates, "" outside the month. */
export function monthGrid(year: number, month: number): string[][] {
  const lead = weekdayOf(toIso(year, month, 1));
  const cells: string[] = Array(lead).fill("");
  for (let d = 1; d <= daysInMonth(year, month); d++) cells.push(toIso(year, month, d));
  while (cells.length % 7) cells.push("");
  const rows: string[][] = [];
  for (let i = 0; i < cells.length; i += 7) rows.push(cells.slice(i, i + 7));
  return rows;
}

const MONTHS_SHORT = ["gen", "feb", "mar", "apr", "mag", "giu", "lug", "ago", "set", "ott", "nov", "dic"];

/** The local day and time of a timestamp of the engine ("2026-11-07T13:32:10+00:00"); a plain date stays that day. */
function localParts(value: string): { iso: string; hour: number; minute: number; timed: boolean } | null {
  if (!value) return null;
  if (isoParts(value)) return { iso: value, hour: 0, minute: 0, timed: false };
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return { iso: toIso(d.getFullYear(), d.getMonth() + 1, d.getDate()), hour: d.getHours(), minute: d.getMinutes(), timed: true };
}

/** «7 nov 2026», from a date or a timestamp: the form for lists, cards and headers. "" when empty; the text itself if it is not a date. */
export function shortItalianDate(value: string): string {
  const local = localParts(value);
  const p = local && isoParts(local.iso);
  if (!p) return value || "";
  return `${p.day} ${MONTHS_SHORT[p.month - 1]} ${p.year}`;
}

/** «7 nov 2026, 14:32» from a timestamp (a plain date gives only the day). */
export function dateTimeLabel(value: string): string {
  const local = localParts(value);
  if (!local) return value || "";
  const day = shortItalianDate(local.iso);
  return local.timed ? `${day}, ${pad(local.hour)}:${pad(local.minute)}` : day;
}

/**
 * While typing digits: puts the slashes in as the suite's DateField does (@trama/ui `maskDmy`, EM3), so the same keys
 * give the same day in both: 2311 → 23/11, 23112026 → 23/11/2026; a slash typed by hand closes a part early
 * (1/ → 01/). With `trailing` a full day or month gets its slash at once (23 → 23/); off while deleting.
 * Only for text made of digits and slashes: «oggi», «5.11.2026» and the like are left as typed.
 */
export function maskDigits(text: string, trailing = true): string {
  if (!/^[\d/]*$/.test(text)) return text;
  const sizes = [2, 2, 4];
  const parts = [""];
  for (const ch of text) {
    const i = parts.length - 1;
    if (ch >= "0" && ch <= "9") {
      if (parts[i].length < sizes[i]) parts[i] += ch;
      else if (i < 2) parts.push(ch);
    } else if (ch === "/" && i < 2 && parts[i]) {
      parts[i] = parts[i].padStart(2, "0");
      parts.push("");
    }
  }
  const last = parts.length - 1;
  if (trailing && last < 2 && parts[last].length === sizes[last]) parts.push("");
  return parts.join("/");
}
