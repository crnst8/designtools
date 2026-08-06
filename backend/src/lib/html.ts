// Dependency-free HTML scanning. A regex tag-scanner is plenty here: we only ever
// read attributes off single tags, never reconstruct a tree.
// This is the port of the old images.py `collect_image_urls`, plus the bits the
// site extractor needs (stylesheet links, inline <style>, icons, title).

export type Tag = { name: string; attrs: Record<string, string> };

const TAG_RE = /<([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>`]+))?)*)\s*\/?>/g;
const ATTR_RE = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>`]+)))?/g;

function decodeEntities(s: string): string {
  return s
    .replace(/&(?:amp|AMP);/g, "&")
    .replace(/&(?:lt|LT);/g, "<")
    .replace(/&(?:gt|GT);/g, ">")
    .replace(/&(?:quot|QUOT);/g, '"')
    .replace(/&(?:apos|#39);/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#[xX]([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)));
}

export function scanTags(html: string): Tag[] {
  const out: Tag[] = [];
  for (const m of html.matchAll(TAG_RE)) {
    const attrs: Record<string, string> = {};
    for (const a of (m[2] ?? "").matchAll(ATTR_RE)) {
      const raw = a[2] ?? a[3] ?? a[4] ?? "";
      attrs[a[1].toLowerCase()] = decodeEntities(raw).trim();
    }
    out.push({ name: m[1].toLowerCase(), attrs });
  }
  return out;
}

/** Pull the text content of every <style> block. */
export function inlineStyles(html: string): string[] {
  return [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]);
}

export function pageTitle(html: string): string | null {
  const m = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  return m ? decodeEntities(m[1]).trim().slice(0, 200) || null : null;
}

export function absolute(base: string, href: string): string | null {
  const v = href.trim();
  if (!v || v.startsWith("data:") || v.startsWith("javascript:") || v.startsWith("#")) return null;
  try {
    return new URL(v, base).toString();
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- images ----

/** Attributes that commonly hold a real image URL (including lazy loading). */
const LAZY_ATTRS = [
  "src", "data-src", "data-original", "data-lazy-src", "data-lazy",
  "data-url", "data-hi-res-src", "data-image", "data-fallback-src", "data-echo",
];

export const IMAGE_EXT_RE = /\.(jpe?g|png|gif|webp|bmp|tiff?|svg|avif|heic|ico)(\?[^\s]*)?$/i;

/** Highest-resolution candidate in a srcset attribute. */
export function largestFromSrcset(srcset: string, base: string): string | null {
  let best: string | null = null;
  let bestScore = -1;
  for (const part of srcset.split(",")) {
    const chunk = part.trim().split(/\s+/);
    if (!chunk[0]) continue;
    const url = absolute(base, chunk[0]);
    if (!url) continue;
    let score = 1;
    if (chunk[1]) {
      const n = parseFloat(chunk[1].replace(/[wx]$/i, ""));
      if (Number.isFinite(n)) score = n;
    }
    if (score > bestScore) {
      best = url;
      bestScore = score;
    }
  }
  return best;
}

export interface Candidate {
  url: string;
  /** Where we found it — surfaced in the UI so odd results are explainable. */
  source: string;
}

/** Extract candidate full-size image URLs from a page (the images.py algorithm). */
export function collectImageUrls(html: string, base: string): Candidate[] {
  const found = new Map<string, string>();
  const add = (u: string | null, source: string) => {
    if (u && !found.has(u)) found.set(u, source);
  };

  for (const tag of scanTags(html)) {
    const a = tag.attrs;
    if (tag.name === "img") {
      for (const attr of LAZY_ATTRS) if (a[attr]) add(absolute(base, a[attr]), attr === "src" ? "img" : "lazy");
      const ss = a.srcset || a["data-srcset"];
      if (ss) add(largestFromSrcset(ss, base), "srcset");
    } else if (tag.name === "source") {
      const ss = a.srcset || a["data-srcset"];
      if (ss) add(largestFromSrcset(ss, base), "picture");
      if (a.src) add(absolute(base, a.src), "picture");
    } else if (tag.name === "a" && a.href) {
      // Gallery pattern: thumbnail links straight at the full-size file.
      const abs = absolute(base, a.href);
      if (abs && IMAGE_EXT_RE.test(new URL(abs).pathname)) add(abs, "link");
    } else if (tag.name === "meta") {
      const prop = (a.property || a.name || "").toLowerCase();
      if ((prop === "og:image" || prop === "twitter:image" || prop === "og:image:secure_url") && a.content) {
        add(absolute(base, a.content), "meta");
      }
    } else if (tag.name === "link") {
      const rel = (a.rel || "").toLowerCase();
      if (a.href && /(^|\s)(icon|apple-touch-icon|mask-icon|shortcut icon)(\s|$)/.test(rel)) {
        add(absolute(base, a.href), "icon");
      }
    } else if (tag.name === "video" && a.poster) {
      add(absolute(base, a.poster), "poster");
    }
    // Inline style="background-image:url(...)"
    if (a.style) for (const u of cssUrls(a.style, base)) add(u, "inline-css");
  }

  return [...found].map(([url, source]) => ({ url, source }));
}

/** Every url(...) target inside a chunk of CSS, resolved against `base`. */
export function cssUrls(css: string, base: string): string[] {
  const out: string[] = [];
  for (const m of css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)/gi)) {
    const abs = absolute(base, m[1] ?? m[2] ?? m[3] ?? "");
    if (abs) out.push(abs);
  }
  return out;
}

// ------------------------------------------------------------ stylesheets ----

export interface SheetRef {
  url: string;
  media: string | null;
}

/** <link rel=stylesheet> hrefs, in document order. */
export function stylesheetLinks(html: string, base: string): SheetRef[] {
  const out: SheetRef[] = [];
  for (const tag of scanTags(html)) {
    if (tag.name !== "link" || !tag.attrs.href) continue;
    const rel = (tag.attrs.rel || "").toLowerCase();
    const asAttr = (tag.attrs.as || "").toLowerCase();
    const isSheet = rel.split(/\s+/).includes("stylesheet") || (rel === "preload" && asAttr === "style");
    if (!isSheet) continue;
    const abs = absolute(base, tag.attrs.href);
    if (abs) out.push({ url: abs, media: tag.attrs.media || null });
  }
  return out;
}

/** Preloaded font files declared right in the HTML (<link rel=preload as=font>). */
export function fontPreloads(html: string, base: string): string[] {
  const out: string[] = [];
  for (const tag of scanTags(html)) {
    if (tag.name !== "link" || !tag.attrs.href) continue;
    const rel = (tag.attrs.rel || "").toLowerCase();
    if ((rel === "preload" || rel === "prefetch") && (tag.attrs.as || "").toLowerCase() === "font") {
      const abs = absolute(base, tag.attrs.href);
      if (abs) out.push(abs);
    }
  }
  return out;
}
