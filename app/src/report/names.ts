/** Team names across open sources and the analyst's spelling (same rules as engine/trama_match/opendata/names.py). */

export const NOISE = new Set(["fc", "ac", "as", "ss", "us", "sc", "cf", "afc", "ssc", "acf", "calcio", "club", "de", "di", "fk", "sv", "vfb", "vfl", "rc", "cd", "ud", "sd", "ogc", "stade", "1"]);

const ALIASES: Record<string, string> = {
  "bayern monaco": "bayern munich", "fc bayern munchen": "bayern munich", "bayern munchen": "bayern munich",
  "borussia dortmund": "dortmund", "borussia monchengladbach": "monchengladbach", "m gladbach": "monchengladbach",
  "inter milan": "inter", internazionale: "inter", "ac milan": "milan",
  "manchester united": "man united", "manchester city": "man city",
  siviglia: "sevilla", "atletico madrid": "ath madrid", atletico: "ath madrid", "athletic club": "ath bilbao",
  "athletic bilbao": "ath bilbao", "real sociedad": "sociedad",
  "paris saint germain": "paris sg", psg: "paris sg", marsiglia: "marseille", nizza: "nice", lione: "lyon",
  colonia: "fc koln", koln: "fc koln", cologne: "fc koln", "fc cologne": "fc koln", "rasenballsport leipzig": "rb leipzig", lipsia: "rb leipzig",
  "borussia m gladbach": "monchengladbach", "mainz 05": "mainz", "werder brema": "werder bremen", amburgo: "hamburg", "hamburger sv": "hamburg", "eintracht francoforte": "ein frankfurt", "eintracht frankfurt": "ein frankfurt",
  "bayer leverkusen": "leverkusen", "tottenham hotspur": "tottenham", "wolverhampton wanderers": "wolves",
  "newcastle united": "newcastle", "west ham united": "west ham", "nottingham forest": "nott m forest", "hellas verona": "verona",
};

/** Tolerates a missing name ("" then): a report saved without team must not break the Report page (A0). */
export function normalise(name: string | null | undefined): string {
  const text = (typeof name === "string" ? name : "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(Boolean).join(" ");
  if (ALIASES[text]) return ALIASES[text];
  const short = text.split(" ").filter((w) => !NOISE.has(w)).join(" ") || text;
  return ALIASES[short] ?? short;
}

export function sameTeam(a: string | null | undefined, b: string | null | undefined): boolean {
  const na = normalise(a);
  const nb = normalise(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const ta = new Set(na.split(" "));
  const tb = nb.split(" ");
  const shared = tb.filter((w) => ta.has(w) && w.length > 2).length;
  return shared > 0 && shared >= Math.min(ta.size, tb.length);
}

export function bestMatch(name: string, candidates: string[]): string | null {
  return candidates.find((c) => normalise(c) === normalise(name)) ?? candidates.find((c) => sameTeam(c, name)) ?? null;
}
