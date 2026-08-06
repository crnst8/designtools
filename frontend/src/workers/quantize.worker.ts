/// <reference lib="webworker" />
import { extractPalette, type ExtractOptions, type Palette } from "../lib/extract";

interface Req {
  id: number;
  width: number;
  height: number;
  buffer: ArrayBuffer;
  options?: ExtractOptions;
}

self.onmessage = (e: MessageEvent<Req>) => {
  const { id, width, height, buffer, options } = e.data;
  const img = new ImageData(new Uint8ClampedArray(buffer), width, height);
  const palette: Palette = extractPalette(img, options);
  (self as DedicatedWorkerGlobalScope).postMessage({ id, palette });
};
