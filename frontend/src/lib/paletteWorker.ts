// Main-thread client for the quantisation worker. Falls back to synchronous
// extraction if Workers are unavailable (e.g. during tests).
import { extractPalette, type ExtractOptions, type Palette } from "./extract";

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, (p: Palette) => void>();

function getWorker(): Worker | null {
  if (typeof Worker === "undefined") return null;
  if (!worker) {
    worker = new Worker(new URL("../workers/quantize.worker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = (e: MessageEvent<{ id: number; palette: Palette }>) => {
      const { id, palette } = e.data;
      pending.get(id)?.(palette);
      pending.delete(id);
    };
    worker.onerror = () => {
      // Reject nothing explicitly; callers will get a sync fallback next time.
      worker = null;
    };
  }
  return worker;
}

export function extractAsync(img: ImageData, options?: ExtractOptions): Promise<Palette> {
  const w = getWorker();
  if (!w) return Promise.resolve(extractPalette(img, options));

  const id = ++seq;
  // Copy so the caller's ImageData stays usable; transfer the copy to the worker.
  const copy = img.data.slice();
  return new Promise<Palette>((resolve) => {
    pending.set(id, resolve);
    w.postMessage(
      { id, width: img.width, height: img.height, buffer: copy.buffer, options },
      [copy.buffer]
    );
  });
}
