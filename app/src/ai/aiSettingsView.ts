/**
 * What «Impostazioni AI» remembers between launches (A4): «Avanzate» open or closed (closed at first) and whether
 * the team metrics are shown instead of the rest (the key of the old «Pre-analisi | Metriche» tabs, kept).
 */
const ADVANCED_KEY = "trama-match.ai.advanced";
const METRICS_KEY = "trama-match.aiView";

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private window: not remembered.
  }
}

export const advancedOpen = (): boolean => read(ADVANCED_KEY) === "1";
export const setAdvancedOpen = (open: boolean): void => write(ADVANCED_KEY, open ? "1" : "0");
export const metricsShown = (): boolean => read(METRICS_KEY) === "metrics";
export const setMetricsShown = (on: boolean): void => write(METRICS_KEY, on ? "metrics" : "pre");

/** The most commands on top of «Impostazioni AI» with «Avanzate» closed (PIANO_MATCH_3.md, A4). */
export const TOP_COMMANDS_MAX = 6;
