// Shaping between the HTTP API and what an agent should actually receive.
//
// Two rules drive everything here: never let a base64 image into a text result
// (one board would be hundreds of thousands of tokens), and never let a
// malformed value reach the API where it would come back as a confusing
// validation error instead of a useful one.

import type { BoardItem, Swatch } from "./client.ts";

/** A board item without its base64 preview. `view_board_item` returns pictures. */
export function slimItem(item: BoardItem) {
  const { thumb, ...rest } = item;
  return { ...rest, has_image: !!item.blob };
}

const HEX_RE = /^#?([0-9a-fA-F]{6})$/;

/** `#ff5470` / `ff5470` -> the Swatch shape the collections API validates. */
export function toSwatch(input: string): Swatch | null {
  const m = HEX_RE.exec(input.trim());
  if (!m) return null;
  const hex = m[1].toLowerCase();
  const n = parseInt(hex, 16);
  return {
    hex: `#${hex}`,
    rgb: [(n >> 16) & 255, (n >> 8) & 255, n & 255],
    population: 1,
    ratio: 0,
    name: "",
  };
}

/**
 * Convert a list of hex strings, naming the bad ones. Agents hand-write these,
 * so "not a hex colour: blue" beats the API's "palette is empty".
 */
export function toSwatches(input: string[]): { swatches: Swatch[]; invalid: string[] } {
  const swatches: Swatch[] = [];
  const invalid: string[] = [];
  for (const raw of input) {
    const s = toSwatch(raw);
    if (s) swatches.push(s);
    else invalid.push(raw);
  }
  return { swatches, invalid };
}
