// Client-side ingestion for the moodboard.
//
// The board's whole promise is that a paste feels instant, so the browser does
// the work it is already set up for: it has decoded the image to show you, so it
// also produces the thumbnail and the palette and ships them with the bytes. The
// server never decodes anything on the paste path, and the thumbnail doubles as
// the optimistic card's preview while the upload is still in flight.

import { extractAsync } from "./paletteWorker";
import { fileToDataURL, loadImage, makeThumb, toCanvas, toImageData } from "./image";
import type { NewBoardItem } from "./api";

/** Anything the grid can render. Non-images (PDFs, .sketch) are rejected here. */
export const isImageFile = (f: File | null | undefined): f is File =>
  !!f && f.type.startsWith("image/");

const URL_RE = /^(https?:\/\/|www\.)\S+$/i;
const IMAGE_PATH_RE = /\.(png|jpe?g|gif|webp|avif|svg|bmp)(\?|#|$)/i;

/**
 * Decide what a pasted string is. A bare image URL should become that image, not
 * a screenshot of the page it happens to sit on.
 */
export function classifyUrl(raw: string): NewBoardItem | null {
  const s = raw.trim();
  if (!URL_RE.test(s) || /\s/.test(s)) return null;
  const url = /^https?:\/\//i.test(s) ? s : `https://${s}`;
  return IMAGE_PATH_RE.test(url) ? { imageUrl: url } : { url };
}

export async function prepareFile(file: File): Promise<NewBoardItem> {
  const dataUrl = await fileToDataURL(file);
  const img = await loadImage(dataUrl);
  const canvas = toCanvas(img);
  const palette = await extractAsync(toImageData(canvas, 256));

  return {
    dataUrl,
    title: file.name || null,
    thumb: makeThumb(canvas, 520),
    colors: [...palette.primary, ...palette.secondary].slice(0, 10),
    width: img.naturalWidth,
    height: img.naturalHeight,
  };
}

/** Prepare in parallel — dropping twelve images should not take twelve turns. */
export function prepareFiles(files: File[]): Promise<NewBoardItem[]> {
  return Promise.all(files.slice(0, 40).map(prepareFile));
}

/** Everything droppable/pasteable in one place: files first, then any URL text. */
export async function prepareDataTransfer(dt: DataTransfer): Promise<NewBoardItem[]> {
  const files = Array.from(dt.files ?? []).filter(isImageFile);
  // Clipboard images arrive as items rather than files in some browsers.
  if (!files.length) {
    for (const entry of Array.from(dt.items ?? [])) {
      if (entry.kind !== "file") continue;
      const f = entry.getAsFile();
      if (isImageFile(f)) files.push(f);
    }
  }
  if (files.length) return prepareFiles(files);

  const text = dt.getData("text/uri-list") || dt.getData("text/plain");
  const classified = text ? classifyUrl(text) : null;
  return classified ? [classified] : [];
}
