// CSS mining: pull colours, @font-face rules, font stacks and @imports out of
// raw stylesheet text. Used by the static extractor engine and to enrich the
// browser engine's results (@font-face carries metadata computed styles don't).

import { absolute } from "./html.ts";

// ---------------------------------------------------------------- colours ----

export type RGB = [number, number, number];

export interface ColorHit {
  rgb: RGB;
  alpha: number;
  /** The declaration this colour appeared in, e.g. "background-color". */
  property: string;
  weight: number;
}

const NAMED: Record<string, RGB> = {
  black: [0, 0, 0], white: [255, 255, 255], red: [255, 0, 0], lime: [0, 255, 0],
  blue: [0, 0, 255], yellow: [255, 255, 0], cyan: [0, 255, 255], magenta: [255, 0, 255],
  silver: [192, 192, 192], gray: [128, 128, 128], grey: [128, 128, 128], maroon: [128, 0, 0],
  olive: [128, 128, 0], green: [0, 128, 0], purple: [128, 0, 128], teal: [0, 128, 128],
  navy: [0, 0, 128], orange: [255, 165, 0], gold: [255, 215, 0], pink: [255, 192, 203],
  brown: [165, 42, 42], coral: [255, 127, 80], crimson: [220, 20, 60], indigo: [75, 0, 130],
  ivory: [255, 255, 240], khaki: [240, 230, 140], lavender: [230, 230, 250],
  salmon: [250, 128, 114], tan: [210, 180, 140], tomato: [255, 99, 71], violet: [238, 130, 238],
  beige: [245, 245, 220], turquoise: [64, 224, 208], plum: [221, 160, 221],
  orchid: [218, 112, 214], skyblue: [135, 206, 235], slategray: [112, 128, 144],
  slategrey: [112, 128, 144], firebrick: [178, 34, 34], forestgreen: [34, 139, 34],
  steelblue: [70, 130, 180], royalblue: [65, 105, 225], seagreen: [46, 139, 87],
  chocolate: [210, 105, 30], darkblue: [0, 0, 139], darkred: [139, 0, 0],
  darkgreen: [0, 100, 0], darkgray: [169, 169, 169], darkgrey: [169, 169, 169],
  lightgray: [211, 211, 211], lightgrey: [211, 211, 211], whitesmoke: [245, 245, 245],
  gainsboro: [220, 220, 220], dimgray: [105, 105, 105], dimgrey: [105, 105, 105],
  midnightblue: [25, 25, 112], rebeccapurple: [102, 51, 153],
};

const clamp = (n: number, lo: number, hi: number) => (n < lo ? lo : n > hi ? hi : n);

function hslToRgb(h: number, s: number, l: number): RGB {
  h = ((h % 360) + 360) % 360;
  s = clamp(s, 0, 1);
  l = clamp(l, 0, 1);
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const seg = Math.floor(h / 60) % 6;
  const [r, g, b] = [
    [c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x],
  ][seg];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

/** Parse a single CSS colour token. Returns null for keywords we can't resolve. */
export function parseColor(token: string): { rgb: RGB; alpha: number } | null {
  const t = token.trim().toLowerCase();
  if (!t || t === "transparent" || t === "currentcolor" || t === "inherit" || t === "none") return null;

  if (t[0] === "#") {
    const h = t.slice(1);
    const expand = (s: string) => parseInt(s + s, 16);
    if (h.length === 3 || h.length === 4) {
      return {
        rgb: [expand(h[0]), expand(h[1]), expand(h[2])],
        alpha: h.length === 4 ? expand(h[3]) / 255 : 1,
      };
    }
    if (h.length === 6 || h.length === 8) {
      if (!/^[0-9a-f]+$/.test(h)) return null;
      return {
        rgb: [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)],
        alpha: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1,
      };
    }
    return null;
  }

  const fn = t.match(/^(rgba?|hsla?)\(([^)]*)\)$/);
  if (fn) {
    const parts = fn[2].split(/[\s,/]+/).filter(Boolean);
    if (parts.length < 3) return null;
    const num = (s: string, scale = 255) =>
      s.endsWith("%") ? (parseFloat(s) / 100) * scale : parseFloat(s);
    const alpha = parts[3] !== undefined ? clamp(num(parts[3], 1), 0, 1) : 1;
    if (!Number.isFinite(alpha)) return null;

    if (fn[1].startsWith("rgb")) {
      const rgb = parts.slice(0, 3).map((p) => clamp(Math.round(num(p)), 0, 255)) as RGB;
      return rgb.some((n) => !Number.isFinite(n)) ? null : { rgb, alpha };
    }
    const h = parseFloat(parts[0]);
    const s = parts[1].endsWith("%") ? parseFloat(parts[1]) / 100 : parseFloat(parts[1]);
    const l = parts[2].endsWith("%") ? parseFloat(parts[2]) / 100 : parseFloat(parts[2]);
    if (![h, s, l].every(Number.isFinite)) return null;
    return { rgb: hslToRgb(h, s, l), alpha };
  }

  const named = NAMED[t];
  return named ? { rgb: [...named] as RGB, alpha: 1 } : null;
}

/** How much a declaration tells us about the brand palette. */
export function propertyWeight(property: string): number {
  const p = property.toLowerCase();
  if (p.startsWith("--")) return 9; // design tokens are the strongest signal
  if (p === "background" || p === "background-color" || p === "background-image") return 5;
  if (p === "color") return 4;
  if (p === "fill" || p === "stroke") return 3;
  if (p.startsWith("border") || p === "outline" || p === "outline-color") return 2;
  if (p === "box-shadow" || p === "text-shadow") return 1;
  return 1;
}

/** Hex and functional notations are unambiguous — safe to match anywhere. */
const EXPLICIT_COLOR_RE = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\([^)]*\)/g;

/**
 * Bare keywords are not. `red` is a colour; the `red` inside
 * `var(--color-red-500)` or `font-family: Tan` is not. Requiring that no word
 * character or hyphen touches either side keeps us out of identifiers, and we
 * only look inside properties that could hold a colour at all.
 */
const BARE_COLOR_RE = /(?<![\w-])[a-z]{3,20}(?![\w-])/g;

const COLOR_PROPERTY_RE = /color|background|border|outline|fill|stroke|shadow|^--/;

/** Drop var() references: they point at a colour, they aren't one. */
function stripVarRefs(value: string): string {
  return value.replace(/var\(\s*--[\w-]+(?:\s*,[^()]*)?\)/g, " ");
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, " ");
}

/**
 * Remove at-rule preludes before mining declarations.
 *
 * `@supports (color: color-mix(in lab, red, red))` is a feature probe, not a
 * colour anyone chose — and Tailwind's preflight emits it hundreds of times,
 * which is enough to hand a site a bright red "brand" colour. Only the block
 * bodies are real declarations. Preludes ending in `;` (@import, @charset) have
 * no `{`, so they're left alone for the parsers that do want them.
 */
function stripAtRulePreludes(css: string): string {
  return css.replace(/@[\w-]+[^;{}]*(?=\{)/g, " ");
}

/**
 * Walk `prop: value;` pairs and collect every colour, tagged with its property.
 * Deliberately not a full parser — declaration granularity is all we need and
 * it stays fast on the megabyte-sized bundles real sites ship.
 */
export function collectColors(css: string): ColorHit[] {
  const out: ColorHit[] = [];
  const text = stripAtRulePreludes(stripComments(css));
  const DECL_RE = /(--[\w-]+|[a-zA-Z-]+)\s*:\s*([^;{}]+)/g;

  for (const m of text.matchAll(DECL_RE)) {
    const property = m[1].toLowerCase();
    const value = m[2];
    if (!/[#(]|[a-z]{3}/i.test(value)) continue;
    const weight = propertyWeight(property);

    const push = (tok: string) => {
      const c = parseColor(tok);
      if (!c || c.alpha < 0.06) return;
      out.push({ rgb: c.rgb, alpha: c.alpha, property, weight });
    };

    for (const tok of value.match(EXPLICIT_COLOR_RE) ?? []) push(tok);

    if (COLOR_PROPERTY_RE.test(property)) {
      for (const tok of stripVarRefs(value).match(BARE_COLOR_RE) ?? []) push(tok);
    }
  }
  return out;
}

// ------------------------------------------------------------------ fonts ----

export interface FontFaceSrc {
  url: string;
  format: string | null;
}

export interface FontFaceRule {
  family: string;
  weight: string;
  style: string;
  stretch: string | null;
  display: string | null;
  unicodeRange: string | null;
  src: FontFaceSrc[];
}

const FORMAT_BY_EXT: Record<string, string> = {
  woff2: "woff2", woff: "woff", ttf: "truetype", otf: "opentype",
  eot: "embedded-opentype", svg: "svg",
};

export function formatFromUrl(url: string): string | null {
  try {
    const ext = new URL(url).pathname.split(".").pop()?.toLowerCase() ?? "";
    return FORMAT_BY_EXT[ext] ?? null;
  } catch {
    return null;
  }
}

function unquote(s: string): string {
  const t = s.trim();
  return /^["'].*["']$/.test(t) ? t.slice(1, -1) : t;
}

/** Parse every @font-face block in a stylesheet. */
export function collectFontFaces(css: string, base: string): FontFaceRule[] {
  const out: FontFaceRule[] = [];
  const text = stripComments(css);
  for (const m of text.matchAll(/@font-face\s*\{([^}]*)\}/gi)) {
    const body = m[1];
    const decl = (name: string): string | null => {
      const d = body.match(new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`, "i"));
      return d ? d[1].trim() : null;
    };
    const family = unquote(decl("font-family") ?? "");
    if (!family) continue;

    const srcRaw = decl("src") ?? "";
    const src: FontFaceSrc[] = [];
    // Each src entry is `url(...) format("woff2")`, comma separated.
    for (const part of srcRaw.split(/,(?![^(]*\))/)) {
      const urlM = part.match(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)/i);
      if (!urlM) continue;
      const abs = absolute(base, urlM[1] ?? urlM[2] ?? urlM[3] ?? "");
      if (!abs) continue;
      const fmtM = part.match(/format\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)/i);
      const fmt = (fmtM?.[1] ?? fmtM?.[2] ?? fmtM?.[3] ?? "").toLowerCase() || formatFromUrl(abs);
      src.push({ url: abs, format: fmt || null });
    }
    if (!src.length) continue;

    out.push({
      family,
      weight: decl("font-weight") ?? "400",
      style: decl("font-style") ?? "normal",
      stretch: decl("font-stretch"),
      display: decl("font-display"),
      unicodeRange: decl("unicode-range"),
      src,
    });
  }
  return out;
}

/** font-family stacks used in normal rules, with an occurrence count. */
export function collectFontStacks(css: string): Map<string, number> {
  const counts = new Map<string, number>();
  const text = stripComments(css).replace(/@font-face\s*\{[^}]*\}/gi, " ");
  for (const m of text.matchAll(/(?:^|[;{])\s*font-family\s*:\s*([^;{}]+)/gi)) {
    const stack = m[1].trim().replace(/\s+/g, " ").replace(/!important$/i, "").trim();
    if (!stack || stack.startsWith("var(")) continue;
    counts.set(stack, (counts.get(stack) ?? 0) + 1);
  }
  // `font: 500 16px/1.4 Inter, sans-serif` shorthand.
  for (const m of text.matchAll(/(?:^|[;{])\s*font\s*:\s*[^;{}]*?\d[^;{}]*?\s+([A-Za-z"'][^;{}]+)/gi)) {
    const stack = m[1].trim().replace(/\s+/g, " ");
    if (stack.length < 2 || stack.length > 160) continue;
    counts.set(stack, (counts.get(stack) ?? 0) + 1);
  }
  return counts;
}

/** @import targets so we can follow one level of indirection. */
export function collectImports(css: string, base: string): string[] {
  const out: string[] = [];
  for (const m of stripComments(css).matchAll(/@import\s+(?:url\(\s*)?(?:"([^"]*)"|'([^']*)'|([^)\s;]+))/gi)) {
    const abs = absolute(base, m[1] ?? m[2] ?? m[3] ?? "");
    if (abs) out.push(abs);
  }
  return out;
}

/** First real (non-generic) family name in a stack. */
export function primaryFamily(stack: string): string | null {
  const generic = new Set([
    "serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui",
    "ui-serif", "ui-sans-serif", "ui-monospace", "ui-rounded", "inherit", "initial",
    "unset", "emoji", "math", "fangsong", "-apple-system", "blinkmacsystemfont",
  ]);
  for (const raw of stack.split(",")) {
    const name = unquote(raw).trim();
    if (!name || generic.has(name.toLowerCase())) continue;
    return name;
  }
  return null;
}
