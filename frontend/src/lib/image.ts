// Image loading + canvas helpers. Everything downscales aggressively before
// quantising so extraction stays sub-100ms even for huge source images.

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not load image"));
    img.src = src;
  });
}

export function fileToDataURL(file: File | Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as string);
    r.onerror = () => reject(new Error("Could not read file"));
    r.readAsDataURL(file);
  });
}

/** Draw an image to a canvas at native resolution (the source of truth for picks). */
export function toCanvas(img: HTMLImageElement): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0);
  return canvas;
}

/** Downscale a (region of a) source canvas to ImageData for fast quantisation. */
export function toImageData(source: HTMLCanvasElement, maxDim = 256, region?: Rect): ImageData {
  const sx = region?.x ?? 0;
  const sy = region?.y ?? 0;
  const sw = region?.w ?? source.width;
  const sh = region?.h ?? source.height;

  const scale = Math.min(1, maxDim / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * scale));
  const h = Math.max(1, Math.round(sh * scale));

  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h);
}

/** Small JPEG data-URL thumbnail for saved collections. */
export function makeThumb(source: HTMLCanvasElement, maxDim = 240): string {
  const scale = Math.min(1, maxDim / Math.max(source.width, source.height));
  const w = Math.max(1, Math.round(source.width * scale));
  const h = Math.max(1, Math.round(source.height * scale));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  c.getContext("2d")!.drawImage(source, 0, 0, w, h);
  return c.toDataURL("image/jpeg", 0.7);
}

/** Average a small box of pixels around a point — a stable eyedropper sample. */
export function sampleAt(
  source: HTMLCanvasElement,
  x: number,
  y: number,
  size = 1
): [number, number, number] {
  const half = Math.floor(size / 2);
  const sx = Math.max(0, Math.min(source.width - 1, x - half));
  const sy = Math.max(0, Math.min(source.height - 1, y - half));
  const sw = Math.max(1, Math.min(source.width - sx, size));
  const sh = Math.max(1, Math.min(source.height - sy, size));
  const ctx = source.getContext("2d", { willReadFrequently: true })!;
  const { data } = ctx.getImageData(sx, sy, sw, sh);
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue;
    r += data[i];
    g += data[i + 1];
    b += data[i + 2];
    n++;
  }
  if (n === 0) return [0, 0, 0];
  return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
}
