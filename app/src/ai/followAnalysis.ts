/**
 * Asks the engine how a pre-analysis is going, until it is over. An answer that does not come (the engine busy, the
 * Mac just awake) is not the end: it keeps asking, says so only after a few in a row, and takes it back at the first
 * answer. Before, one lost answer left the page on «0%» for good while the analysis went on. Pure but for the timer.
 */
import { ApiError } from "../api/client";
import type { AnalysisInfo } from "../api/types";

export const POLL_MS = 1500;
/** With no answer it asks more slowly. */
export const RETRY_MS = 4000;
/** Lost answers in a row before saying it, once an answer has arrived. */
export const LOST_BEFORE_ERROR = 3;

/** No answer at all, or a failure of the engine itself: worth asking again (a 404 is not). */
export const isTemporary = (e: unknown): boolean => e instanceof ApiError && (e.status === 0 || e.status >= 500);

export function followAnalysis(
  get: () => Promise<AnalysisInfo | null>,
  on: { info: (info: AnalysisInfo | null) => void; error: (message: string) => void },
): () => void {
  let alive = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lost = 0;
  let answered = false;
  let said = false;
  const poll = async () => {
    try {
      const next = await get();
      if (!alive) return;
      lost = 0;
      answered = true;
      if (said) on.error("");
      said = false;
      on.info(next);
      if (next && (next.status === "pending" || next.status === "running")) timer = setTimeout(() => void poll(), POLL_MS);
    } catch (e) {
      if (!alive) return;
      lost += 1;
      const again = isTemporary(e);
      if (!again || !answered || lost >= LOST_BEFORE_ERROR) {
        said = true;
        on.error(again ? "Il motore di Trama Match non risponde: riprovo da solo. Se il messaggio resta per qualche minuto, chiudi e riapri l'app: la pre-analisi riparte." : e instanceof Error ? e.message : String(e));
      }
      if (again) timer = setTimeout(() => void poll(), RETRY_MS);
    }
  };
  void poll();
  return () => {
    alive = false;
    clearTimeout(timer);
  };
}
