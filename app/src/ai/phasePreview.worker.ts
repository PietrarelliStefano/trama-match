/**
 * The analysis work away from the page: the preview under draft rules (PhaseRulesDialog), the proposals themselves
 * and the ranking of imported tags (useProposer). The analysis document is sent once ("data") and held here; each
 * request is answered by analysisTasks.handle.
 */
import { handle, type Held, type PreviewIn, type PreviewOut } from "./analysisTasks";

export type { PreviewIn, PreviewOut } from "./analysisTasks";

let held: Held | null = null;

self.onmessage = ({ data }: MessageEvent<PreviewIn>) => {
  if (data.type === "data") {
    held = data;
    return;
  }
  self.postMessage(handle(held, data) satisfies PreviewOut);
};
