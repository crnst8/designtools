// Headless-Chrome engine for the site extractor.
//
// Why a real browser: font files and stylesheets are increasingly injected by JS,
// served from CDNs behind @import chains, or swapped by a font loader. Watching the
// actual network is the only way to reliably answer "what fonts does this site load".
// It also lets us weight colours by rendered area instead of by how often they appear
// in a stylesheet, which is what a designer actually perceives.
//
// Uses the locally installed Chrome via playwright-core (no browser download).

import type { Browser, Page } from "playwright-core";
import { UA } from "./http.ts";

const FONT_EXT_RE = /\.(woff2?|ttf|otf|eot)(\?|$)/i;
const FONT_MIME_RE = /font|application\/(x-)?(woff|font)/i;

export interface NetworkAsset {
  url: string;
  contentType: string;
  bytes: number;
  status: number;
}

export interface ComputedColor {
  rgb: [number, number, number];
  property: string;
  /** Rendered area in CSS pixels — the weight. */
  area: number;
}

export interface UsedFamily {
  stack: string;
  primary: string | null;
  /** Total rendered text area using this stack. */
  area: number;
  /** A representative sample of text set in it. */
  sample: string;
  /** Largest font-size seen, so headline faces sort above body faces. */
  maxSize: number;
}

export interface CssToken {
  name: string;
  value: string;
}

export interface DeepScan {
  finalUrl: string;
  title: string | null;
  colors: ComputedColor[];
  /** :root custom properties — the site's declared design tokens. */
  tokens: CssToken[];
  families: UsedFamily[];
  fonts: NetworkAsset[];
  stylesheets: { url: string; text: string }[];
  loadedFaces: { family: string; weight: string; style: string; status: string }[];
  screenshot: string | null; // data URL
  viewport: { width: number; height: number };
}

let cached: Browser | null = null;
let unavailableReason: string | null = null;

async function launch(): Promise<Browser> {
  if (cached?.isConnected()) return cached;
  const { chromium } = await import("playwright-core");
  // `channel: chrome` uses the system install; fall back to a bundled build if the
  // user has run `npx playwright install chromium`.
  try {
    cached = await chromium.launch({ channel: "chrome", headless: true });
  } catch {
    cached = await chromium.launch({ headless: true });
  }
  return cached;
}

export async function browserAvailable(): Promise<boolean> {
  if (unavailableReason) return false;
  try {
    await launch();
    return true;
  } catch (err) {
    unavailableReason = err instanceof Error ? err.message : String(err);
    return false;
  }
}

export function browserError(): string | null {
  return unavailableReason;
}

export async function closeBrowser(): Promise<void> {
  if (cached) {
    await cached.close().catch(() => {});
    cached = null;
  }
}

/** Everything that runs inside the page. Kept in one place so it's readable. */
const PAGE_PROBE = `(() => {
  const colors = [];
  const families = new Map();
  const RGB_RE = /^rgba?\\((\\d+)[,\\s]+(\\d+)[,\\s]+(\\d+)(?:[,\\s/]+([\\d.]+))?\\)$/;

  const parse = (v) => {
    const m = RGB_RE.exec(v || "");
    if (!m) return null;
    const a = m[4] === undefined ? 1 : parseFloat(m[4]);
    if (!(a > 0.06)) return null;
    return [+m[1], +m[2], +m[3]];
  };

  const els = document.querySelectorAll("body *, body");
  for (const el of els) {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity) < 0.05) continue;

    const area = Math.min(r.width, 4000) * Math.min(r.height, 8000);
    if (area < 4) continue;

    // Backgrounds carry the page's ground colour; weight by full area.
    const bg = parse(cs.backgroundColor);
    if (bg) colors.push({ rgb: bg, property: "background-color", area });

    // Gradients and other image layers.
    const bgImg = cs.backgroundImage;
    if (bgImg && bgImg !== "none" && bgImg.includes("gradient")) {
      for (const m of bgImg.matchAll(/rgba?\\([^)]*\\)/g)) {
        const c = parse(m[0]);
        if (c) colors.push({ rgb: c, property: "background-image", area: area * 0.6 });
      }
    }

    // Text: weight by the ink area, not the box, so a huge empty div with dark
    // text colour doesn't outrank the actual copy.
    const ownText = Array.from(el.childNodes)
      .filter((n) => n.nodeType === 3)
      .map((n) => n.nodeValue.trim())
      .join(" ")
      .replace(/\\s+/g, " ");
    if (ownText) {
      const fg = parse(cs.color);
      const size = parseFloat(cs.fontSize) || 16;
      const inkArea = Math.min(ownText.length, 400) * size * size * 0.35;
      if (fg) colors.push({ rgb: fg, property: "color", area: inkArea });

      const stack = cs.fontFamily;
      if (stack) {
        const cur = families.get(stack) || { stack, area: 0, sample: "", maxSize: 0 };
        cur.area += inkArea;
        cur.maxSize = Math.max(cur.maxSize, size);
        if (ownText.length > cur.sample.length && cur.sample.length < 60) {
          cur.sample = ownText.slice(0, 90);
        }
        families.set(stack, cur);
      }
    }

    // Borders only count where one is actually drawn.
    for (const side of ["Top", "Right", "Bottom", "Left"]) {
      const w = parseFloat(cs["border" + side + "Width"]);
      if (!(w > 0) || cs["border" + side + "Style"] === "none") continue;
      const c = parse(cs["border" + side + "Color"]);
      if (c) colors.push({ rgb: c, property: "border-color", area: (side === "Top" || side === "Bottom" ? r.width : r.height) * w * 2 });
    }

    if (el instanceof SVGElement || el.tagName === "svg") {
      for (const prop of ["fill", "stroke"]) {
        const c = parse(cs[prop]);
        if (c) colors.push({ rgb: c, property: prop, area: area * 0.5 });
      }
    }
  }

  // CSS custom properties on :root — the site's declared design tokens.
  const rootStyle = getComputedStyle(document.documentElement);
  const tokens = [];
  for (let i = 0; i < rootStyle.length; i++) {
    const name = rootStyle[i];
    if (!name.startsWith("--")) continue;
    const val = rootStyle.getPropertyValue(name).trim();
    tokens.push({ name, value: val });
  }

  const loadedFaces = [];
  try {
    document.fonts.forEach((f) => {
      loadedFaces.push({ family: f.family.replace(/^["']|["']$/g, ""), weight: f.weight, style: f.style, status: f.status });
    });
  } catch (_) {}

  // Same-origin stylesheet text, for @font-face metadata the network can't give us.
  const sheets = [];
  for (const s of document.styleSheets) {
    try {
      const text = Array.from(s.cssRules).map((r) => r.cssText).join("\\n");
      if (text) sheets.push({ url: s.href || location.href, text: text.slice(0, 600000) });
    } catch (_) { if (s.href) sheets.push({ url: s.href, text: "" }); }
  }

  return {
    colors,
    families: Array.from(families.values()),
    tokens,
    loadedFaces,
    sheets,
    title: document.title || null,
  };
})()`;

/** Nudge lazy-loaded content into requesting, then return to the top for the shot. */
const SCROLL_PASS = `(async () => {
  const step = window.innerHeight * 0.9;
  const limit = Math.min(document.body.scrollHeight, step * 6);
  for (let y = 0; y < limit; y += step) {
    window.scrollTo(0, y);
    await new Promise((r) => setTimeout(r, 120));
  }
  window.scrollTo(0, 0);
})()`;

const FONTS_READY = `document.fonts && document.fonts.ready`;

/* ------------------------------------------------------------------ shots ----
   Moodboard capture. Separate from deepScan: that one wants a viewport-sized
   frame and computed styles, this one wants the whole page as a picture plus
   just enough analysis (thumbnail, colour buckets) to render a board grid
   without ever reading the original off disk. */

/**
 * Downscale an image and bucket its colours, run inside about:blank.
 *
 * Chrome is already here and is the only image decoder in the stack, so it does
 * double duty as a thumbnailer. Buckets are a 32-level grid per channel counted
 * with running sums, so each bucket reports its true average colour and a real
 * pixel population — `palette.ts buildSitePalette` merges them from there.
 * `__SRC__` is replaced with a JSON string literal of the screenshot data URL.
 */
const ANALYSE_IMAGE = `(async () => {
  const src = __SRC__;
  const img = new Image();
  await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error("decode failed")); img.src = src; });
  const nw = img.naturalWidth, nh = img.naturalHeight;
  if (!nw || !nh) throw new Error("decode failed");

  const draw = (maxDim) => {
    const s = Math.min(1, maxDim / Math.max(nw, nh));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(nw * s));
    c.height = Math.max(1, Math.round(nh * s));
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return { canvas: c, ctx };
  };

  const thumb = draw(__THUMB__).canvas.toDataURL("image/jpeg", 0.72);

  const small = draw(140);
  const px = small.ctx.getImageData(0, 0, small.canvas.width, small.canvas.height).data;
  const buckets = new Map();
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] < 128) continue;
    const key = ((px[i] >> 3) << 10) | ((px[i + 1] >> 3) << 5) | (px[i + 2] >> 3);
    let b = buckets.get(key);
    if (!b) { b = [0, 0, 0, 0]; buckets.set(key, b); }
    b[0] += px[i]; b[1] += px[i + 1]; b[2] += px[i + 2]; b[3]++;
  }
  const colors = [...buckets.values()]
    .sort((a, b) => b[3] - a[3])
    .slice(0, 320)
    .map((b) => [Math.round(b[0] / b[3]), Math.round(b[1] / b[3]), Math.round(b[2] / b[3]), b[3]]);

  return { thumb, colors, width: nw, height: nh };
})()`;

export interface ImageAnalysis {
  thumb: string;
  /** [r, g, b, pixelCount] per bucket, heaviest first. */
  colors: [number, number, number, number][];
  width: number;
  height: number;
}

/** Thumbnail + colour buckets for arbitrary image bytes. Throws if Chrome is absent. */
export async function analyseImage(
  data: Buffer,
  mime: string,
  thumbMax = 520
): Promise<ImageAnalysis> {
  const src = `data:${mime};base64,${data.toString("base64")}`;
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 800, height: 600 } });
  try {
    const page = await ctx.newPage();
    const script = ANALYSE_IMAGE.replace("__SRC__", JSON.stringify(src)).replace(
      "__THUMB__",
      String(thumbMax)
    );
    return (await page.evaluate(script as any)) as ImageAnalysis;
  } finally {
    await ctx.close().catch(() => {});
  }
}

/** Tallest frame we will capture, in CSS pixels. */
const MAX_SHOT_HEIGHT = 12_000;

export interface ShotOptions {
  width?: number;
  height?: number;
  timeout?: number;
  /** Whole scrollable page (the default) rather than just the first fold. */
  fullPage?: boolean;
}

export interface Shot extends ImageAnalysis {
  finalUrl: string;
  title: string | null;
  /** JPEG bytes of the capture itself. */
  data: Buffer;
  mime: string;
}

/** Load a URL and bring back a full-page JPEG plus everything a board card needs. */
export async function captureShot(url: string, opts: ShotOptions = {}): Promise<Shot> {
  const width = opts.width ?? 1440;
  const height = opts.height ?? 900;
  const browser = await launch();
  const ctx = await browser.newContext({
    userAgent: UA,
    viewport: { width, height },
    deviceScaleFactor: 1,
    locale: "en-US",
  });

  let page: Page | null = null;
  try {
    page = await ctx.newPage();
    const timeout = opts.timeout ?? 30_000;
    await page.goto(url, { waitUntil: "domcontentloaded", timeout });
    await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
    // Lazy-loaded hero art is exactly what a moodboard is after, so always scroll.
    await page.evaluate(SCROLL_PASS as any).catch(() => {});
    await page.waitForLoadState("networkidle", { timeout: 4000 }).catch(() => {});
    await page.evaluate(FONTS_READY as any).catch(() => {});

    const title = (await page.title().catch(() => null)) || null;
    const finalUrl = page.url();

    // An infinite-scroll page reports a 40,000px body; that is a 30 MB JPEG and
    // past Chrome's own texture limit. Always clip, using the page height only
    // as far as MAX_SHOT_HEIGHT.
    const pageHeight = opts.fullPage === false
      ? height
      : ((await page
          .evaluate(`Math.max(document.body.scrollHeight, document.documentElement.scrollHeight)` as any)
          .catch(() => height)) as number);
    const clipHeight = Math.min(Math.max(pageHeight || height, height), MAX_SHOT_HEIGHT);

    const data = Buffer.from(
      await page.screenshot({
        type: "jpeg",
        quality: 80,
        clip: { x: 0, y: 0, width, height: clipHeight },
      })
    );

    const analysis = await analyseImage(data, "image/jpeg");
    return { ...analysis, finalUrl, title, data, mime: "image/jpeg" };
  } finally {
    await page?.close().catch(() => {});
    await ctx.close().catch(() => {});
  }
}

export interface DeepScanOptions {
  width?: number;
  height?: number;
  timeout?: number;
  screenshot?: boolean;
  /** Scroll the page so lazy-loaded fonts/images actually request. */
  scroll?: boolean;
}

export async function deepScan(url: string, opts: DeepScanOptions = {}): Promise<DeepScan> {
  const width = opts.width ?? 1440;
  const height = opts.height ?? 900;
  const browser = await launch();
  const ctx = await browser.newContext({
    userAgent: UA,
    viewport: { width, height },
    deviceScaleFactor: 1,
    locale: "en-US",
  });

  const fonts = new Map<string, NetworkAsset>();
  const sheetUrls = new Set<string>();
  let page: Page | null = null;

  try {
    page = await ctx.newPage();

    page.on("response", (res) => {
      const u = res.url();
      const ct = (res.headers()["content-type"] ?? "").split(";")[0].trim().toLowerCase();
      const isFont =
        res.request().resourceType() === "font" || FONT_EXT_RE.test(u) || FONT_MIME_RE.test(ct);
      if (isFont && !u.startsWith("data:")) {
        const len = Number(res.headers()["content-length"] ?? 0);
        fonts.set(u, { url: u, contentType: ct, bytes: Number.isFinite(len) ? len : 0, status: res.status() });
      }
      if (res.request().resourceType() === "stylesheet") sheetUrls.add(u);
    });

    const timeout = opts.timeout ?? 30_000;
    await page.goto(url, { waitUntil: "domcontentloaded", timeout });
    // Let webfonts and late CSS land, but never hang on a chatty analytics socket.
    await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});

    if (opts.scroll !== false) {
      await page.evaluate(SCROLL_PASS as any).catch(() => {});
      await page.waitForLoadState("networkidle", { timeout: 4000 }).catch(() => {});
    }

    await page.evaluate(FONTS_READY as any).catch(() => {});

    const probe = (await page.evaluate(PAGE_PROBE as any)) as {
      colors: ComputedColor[];
      families: { stack: string; area: number; sample: string; maxSize: number }[];
      tokens: { name: string; value: string }[];
      loadedFaces: DeepScan["loadedFaces"];
      sheets: { url: string; text: string }[];
      title: string | null;
    };

    let screenshot: string | null = null;
    if (opts.screenshot !== false) {
      const buf = await page
        .screenshot({ type: "jpeg", quality: 72, clip: { x: 0, y: 0, width, height: Math.min(height, 1200) } })
        .catch(() => null);
      if (buf) screenshot = `data:image/jpeg;base64,${Buffer.from(buf).toString("base64")}`;
    }

    // Pull any stylesheet we saw but couldn't read cross-origin, so @font-face
    // metadata is still available downstream.
    const sheets = new Map(probe.sheets.map((s) => [s.url, s]));
    for (const u of sheetUrls) if (!sheets.has(u)) sheets.set(u, { url: u, text: "" });

    return {
      finalUrl: page.url(),
      title: probe.title,
      colors: probe.colors,
      tokens: probe.tokens,
      families: probe.families.map((f) => ({ ...f, primary: null })),
      fonts: [...fonts.values()],
      stylesheets: [...sheets.values()],
      loadedFaces: probe.loadedFaces,
      screenshot,
      viewport: { width, height },
    };
  } finally {
    await page?.close().catch(() => {});
    await ctx.close().catch(() => {});
  }
}
