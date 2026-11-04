/** The pitch's chroma key away from the page: done on the page, while playing, it held up the drawing five times a second. */
import { keyPixels, type KeyRequest } from "./pitchKey";

self.onmessage = ({ data }: MessageEvent<KeyRequest>) => {
  const pixels = keyPixels(new Uint8ClampedArray(data.frame), data.pitch, data.boxes, data.edgeOnly);
  self.postMessage({ id: data.id, pixels: pixels?.buffer ?? null }, { transfer: pixels ? [pixels.buffer] : [] });
};
