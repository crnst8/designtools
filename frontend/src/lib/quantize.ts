// Median-cut colour quantisation over packed 24-bit pixels.
// Splits the box with the largest (count × volume) so prominent, well-separated
// colours fall out first — then merges perceptual near-duplicates.

import { rgbToLab, deltaE, type RGB } from "./color";

export interface QuantColor {
  rgb: RGB;
  population: number;
}

interface Box {
  start: number; // inclusive index into packed
  end: number; // exclusive
}

const R = (p: number) => (p >> 16) & 255;
const G = (p: number) => (p >> 8) & 255;
const B = (p: number) => p & 255;

function channelRange(packed: Uint32Array, box: Box, get: (p: number) => number): number {
  let lo = 255;
  let hi = 0;
  for (let i = box.start; i < box.end; i++) {
    const v = get(packed[i]);
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return hi - lo;
}

function volume(packed: Uint32Array, box: Box): number {
  return (
    (channelRange(packed, box, R) + 1) *
    (channelRange(packed, box, G) + 1) *
    (channelRange(packed, box, B) + 1)
  );
}

function average(packed: Uint32Array, box: Box): QuantColor {
  let r = 0;
  let g = 0;
  let b = 0;
  const n = box.end - box.start;
  for (let i = box.start; i < box.end; i++) {
    const p = packed[i];
    r += R(p);
    g += G(p);
    b += B(p);
  }
  return { rgb: [Math.round(r / n), Math.round(g / n), Math.round(b / n)], population: n };
}

function splittable(packed: Uint32Array, box: Box): boolean {
  if (box.end - box.start < 2) return false;
  return (
    channelRange(packed, box, R) > 0 ||
    channelRange(packed, box, G) > 0 ||
    channelRange(packed, box, B) > 0
  );
}

function splitBox(packed: Uint32Array, box: Box): [Box, Box] {
  const rr = channelRange(packed, box, R);
  const gr = channelRange(packed, box, G);
  const br = channelRange(packed, box, B);
  const max = Math.max(rr, gr, br);
  const shift = max === rr ? 16 : max === gr ? 8 : 0;

  // Sort the box in place along its longest axis, then cut at the median pixel.
  const sub = packed.subarray(box.start, box.end);
  sub.sort((a, b2) => ((a >> shift) & 255) - ((b2 >> shift) & 255));

  const mid = box.start + ((box.end - box.start) >> 1);
  return [
    { start: box.start, end: mid },
    { start: mid, end: box.end },
  ];
}

/** Median-cut down to `maxColors` representative colours, sorted by population. */
export function medianCut(packed: Uint32Array, maxColors: number): QuantColor[] {
  if (packed.length === 0) return [];
  const boxes: Box[] = [{ start: 0, end: packed.length }];

  while (boxes.length < maxColors) {
    // Pick the splittable box that will gain us the most: count × colour volume.
    let target = -1;
    let best = -1;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      if (!splittable(packed, b)) continue;
      const score = (b.end - b.start) * volume(packed, b);
      if (score > best) {
        best = score;
        target = i;
      }
    }
    if (target === -1) break; // every box is a single uniform colour

    const split = splitBox(packed, boxes[target]);
    boxes.splice(target, 1, split[0], split[1]);
  }

  return boxes
    .filter((b) => b.end > b.start)
    .map((b) => average(packed, b))
    .sort((a, b) => b.population - a.population);
}

/** Merge colours within `threshold` CIE76 deltaE, summing populations. */
export function mergeSimilar(colors: QuantColor[], threshold = 12): QuantColor[] {
  const labs = colors.map((c) => rgbToLab(c.rgb[0], c.rgb[1], c.rgb[2]));
  const merged: QuantColor[] = [];
  const mergedLabs: [number, number, number][] = [];

  // Process most-populous first so the survivor is the dominant colour.
  const order = colors.map((_, i) => i).sort((a, b) => colors[b].population - colors[a].population);

  for (const idx of order) {
    let hit = -1;
    for (let j = 0; j < merged.length; j++) {
      if (deltaE(labs[idx], mergedLabs[j]) < threshold) {
        hit = j;
        break;
      }
    }
    if (hit === -1) {
      merged.push({ rgb: colors[idx].rgb, population: colors[idx].population });
      mergedLabs.push(labs[idx]);
    } else {
      merged[hit].population += colors[idx].population;
    }
  }
  return merged.sort((a, b) => b.population - a.population);
}
