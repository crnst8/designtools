// Turn raw pixels into an organised palette: prominent "primary" colours and a
// tidy set of "secondary" colours, de-duplicated so it never feels granular.

import { medianCut, mergeSimilar, type QuantColor } from "./quantize";
import { rgbToHex, colorName, type RGB } from "./color";

export interface Swatch {
  hex: string;
  rgb: RGB;
  population: number; // sampled pixel count behind this colour
  ratio: number; // 0..1 share of sampled pixels
  name: string;
}

export interface Palette {
  primary: Swatch[];
  secondary: Swatch[];
  sampled: number;
}

export interface ExtractOptions {
  primaryCount?: number;
  secondaryCount?: number;
  mergeThreshold?: number; // CIE76 deltaE; higher = fewer, broader colours
}

function buildPacked(data: Uint8ClampedArray): Uint32Array {
  const tmp = new Uint32Array(data.length >> 2);
  let n = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue; // ignore (semi-)transparent pixels
    tmp[n++] = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
  }
  return tmp.subarray(0, n);
}

export function extractPalette(img: ImageData, opts: ExtractOptions = {}): Palette {
  const primaryCount = opts.primaryCount ?? 5;
  const secondaryCount = opts.secondaryCount ?? 8;
  const want = primaryCount + secondaryCount;

  const packed = buildPacked(img.data);
  if (packed.length === 0) return { primary: [], secondary: [], sampled: 0 };

  // Over-extract, then merge perceptual near-duplicates so the result is clean.
  const raw = medianCut(packed, Math.min(64, (want + 6) * 2));
  const merged = mergeSimilar(raw, opts.mergeThreshold ?? 12);

  const sampled = packed.length;
  const toSwatch = (c: QuantColor): Swatch => ({
    hex: rgbToHex(c.rgb[0], c.rgb[1], c.rgb[2]),
    rgb: c.rgb,
    population: c.population,
    ratio: c.population / sampled,
    name: colorName(c.rgb[0], c.rgb[1], c.rgb[2]),
  });

  const swatches = merged.map(toSwatch);
  return {
    primary: swatches.slice(0, primaryCount),
    secondary: swatches.slice(primaryCount, primaryCount + secondaryCount),
    sampled,
  };
}
