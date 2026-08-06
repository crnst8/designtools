// Turn weighted colour observations (from CSS text or computed styles) into the
// same `Swatch` shape the image extractor produces, so both feed one UI and one
// database table.

import type { RGB } from "./css.ts";

export interface Swatch {
  hex: string;
  rgb: RGB;
  population: number;
  ratio: number;
  name: string;
}

export interface SiteSwatch extends Swatch {
  /** Which declarations produced it, most common first — e.g. ["background-color", "--brand"]. */
  properties: string[];
  /** Rough role guess used to label the UI. */
  role: "background" | "text" | "accent" | "border" | "other";
}

const clamp8 = (n: number) => (n < 0 ? 0 : n > 255 ? 255 : Math.round(n));

export function rgbToHex(r: number, g: number, b: number): string {
  return "#" + ((1 << 24) | (clamp8(r) << 16) | (clamp8(g) << 8) | clamp8(b)).toString(16).slice(1);
}

function srgbToLinear(c: number): number {
  c /= 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function rgbToLab(r: number, g: number, b: number): [number, number, number] {
  const rl = srgbToLinear(r), gl = srgbToLinear(g), bl = srgbToLinear(b);
  let x = (rl * 0.4124 + gl * 0.3576 + bl * 0.1805) / 0.95047;
  let y = rl * 0.2126 + gl * 0.7152 + bl * 0.0722;
  let z = (rl * 0.0193 + gl * 0.1192 + bl * 0.9505) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  x = f(x); y = f(y); z = f(z);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

export function deltaE(a: [number, number, number], b: [number, number, number]): number {
  const dl = a[0] - b[0], da = a[1] - b[1], db = a[2] - b[2];
  return Math.sqrt(dl * dl + da * da + db * db);
}

export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0, s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r: h = (g - b) / d + (g < b ? 6 : 0); break;
      case g: h = (b - r) / d + 2; break;
      default: h = (r - g) / d + 4;
    }
    h /= 6;
  }
  return [h * 360, s, l];
}

const HUE_NAMES: [number, string][] = [
  [15, "Red"], [45, "Orange"], [70, "Yellow"], [100, "Lime"], [160, "Green"],
  [200, "Teal"], [250, "Blue"], [290, "Violet"], [330, "Magenta"], [360, "Red"],
];

export function colorName(r: number, g: number, b: number): string {
  const [h, s, l] = rgbToHsl(r, g, b);
  if (l < 0.06) return "Black";
  if (l > 0.95 && s < 0.1) return "White";
  if (s < 0.08) return l < 0.3 ? "Charcoal" : l < 0.6 ? "Gray" : "Silver";
  const base = HUE_NAMES.find(([deg]) => h <= deg)?.[1] ?? "Red";
  const tone = l > 0.72 ? "Light " : l < 0.32 ? "Deep " : "";
  return tone + base;
}

export interface Observation {
  rgb: RGB;
  weight: number;
  property: string;
}

interface Bucket {
  rgb: RGB;
  lab: [number, number, number];
  weight: number;
  props: Map<string, number>;
}

function roleFor(props: Map<string, number>, rgb: RGB): SiteSwatch["role"] {
  const score = (...names: string[]) =>
    names.reduce((n, p) => n + (props.get(p) ?? 0), 0);
  const bg = score("background", "background-color", "background-image");
  const fg = score("color");
  const border = score("border-color", "border", "border-top-color", "border-bottom-color", "outline-color");
  const token = score(...[...props.keys()].filter((p) => p.startsWith("--")));
  const [, s] = rgbToHsl(rgb[0], rgb[1], rgb[2]);

  if (token > 0 && s > 0.25) return "accent";
  const top = Math.max(bg, fg, border);
  if (top === 0) return "other";
  if (top === border) return "border";
  if (top === fg) return s > 0.35 ? "accent" : "text";
  return s > 0.45 ? "accent" : "background";
}

export interface SitePaletteOptions {
  primaryCount?: number;
  secondaryCount?: number;
  /** CIE76 deltaE below which two colours are considered the same. */
  mergeThreshold?: number;
}

/**
 * Aggregate observations into a clean palette: sum weights per exact colour,
 * merge perceptual near-duplicates into the heavier one, then rank.
 */
export function buildSitePalette(
  observations: Observation[],
  opts: SitePaletteOptions = {}
): { primary: SiteSwatch[]; secondary: SiteSwatch[]; all: SiteSwatch[]; total: number } {
  const primaryCount = opts.primaryCount ?? 6;
  const secondaryCount = opts.secondaryCount ?? 12;
  const threshold = opts.mergeThreshold ?? 8;

  const exact = new Map<string, Bucket>();
  for (const o of observations) {
    if (!o.rgb || o.weight <= 0) continue;
    const hex = rgbToHex(o.rgb[0], o.rgb[1], o.rgb[2]);
    let b = exact.get(hex);
    if (!b) {
      b = { rgb: o.rgb, lab: rgbToLab(o.rgb[0], o.rgb[1], o.rgb[2]), weight: 0, props: new Map() };
      exact.set(hex, b);
    }
    b.weight += o.weight;
    b.props.set(o.property, (b.props.get(o.property) ?? 0) + o.weight);
  }

  // Heaviest first, then absorb anything perceptually indistinguishable.
  const sorted = [...exact.values()].sort((a, b) => b.weight - a.weight);
  const merged: Bucket[] = [];
  for (const b of sorted) {
    const host = merged.find((m) => deltaE(m.lab, b.lab) < threshold);
    if (host) {
      host.weight += b.weight;
      for (const [k, v] of b.props) host.props.set(k, (host.props.get(k) ?? 0) + v);
    } else {
      merged.push(b);
    }
  }
  merged.sort((a, b) => b.weight - a.weight);

  const total = merged.reduce((n, b) => n + b.weight, 0) || 1;
  const all: SiteSwatch[] = merged.map((b) => ({
    hex: rgbToHex(b.rgb[0], b.rgb[1], b.rgb[2]),
    rgb: b.rgb,
    population: Math.round(b.weight),
    ratio: b.weight / total,
    name: colorName(b.rgb[0], b.rgb[1], b.rgb[2]),
    properties: [...b.props.entries()].sort((x, y) => y[1] - x[1]).slice(0, 4).map(([p]) => p),
    role: roleFor(b.props, b.rgb),
  }));

  return {
    primary: all.slice(0, primaryCount),
    secondary: all.slice(primaryCount, primaryCount + secondaryCount),
    all,
    total,
  };
}
