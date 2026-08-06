// Asset proxy + bundler.
//
// The proxy exists for two reasons:
//  1. CORS — a remote <img> drawn to a canvas taints it, which kills the eyedropper
//     and the palette worker. Served from our own origin, pixels stay readable.
//  2. Referer/UA — many CDNs 403 a bare cross-origin image request.

import type { FastifyInstance } from "fastify";
import { assertSafeUrl, fetchBytes, pooled, ASSET_HEADERS } from "../lib/http.ts";
import { imageSize, extForFormat } from "../lib/imageSize.ts";
import { makeZip, uniqueName, type ZipEntry } from "../lib/zip.ts";

/** Derive a sensible download filename from a URL (+ sniffed format). */
export function filenameFor(url: string, format?: string | null): string {
  let base = "asset";
  try {
    const p = new URL(url).pathname;
    base = decodeURIComponent(p.split("/").filter(Boolean).pop() ?? "") || "asset";
  } catch {
    /* keep the fallback */
  }
  base = base.replace(/[^\w.\- ]+/g, "_").slice(0, 100);
  if (!/\.[a-z0-9]{2,5}$/i.test(base) && format) base += extForFormat(format) || `.${format}`;
  return base || "asset";
}

export default async function assetRoutes(app: FastifyInstance) {
  app.get("/api/proxy", async (req, reply) => {
    const { url, download } = req.query as { url?: string; download?: string };
    if (!url) return reply.code(400).send({ error: "url is required" });

    let target: URL;
    try {
      target = await assertSafeUrl(url);
    } catch (e) {
      return reply.code(400).send({ error: e instanceof Error ? e.message : "bad url" });
    }

    try {
      const r = await fetchBytes(target.toString(), {
        headers: { ...ASSET_HEADERS, referer: target.origin + "/" },
        timeout: 25_000,
      });
      if (r.status >= 400) return reply.code(502).send({ error: `Upstream returned ${r.status}` });

      const sniffed = imageSize(r.body);
      reply
        .header("content-type", r.contentType || "application/octet-stream")
        .header("cache-control", "public, max-age=3600")
        .header("access-control-allow-origin", "*")
        .header("cross-origin-resource-policy", "cross-origin");
      if (download !== undefined) {
        const name = filenameFor(target.toString(), sniffed?.format);
        reply.header("content-disposition", `attachment; filename="${name}"`);
      }
      return reply.send(r.body);
    } catch (e) {
      return reply.code(502).send({ error: e instanceof Error ? e.message : "fetch failed" });
    }
  });

  // Bundle a set of remote assets into one .zip download.
  app.post("/api/bundle", async (req, reply) => {
    const body = (req.body ?? {}) as { urls?: unknown; name?: unknown };
    const urls = Array.isArray(body.urls)
      ? body.urls.filter((u): u is string => typeof u === "string").slice(0, 300)
      : [];
    if (!urls.length) return reply.code(400).send({ error: "urls is required" });

    const zipName =
      (typeof body.name === "string" ? body.name.replace(/[^\w.\- ]+/g, "_").slice(0, 60) : "") ||
      "assets";

    const results = await pooled(urls, 8, async (u) => {
      try {
        const safe = await assertSafeUrl(u);
        const r = await fetchBytes(safe.toString(), {
          headers: { ...ASSET_HEADERS, referer: safe.origin + "/" },
          timeout: 25_000,
        });
        if (r.status >= 400 || !r.body.length) return null;
        return { url: safe.toString(), body: r.body };
      } catch {
        return null;
      }
    });

    const taken = new Set<string>();
    const entries: ZipEntry[] = [];
    for (const r of results) {
      if (!r) continue;
      const sniffed = imageSize(r.body);
      entries.push({ name: uniqueName(filenameFor(r.url, sniffed?.format), taken), data: r.body });
    }
    if (!entries.length) return reply.code(502).send({ error: "nothing could be downloaded" });

    const zip = makeZip(entries);
    return reply
      .header("content-type", "application/zip")
      .header("content-disposition", `attachment; filename="${zipName}.zip"`)
      .send(zip);
  });
}
