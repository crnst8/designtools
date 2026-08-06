// Site extractor: give it a URL, get back the site's colour palette and its
// actual font files.
//
// Two engines:
//   browser — loads the page in headless Chrome, watches the network for font
//             requests and weights colours by rendered area. Accurate, ~3-8s.
//   static  — fetches the HTML + stylesheets and mines them as text. No browser
//             needed, ~1s, but blind to anything JS injects.
// The browser engine automatically falls back to static if Chrome isn't usable.

import type { FastifyInstance } from "fastify";
import { assertSafeUrl, fetchText, fetchBytes, pooled, ASSET_HEADERS } from "../lib/http.ts";
import {
  stylesheetLinks, inlineStyles, fontPreloads, pageTitle, scanTags,
} from "../lib/html.ts";
import {
  collectColors, collectFontFaces, collectFontStacks, collectImports, parseColor,
  primaryFamily, formatFromUrl, type FontFaceRule, type RGB,
} from "../lib/css.ts";
import { buildSitePalette, type Observation, type SiteSwatch } from "../lib/palette.ts";
import { browserAvailable, browserError, deepScan } from "../lib/browser.ts";
import { filenameFor } from "./assets.ts";

export type Engine = "browser" | "static";

export interface FontAsset {
  family: string;
  weight: string;
  style: string;
  format: string | null;
  url: string;
  filename: string;
  bytes: number;
  /** How we found it — network capture is the strongest evidence. */
  source: "network" | "@font-face" | "preload";
  unicodeRange: string | null;
  display: string | null;
}

export interface FamilyUse {
  stack: string;
  primary: string | null;
  /** Relative share of rendered text (browser engine) or of declarations (static). */
  usage: number;
  sample: string;
  maxSize: number;
  role: "display" | "body" | "mono" | "other";
}

export interface SiteExtraction {
  engine: Engine;
  url: string;
  finalUrl: string;
  title: string | null;
  screenshot: string | null;
  primary: SiteSwatch[];
  secondary: SiteSwatch[];
  all: SiteSwatch[];
  tokens: { name: string; value: string; hex: string }[];
  fonts: FontAsset[];
  families: FamilyUse[];
  stylesheets: string[];
  warnings: string[];
  tookMs: number;
}

const MONO_HINT = /\bmono|code|consol|courier|menlo/i;

/** Share of the rendered-colour total that declared tokens / raw CSS may contribute. */
const TOKEN_SHARE = 0.18;
const CSS_SHARE = 0.1;

/**
 * Renormalise a group of observations so their weights sum to `target`, keeping
 * their relative proportions. Lets us blend evidence from sources with wildly
 * different natural scales (rendered pixels vs. stylesheet occurrences).
 */
function scaleToShare(obs: Observation[], target: number): Observation[] {
  const sum = obs.reduce((n, o) => n + o.weight, 0);
  if (sum <= 0 || target <= 0) return [];
  const k = target / sum;
  return obs.map((o) => ({ ...o, weight: o.weight * k }));
}

function roleForFamily(stack: string, maxSize: number, rank: number): FamilyUse["role"] {
  if (MONO_HINT.test(stack)) return "mono";
  if (maxSize >= 28) return "display";
  return rank === 0 ? "body" : "other";
}

const WEIGHT_WORDS: [RegExp, string][] = [
  [/thin|hairline/i, "100"], [/extra-?light|ultra-?light/i, "200"], [/light/i, "300"],
  [/regular|normal|book|roman/i, "400"], [/medium/i, "500"],
  [/semi-?bold|demi-?bold/i, "600"], [/extra-?bold|ultra-?bold/i, "800"],
  [/black|heavy/i, "900"], [/bold/i, "700"],
];

/** Filename stems that name a file, not a typeface. */
const GENERIC_STEMS = new Set([
  "font", "fonts", "webfont", "webfonts", "regular", "normal", "italic", "bold",
  "text", "body", "icons", "icon", "index", "main", "app", "style", "styles",
]);

/**
 * Reject opaque CDN filenames instead of turning them into fake family names.
 * `UcCo3FwrK3iLTcviYwYZ8UA3` is a cache key, and "Uc Co3 Fwr K3i LTcvi" is a
 * worse answer than admitting we don't know.
 */
function looksOpaque(stem: string): boolean {
  const hasDigit = /\d/.test(stem);
  const mixedCase = /[a-z]/.test(stem) && /[A-Z]/.test(stem.slice(1));
  if (hasDigit && mixedCase) return true;
  if (/^[0-9a-f]{8,}$/i.test(stem)) return true;
  const vowels = (stem.match(/[aeiouy]/gi) ?? []).length;
  return vowels / stem.length < 0.2;
}

/** `SourceCodePro-Medium.f5ba3e6a.woff2` → `Source Code Pro`. */
export function familyFromFilename(filename: string): string | null {
  let stem = filename.replace(/\.(woff2?|ttf|otf|eot)$/i, "");
  stem = stem.replace(/\.[0-9a-f]{6,}$/i, ""); // content hash
  stem = stem.replace(/[-_](latin|greek|cyrillic|vietnamese|ext|subset)[\w-]*$/i, "");
  stem = stem.split(/[-_]/)[0];
  if (!stem || stem.length < 3) return null;
  if (GENERIC_STEMS.has(stem.toLowerCase())) return null;
  if (looksOpaque(stem)) return null;
  // Split camelCase / PascalCase into words.
  const words = stem.replace(/([a-z0-9])([A-Z])/g, "$1 $2").trim();
  return words.length > 40 ? null : words;
}

/**
 * Prefer the URL path over the filename: font CDNs put the real family in a path
 * segment and a cache key in the filename. Google's is `/s/<family>/v20/<hash>`,
 * and Adobe/Typekit and Bunny follow the same shape.
 */
export function familyFromUrl(url: string, filename: string): string | null {
  try {
    const { hostname, pathname } = new URL(url);
    const segments = pathname.split("/").filter(Boolean);
    if (/(^|\.)(gstatic|bunny\.net|fonts\.bunny\.net)/.test(hostname) || segments[0] === "s") {
      const i = segments.indexOf("s");
      const candidate = i >= 0 ? segments[i + 1] : undefined;
      if (candidate && candidate.length >= 3 && !looksOpaque(candidate)) {
        // `notosanssc` stays as-is; hyphenated names get their words back.
        return candidate.replace(/[-_]+/g, " ").trim();
      }
    }
  } catch {
    /* fall through to the filename heuristic */
  }
  return familyFromFilename(filename);
}

export function weightFromFilename(filename: string): string | null {
  for (const [re, w] of WEIGHT_WORDS) if (re.test(filename)) return w;
  const n = filename.match(/[-_](100|200|300|400|500|600|700|800|900)\b/);
  return n ? n[1] : null;
}

/** Fetch a stylesheet plus one level of @import, de-duplicated. */
async function fetchSheets(urls: string[], budget = 20): Promise<{ url: string; text: string }[]> {
  const seen = new Set<string>();
  const out: { url: string; text: string }[] = [];

  const grab = async (list: string[], depth: number): Promise<string[]> => {
    const next: string[] = [];
    await pooled(list.slice(0, budget), 6, async (u) => {
      if (seen.has(u) || out.length >= budget) return;
      seen.add(u);
      try {
        const safe = await assertSafeUrl(u);
        const r = await fetchText(safe.toString(), 15_000);
        if (r.status >= 400) return;
        out.push({ url: r.url, text: r.text });
        if (depth > 0) next.push(...collectImports(r.text, r.url));
      } catch {
        /* skip unreachable sheets */
      }
    });
    return next;
  };

  const imports = await grab(urls, 1);
  if (imports.length) await grab(imports, 0);
  return out;
}

/** Index @font-face rules by the URLs they reference, for enriching network hits. */
function indexFaces(rules: FontFaceRule[]): Map<string, { rule: FontFaceRule; format: string | null }> {
  const byUrl = new Map<string, { rule: FontFaceRule; format: string | null }>();
  for (const rule of rules) {
    for (const src of rule.src) {
      if (!byUrl.has(src.url)) byUrl.set(src.url, { rule, format: src.format });
    }
  }
  return byUrl;
}

function dedupeFonts(fonts: FontAsset[]): FontAsset[] {
  const byUrl = new Map<string, FontAsset>();
  const rank = { network: 3, "@font-face": 2, preload: 1 } as const;
  for (const f of fonts) {
    const prev = byUrl.get(f.url);
    if (!prev) {
      byUrl.set(f.url, f);
      continue;
    }
    // Keep the richer record: prefer a known family and stronger evidence.
    const better =
      (f.family && !prev.family) ||
      (rank[f.source] > rank[prev.source] && (f.family || !prev.family));
    if (better) byUrl.set(f.url, { ...prev, ...f, bytes: Math.max(prev.bytes, f.bytes) });
    else if (f.bytes > prev.bytes) byUrl.set(f.url, { ...prev, bytes: f.bytes });
  }
  return [...byUrl.values()].sort(
    (a, b) => a.family.localeCompare(b.family) || Number(a.weight) - Number(b.weight)
  );
}

/** Fill in byte sizes the network capture didn't report. */
async function sizeFonts(fonts: FontAsset[]): Promise<FontAsset[]> {
  const need = fonts.filter((f) => !f.bytes);
  await pooled(need, 6, async (f) => {
    try {
      const safe = await assertSafeUrl(f.url);
      const r = await fetchBytes(safe.toString(), {
        headers: { ...ASSET_HEADERS, referer: safe.origin + "/" },
        timeout: 15_000,
        maxBytes: 12 * 1024 * 1024,
      });
      if (r.status < 400) f.bytes = r.body.length;
    } catch {
      /* leave at 0 — the UI just shows a dash */
    }
  });
  return fonts;
}

// ------------------------------------------------------------ static engine ----

async function staticExtract(pageUrl: string): Promise<Omit<SiteExtraction, "engine" | "tookMs">> {
  const warnings: string[] = [];
  const r = await fetchText(pageUrl);
  if (r.status >= 400) throw new Error(`Page returned ${r.status}`);
  const html = r.text;
  const finalUrl = r.url;

  const sheetRefs = stylesheetLinks(html, finalUrl);
  const sheets = await fetchSheets(sheetRefs.map((s) => s.url));
  if (sheetRefs.length && !sheets.length) warnings.push("No stylesheets could be fetched.");

  const blocks: { url: string; text: string }[] = [
    ...inlineStyles(html).map((text) => ({ url: finalUrl, text })),
    ...sheets,
  ];

  const observations: Observation[] = [];
  const faces: FontFaceRule[] = [];
  const stacks = new Map<string, number>();

  for (const b of blocks) {
    for (const hit of collectColors(b.text)) {
      observations.push({ rgb: hit.rgb, weight: hit.weight * hit.alpha, property: hit.property });
    }
    faces.push(...collectFontFaces(b.text, b.url));
    for (const [stack, n] of collectFontStacks(b.text)) {
      stacks.set(stack, (stacks.get(stack) ?? 0) + n);
    }
  }

  // style="..." attributes are hand-authored, so they're high-signal.
  for (const tag of scanTags(html)) {
    if (!tag.attrs.style) continue;
    for (const hit of collectColors(tag.attrs.style)) {
      observations.push({ rgb: hit.rgb, weight: hit.weight * hit.alpha * 2, property: hit.property });
    }
  }

  const palette = buildSitePalette(observations);

  const tokens: SiteExtraction["tokens"] = [];
  for (const b of blocks) {
    for (const m of b.text.matchAll(/(--[\w-]+)\s*:\s*([^;{}]+)/g)) {
      const parsed = parseColor(m[2].trim());
      if (!parsed) continue;
      const hex = "#" + parsed.rgb.map((n) => n.toString(16).padStart(2, "0")).join("");
      if (!tokens.some((t) => t.name === m[1])) {
        tokens.push({ name: m[1], value: m[2].trim().slice(0, 60), hex });
      }
    }
  }

  const fonts: FontAsset[] = [];
  for (const rule of faces) {
    for (const src of rule.src) {
      fonts.push({
        family: rule.family,
        weight: rule.weight,
        style: rule.style,
        format: src.format ?? formatFromUrl(src.url),
        url: src.url,
        filename: filenameFor(src.url),
        bytes: 0,
        source: "@font-face",
        unicodeRange: rule.unicodeRange,
        display: rule.display,
      });
    }
  }
  for (const u of fontPreloads(html, finalUrl)) {
    fonts.push({
      family: "", weight: "", style: "", format: formatFromUrl(u),
      url: u, filename: filenameFor(u), bytes: 0, source: "preload",
      unicodeRange: null, display: null,
    });
  }

  const totalStack = [...stacks.values()].reduce((a, b) => a + b, 0) || 1;
  const families: FamilyUse[] = [...stacks.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([stack, n], i) => ({
      stack,
      primary: primaryFamily(stack),
      usage: n / totalStack,
      sample: "",
      maxSize: 0,
      role: roleForFamily(stack, 0, i),
    }));

  return {
    url: pageUrl,
    finalUrl,
    title: pageTitle(html),
    screenshot: null,
    primary: palette.primary,
    secondary: palette.secondary,
    all: palette.all,
    tokens: tokens.slice(0, 60),
    fonts: dedupeFonts(fonts),
    families,
    stylesheets: sheets.map((s) => s.url),
    warnings,
  };
}

// ----------------------------------------------------------- browser engine ----

async function browserExtract(
  pageUrl: string,
  opts: { screenshot: boolean; width: number }
): Promise<Omit<SiteExtraction, "engine" | "tookMs">> {
  const warnings: string[] = [];
  const scan = await deepScan(pageUrl, { screenshot: opts.screenshot, width: opts.width });

  // Rendered area is the weight. Scale down so populations stay human-readable.
  const observations: Observation[] = scan.colors.map((c) => ({
    rgb: c.rgb,
    weight: Math.max(c.area / 1000, 0.001),
    property: c.property,
  }));

  const renderedTotal = observations.reduce((n, o) => n + o.weight, 0) || 1;

  // Design tokens have no rendered area, but they're the clearest statement of
  // intent a site makes. They get a fixed *share* of the total, split between
  // them — a design system with 700 tokens must not outvote the actual page.
  const tokens: SiteExtraction["tokens"] = [];
  const tokenObs: Observation[] = [];
  for (const t of scan.tokens) {
    const parsed = parseColor(t.value);
    if (!parsed || parsed.alpha < 0.06) continue;
    const hex = "#" + parsed.rgb.map((n) => n.toString(16).padStart(2, "0")).join("");
    tokens.push({ name: t.name, value: t.value.slice(0, 60), hex });
    tokenObs.push({ rgb: parsed.rgb as RGB, weight: parsed.alpha, property: t.name });
  }
  observations.push(...scaleToShare(tokenObs, renderedTotal * TOKEN_SHARE));

  // Cross-origin sheets come back with empty text; refetch those server-side so
  // @font-face metadata (family/weight/unicode-range) isn't lost.
  const opaque = scan.stylesheets.filter((s) => !s.text).map((s) => s.url);
  const refetched = opaque.length ? await fetchSheets(opaque) : [];
  const allSheets = [...scan.stylesheets.filter((s) => s.text), ...refetched];

  const faces: FontFaceRule[] = [];
  for (const s of allSheets) faces.push(...collectFontFaces(s.text, s.url));
  const faceByUrl = indexFaces(faces);

  // Also mine CSS colours as a weak signal — catches brand colours used only in
  // states (hover/focus) that never render on first paint. Same fixed-share
  // treatment: a 2 MB stylesheet bundle shouldn't drown out what's on screen.
  const cssObs: Observation[] = [];
  for (const s of allSheets) {
    for (const hit of collectColors(s.text)) {
      cssObs.push({ rgb: hit.rgb, weight: hit.weight * hit.alpha, property: hit.property });
    }
  }
  observations.push(...scaleToShare(cssObs, renderedTotal * CSS_SHARE));

  const palette = buildSitePalette(observations);

  // The real prize: font files observed on the wire.
  const fonts: FontAsset[] = scan.fonts.map((n) => {
    const match = faceByUrl.get(n.url);
    return {
      family: match?.rule.family ?? "",
      weight: match?.rule.weight ?? "",
      style: match?.rule.style ?? "",
      format: match?.format ?? formatFromUrl(n.url),
      url: n.url,
      filename: filenameFor(n.url),
      bytes: n.bytes,
      source: "network" as const,
      unicodeRange: match?.rule.unicodeRange ?? null,
      display: match?.rule.display ?? null,
    };
  });

  // Declared-but-not-loaded faces still matter (a subset the page didn't need yet).
  for (const rule of faces) {
    for (const src of rule.src) {
      if (fonts.some((f) => f.url === src.url)) continue;
      fonts.push({
        family: rule.family,
        weight: rule.weight,
        style: rule.style,
        format: src.format ?? formatFromUrl(src.url),
        url: src.url,
        filename: filenameFor(src.url),
        bytes: 0,
        source: "@font-face",
        unicodeRange: rule.unicodeRange,
        display: rule.display,
      });
    }
  }

  // Anything still unnamed: infer from the filename, then confirm against the
  // families the page actually loaded. Guessing from `document.fonts` alone would
  // happily label every unknown file with the first face it found.
  const loadedNames = scan.loadedFaces.filter((lf) => lf.status === "loaded").map((lf) => lf.family);
  for (const f of fonts) {
    if (f.family) continue;
    const stem = familyFromUrl(f.url, f.filename);
    if (!stem) continue;
    // Prefer the page's own spelling ("Inter Tight" over the URL's "intertight").
    const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
    const confirmed = loadedNames.find((n) => norm(n) === norm(stem) || norm(stem).startsWith(norm(n)));
    f.family = confirmed ?? stem;
    if (!f.weight) f.weight = weightFromFilename(f.filename) ?? "";
    if (!f.style) f.style = /italic|oblique/i.test(f.filename) ? "italic" : "";
  }

  const areaTotal = scan.families.reduce((n, f) => n + f.area, 0) || 1;
  const families: FamilyUse[] = scan.families
    .sort((a, b) => b.area - a.area)
    .slice(0, 12)
    .map((f, i) => ({
      stack: f.stack,
      primary: primaryFamily(f.stack),
      usage: f.area / areaTotal,
      sample: f.sample,
      maxSize: f.maxSize,
      role: roleForFamily(f.stack, f.maxSize, i),
    }));

  if (!fonts.length) warnings.push("No webfonts detected — the site may use system fonts only.");

  return {
    url: pageUrl,
    finalUrl: scan.finalUrl,
    title: scan.title,
    screenshot: scan.screenshot,
    primary: palette.primary,
    secondary: palette.secondary,
    all: palette.all,
    tokens: tokens.slice(0, 60),
    fonts: dedupeFonts(fonts),
    families,
    stylesheets: allSheets.map((s) => s.url),
    warnings,
  };
}

// ------------------------------------------------------------------ routes ----

export default async function extractRoutes(app: FastifyInstance) {
  app.get("/api/extract/capabilities", async () => ({
    browser: await browserAvailable(),
    reason: browserError(),
  }));

  app.post("/api/extract/site", async (req, reply) => {
    const body = (req.body ?? {}) as {
      url?: string;
      engine?: Engine;
      screenshot?: boolean;
      width?: number;
    };
    if (!body.url || typeof body.url !== "string") {
      return reply.code(400).send({ error: "url is required" });
    }

    let target: URL;
    try {
      target = await assertSafeUrl(body.url);
    } catch (e) {
      return reply.code(400).send({ error: e instanceof Error ? e.message : "bad url" });
    }

    const started = Date.now();
    const wanted: Engine = body.engine === "static" ? "static" : "browser";
    const width = Math.min(Math.max(Number(body.width) || 1440, 360), 2560);

    let engine: Engine = wanted;
    let result: Omit<SiteExtraction, "engine" | "tookMs">;

    try {
      if (wanted === "browser" && (await browserAvailable())) {
        result = await browserExtract(target.toString(), {
          screenshot: body.screenshot !== false,
          width,
        });
      } else {
        engine = "static";
        result = await staticExtract(target.toString());
        if (wanted === "browser") {
          result.warnings.push(
            `Headless Chrome unavailable (${browserError() ?? "unknown"}) — used the static engine.`
          );
        }
      }
    } catch (e) {
      // A browser failure (timeout, bot wall) shouldn't lose the whole scan.
      if (engine === "browser") {
        try {
          result = await staticExtract(target.toString());
          engine = "static";
          result.warnings.push(
            `Browser scan failed (${e instanceof Error ? e.message : e}) — fell back to the static engine.`
          );
        } catch (e2) {
          return reply.code(502).send({ error: e2 instanceof Error ? e2.message : "extraction failed" });
        }
      } else {
        return reply.code(502).send({ error: e instanceof Error ? e.message : "extraction failed" });
      }
    }

    await sizeFonts(result.fonts);
    return { ...result, engine, tookMs: Date.now() - started } satisfies SiteExtraction;
  });
}
