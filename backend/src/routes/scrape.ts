// Image scraping — the images.py CLI, turned into an API.
//
// Same discovery algorithm (img/srcset/lazy-attrs/gallery links/OG meta) plus CSS
// background images, and it probes each candidate so the UI can show real
// dimensions and filesize before you commit to downloading anything.

import type { FastifyInstance } from "fastify";
import { assertSafeUrl, fetchText, fetchBytes, pooled, ASSET_HEADERS } from "../lib/http.ts";
import {
  collectImageUrls, cssUrls, stylesheetLinks, inlineStyles, pageTitle, absolute,
  type Candidate,
} from "../lib/html.ts";
import { imageSize } from "../lib/imageSize.ts";
import { filenameFor } from "./assets.ts";

export interface ScrapedImage {
  url: string;
  source: string;
  filename: string;
  width: number;
  height: number;
  bytes: number;
  contentType: string;
  format: string | null;
  ok: boolean;
  error: string | null;
}

interface ScrapeBody {
  url?: string;
  sameDomain?: boolean;
  minBytes?: number;
  minDimension?: number;
  includeCss?: boolean;
  probe?: boolean;
  limit?: number;
}

/** Probe a candidate: fetch enough to learn its type, size and dimensions. */
async function probeImage(c: Candidate): Promise<ScrapedImage> {
  const base: ScrapedImage = {
    url: c.url,
    source: c.source,
    filename: filenameFor(c.url),
    width: 0,
    height: 0,
    bytes: 0,
    contentType: "",
    format: null,
    ok: false,
    error: null,
  };
  try {
    const safe = await assertSafeUrl(c.url);
    const r = await fetchBytes(safe.toString(), {
      headers: { ...ASSET_HEADERS, referer: safe.origin + "/" },
      timeout: 15_000,
      maxBytes: 30 * 1024 * 1024,
    });
    if (r.status >= 400) return { ...base, error: `HTTP ${r.status}` };

    const dim = imageSize(r.body);
    const looksLikeImage = r.contentType.startsWith("image/") || !!dim;
    if (!looksLikeImage) return { ...base, contentType: r.contentType, error: "not an image" };

    return {
      ...base,
      url: r.url,
      filename: filenameFor(r.url, dim?.format),
      width: dim?.width ?? 0,
      height: dim?.height ?? 0,
      bytes: r.body.length,
      contentType: r.contentType,
      format: dim?.format ?? null,
      ok: true,
      error: null,
    };
  } catch (e) {
    return { ...base, error: e instanceof Error ? e.message : "failed" };
  }
}

export default async function scrapeRoutes(app: FastifyInstance) {
  app.post("/api/scrape/images", async (req, reply) => {
    const body = (req.body ?? {}) as ScrapeBody;
    if (!body.url || typeof body.url !== "string") {
      return reply.code(400).send({ error: "url is required" });
    }

    let page: URL;
    try {
      page = await assertSafeUrl(body.url);
    } catch (e) {
      return reply.code(400).send({ error: e instanceof Error ? e.message : "bad url" });
    }

    let html: string;
    let finalUrl: string;
    try {
      const r = await fetchText(page.toString());
      if (r.status >= 400) return reply.code(502).send({ error: `Page returned ${r.status}` });
      html = r.text;
      finalUrl = r.url;
    } catch (e) {
      return reply.code(502).send({ error: `Could not fetch page: ${e instanceof Error ? e.message : e}` });
    }

    const found = new Map<string, Candidate>();
    for (const c of collectImageUrls(html, finalUrl)) if (!found.has(c.url)) found.set(c.url, c);

    // Background images live in CSS, which is where a lot of hero art hides.
    if (body.includeCss !== false) {
      for (const block of inlineStyles(html)) {
        for (const u of cssUrls(block, finalUrl)) {
          if (!found.has(u)) found.set(u, { url: u, source: "css" });
        }
      }
      const sheets = stylesheetLinks(html, finalUrl).slice(0, 12);
      await pooled(sheets, 6, async (s) => {
        try {
          const safe = await assertSafeUrl(s.url);
          const css = await fetchText(safe.toString(), 12_000);
          for (const u of cssUrls(css.text, css.url)) {
            if (!found.has(u)) found.set(u, { url: u, source: "css" });
          }
        } catch {
          /* a missing stylesheet is not fatal */
        }
      });
    }

    let candidates = [...found.values()];

    if (body.sameDomain) {
      const host = new URL(finalUrl).hostname;
      candidates = candidates.filter((c) => {
        try {
          return new URL(c.url).hostname === host;
        } catch {
          return false;
        }
      });
    }

    const limit = Math.min(Math.max(Number(body.limit) || 240, 1), 400);
    const truncated = candidates.length > limit;
    candidates = candidates.slice(0, limit);

    if (!candidates.length) {
      return { pageUrl: finalUrl, title: pageTitle(html), images: [], found: 0, truncated: false };
    }

    // `probe: false` returns candidates instantly; the UI can lazy-probe later.
    let images: ScrapedImage[];
    if (body.probe === false) {
      images = candidates.map((c) => ({
        url: c.url, source: c.source, filename: filenameFor(c.url),
        width: 0, height: 0, bytes: 0, contentType: "", format: null,
        ok: true, error: null,
      }));
    } else {
      images = await pooled(candidates, 10, probeImage);
      const minBytes = Number(body.minBytes) || 0;
      const minDim = Number(body.minDimension) || 0;
      images = images.filter((i) => {
        if (!i.ok) return false;
        if (minBytes && i.bytes < minBytes) return false;
        // SVGs report 0×0 when they're viewBox-less; never size-filter them out.
        if (minDim && i.format !== "svg" && Math.max(i.width, i.height) < minDim) return false;
        return true;
      });
      images.sort((a, b) => b.width * b.height - a.width * a.height || b.bytes - a.bytes);
    }

    return {
      pageUrl: finalUrl,
      title: pageTitle(html),
      found: found.size,
      truncated,
      images,
    };
  });

  // Follow a gallery thumbnail to the full-size file behind it.
  app.post("/api/scrape/resolve", async (req, reply) => {
    const { url } = (req.body ?? {}) as { url?: string };
    if (!url) return reply.code(400).send({ error: "url is required" });
    try {
      const safe = await assertSafeUrl(url);
      const r = await fetchText(safe.toString(), 12_000);
      const first = collectImageUrls(r.text, r.url)[0];
      return { url: first ? absolute(r.url, first.url) : null };
    } catch (e) {
      return reply.code(502).send({ error: e instanceof Error ? e.message : "failed" });
    }
  });
}
