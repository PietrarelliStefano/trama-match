/**
 * The analysis work away from the page: the preview under draft rules (PhaseRulesDialog), the proposals themselves,
 * the ranking of imported tags and the reading of the team's other matches (useProposer). The analysis document of
 * the video on screen is sent once ("data") and held here; each request is answered by analysisTasks. The other
 * matches are downloaded here and never held.
 */
import { api } from "../api/client";
import { handle, handleMatch, type Held, type PreviewIn, type PreviewOut } from "./analysisTasks";

export type { PreviewIn, PreviewOut } from "./analysisTasks";

let held: Held | null = null;

self.onmessage = ({ data }: MessageEvent<PreviewIn>) => {
  if (data.type === "data") {
    held = data;
    return;
  }
  if (data.type === "match") {
    void handleMatch(api, data).then((out) => self.postMessage(out satisfies PreviewOut));
    return;
  }
  self.postMessage(handle(held, data) satisfies PreviewOut);
};
