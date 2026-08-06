// Colour math: conversions, naming, contrast, perceptual distance.
// Kept dependency-free and allocation-light so it can run per-pixel.

export type RGB = [number, number, number];

export function clamp8(n: number): number {
  return n < 0 ? 0 : n > 255 ? 255 : Math.round(n);
}

export function rgbToHex(r: number, g: number, b: number): string {
  return (
    "#" +
    ((1 << 24) | (clamp8(r) << 16) | (clamp8(g) << 8) | clamp8(b))
      .toString(16)
      .slice(1)
  );
}

export function hexToRgb(hex: string): RGB {
  const h = hex.replace("#", "");
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  const n = parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// sRGB -> linear -> XYZ -> CIELAB (D65). Used for perceptual merging.
function srgbToLinear(c: number): number {
  c /= 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function rgbToLab(r: number, g: number, b: number): [number, number, number] {
  const rl = srgbToLinear(r);
  const gl = srgbToLinear(g);
  const bl = srgbToLinear(b);

  let x = (rl * 0.4124 + gl * 0.3576 + bl * 0.1805) / 0.95047;
  let y = rl * 0.2126 + gl * 0.7152 + bl * 0.0722;
  let z = (rl * 0.0193 + gl * 0.1192 + bl * 0.9505) / 1.08883;

  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  x = f(x);
  y = f(y);
  z = f(z);

  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

// CIE76 deltaE — fast and good enough for de-duping a palette.
export function deltaE(a: [number, number, number], b: [number, number, number]): number {
  const dl = a[0] - b[0];
  const da = a[1] - b[1];
  const db = a[2] - b[2];
  return Math.sqrt(dl * dl + da * da + db * db);
}

export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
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

// Relative luminance (WCAG) for choosing readable label colour on a swatch.
export function luminance(r: number, g: number, b: number): number {
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

export function readableInk(r: number, g: number, b: number): string {
  return luminance(r, g, b) > 0.36 ? "#0b0b0d" : "#ffffff";
}

// Coarse human-friendly colour name from hue/sat/lightness.
const HUE_NAMES: [number, string][] = [
  [15, "Red"], [45, "Orange"], [70, "Yellow"], [100, "Lime"],
  [160, "Green"], [200, "Teal"], [250, "Blue"], [290, "Violet"],
  [330, "Magenta"], [360, "Red"],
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
