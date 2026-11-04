/** The pitch's chroma key away from the page: on the page it costs about 80 ms and more, and holds up the drawing and the playhead. */
import { keyBoth, type KeyRequest } from "./pitchKey";

self.onmessage = ({ data }: MessageEvent<KeyRequest>) => {
  const both = keyBoth(new Uint8ClampedArray(data.frame), data.pitch, data.boxes);
  self.postMessage({ id: data.id, edge: both?.edge.buffer ?? null, full: both?.full.buffer ?? null }, { transfer: both ? [both.edge.buffer, both.full.buffer] : [] });
};
