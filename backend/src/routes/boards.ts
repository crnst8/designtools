// Moodboards.
//
// A board is an ordered pile of references. Items arrive three ways and the
// whole design is about how fast each one feels:
//
//   dataUrl   pasted or dropped in the browser. The client has already decoded
//             the image to put it on screen, so it sends the thumbnail, palette
//             and dimensions along with the bytes and the insert is one round
//             trip with no server-side decode at all.
//   imageUrl  a remote image. Fetched here, then analysed through Chrome.
//   url       a page. Screenshotting costs seconds, so the row is inserted
//             immediately with status 'capturing' and filled in afterwards —
//             the card appears the instant you hit enter and resolves in place.
//
// Pixels live on disk (lib/blobs.ts); Postgres holds metadata and a small JPEG
// thumbnail, so listing a 300-item board is one cheap query.

import type { FastifyInstance } from "fastify";
import { pool } from "../db.ts";
import { analyseImage, captureShot, browserAvailable, browserError } from "../lib/browser.ts";
import { decodeDataUrl, getBlob, isBlobKey, mimeForKey, MIME_BY_EXT, putBlob } from "../lib/blobs.ts";
import { buildSitePalette, type Swatch } from "../lib/palette.ts";
import { assertSafeUrl, fetchBytes, ASSET_HEADERS } from "../lib/http.ts";
import { imageSize } from "../lib/imageSize.ts";
import { makeZip, uniqueName, type ZipEntry } from "../lib/zip.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_RE = /^#[0-9a-fA-F]{6}$/;

const KINDS = new Set(["image", "shot", "note"]);
const MAX_THUMB = 400_000;
const MAX_ITEMS_PER_REQUEST = 40;

const BOARD_COLS = `id, name, note, tags, created_at, updated_at`;
const ITEM_COLS = `id, board_id, kind, status, title, note, tags, source_url,
                   blob, mime, bytes, width, height, thumb, colors, error,
                   position, created_at, updated_at`;

// ------------------------------------------------------------------ input ----

function text(v: unknown, max: number): string | null {
  return typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;
}

function cleanTags(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  return [
    ...new Set(
      input
        .filter((t): t is string => typeof t === "string")
        .map((t) => t.trim().toLowerCase())
        .filter((t) => t.length > 0 && t.length <= 40)
    ),
  ].slice(0, 24);
}

/**
 * Trust-but-verify the palette a client computed for its own paste. Same five
 * fields collections stores, so a board item can be saved as a palette as-is.
 */
function cleanSwatches(input: unknown): Swatch[] {
  if (!Array.isArray(input)) return [];
  const out: Swatch[] = [];
  for (const c of input.slice(0, 24)) {
    if (!c || typeof c !== "object") continue;
    const { hex, rgb } = c as { hex?: unknown; rgb?: unknown };
    if (typeof hex !== "string" || !HEX_RE.test(hex)) continue;
    if (!Array.isArray(rgb) || rgb.length !== 3) continue;
    const ratio = Number((c as any).ratio);
    out.push({
      hex: hex.toLowerCase(),
      rgb: [Number(rgb[0]) | 0, Number(rgb[1]) | 0, Number(rgb[2]) | 0],
      population: Number((c as any).population) || 0,
      ratio: Number.isFinite(ratio) ? ratio : 0,
      name: typeof (c as any).name === "string" ? (c as any).name.slice(0, 40) : "",
    });
  }
  return out;
}

/** Chrome's colour buckets ([r,g,b,count]) -> the shared Swatch shape. */
export function swatchesFromBuckets(buckets: [number, number, number, number][]): Swatch[] {
  const { all } = buildSitePalette(
    buckets.map(([r, g, b, count]) => ({ rgb: [r, g, b] as [number, number, number], weight: count, property: "image" })),
    { mergeThreshold: 12 }
  );
  return all.slice(0, 10).map(({ hex, rgb, population, ratio, name }) => ({
    hex,
    rgb,
    population,
    ratio,
    name,
  }));
}

/** Best-effort filename for an item inside a board zip. */
function itemFilename(row: { title: string | null; source_url: string | null; blob: string | null }): string {
  let base = "";
  if (row.source_url) {
    try {
      base = decodeURIComponent(new URL(row.source_url).pathname.split("/").filter(Boolean).pop() ?? "");
    } catch {
      /* fall through to the title */
    }
  }
  if (!base) base = row.title ?? "item";
  base = base.replace(/[^\w.\- ]+/g, "_").slice(0, 90) || "item";
  const ext = row.blob?.split(".").pop();
  if (ext && !base.toLowerCase().endsWith(`.${ext}`)) base += `.${ext}`;
  return base;
}

// ------------------------------------------------------------------ ingest ----

interface Ingested {
  kind: string;
  status: string;
  title: string | null;
  note: string | null;
  tags: string[];
  sourceUrl: string | null;
  blob: string | null;
  mime: string | null;
  bytes: number;
  width: number;
  height: number;
  thumb: string | null;
  colors: Swatch[];
  error: string | null;
  /** Set when the row lands unfinished and a background job must complete it. */
  capture?: string;
}

/**
 * Turn one request item into a row. Never throws for a bad item — a batch paste
 * of twelve images must not lose eleven of them because one was a broken URL.
 */
async function ingest(raw: Record<string, unknown>): Promise<Ingested> {
  const base: Ingested = {
    kind: typeof raw.kind === "string" && KINDS.has(raw.kind) ? raw.kind : "image",
    status: "ready",
    title: text(raw.title, 300),
    note: text(raw.note, 4000),
    tags: cleanTags(raw.tags),
    sourceUrl: text(raw.sourceUrl, 2000),
    blob: null,
    mime: null,
    bytes: 0,
    width: 0,
    height: 0,
    thumb: typeof raw.thumb === "string" && raw.thumb.length < MAX_THUMB ? raw.thumb : null,
    colors: cleanSwatches(raw.colors),
    error: null,
  };
  const w = Number(raw.width);
  const h = Number(raw.height);
  if (Number.isFinite(w) && w > 0) base.width = Math.round(w);
  if (Number.isFinite(h) && h > 0) base.height = Math.round(h);

  // 1. Pasted / uploaded bytes. The client already did the decoding work.
  const decoded = decodeDataUrl(raw.dataUrl);
  if (decoded) {
    base.blob = await putBlob(decoded.data, decoded.mime);
    base.mime = decoded.mime;
    base.bytes = decoded.data.byteLength;
    if (!base.width || !base.height) {
      const sniffed = imageSize(decoded.data);
      if (sniffed) {
        base.width = sniffed.width;
        base.height = sniffed.height;
      }
    }
    await enrich(base, decoded.data, decoded.mime);
    return base;
  }

  // 2. A remote image URL — fetch it, then analyse it the same way.
  if (typeof raw.imageUrl === "string" && raw.imageUrl.trim()) {
    try {
      const safe = await assertSafeUrl(raw.imageUrl);
      const r = await fetchBytes(safe.toString(), {
        headers: { ...ASSET_HEADERS, referer: safe.origin + "/" },
        timeout: 25_000,
      });
      if (r.status >= 400 || !r.body.length) throw new Error(`Upstream returned ${r.status}`);

      // A URL that 200s with an HTML error page must not become a board "image".
      // The declared type decides: imageSize sniffs `<svg` anywhere in the first
      // 4 KB, which any HTML page containing an inline icon satisfies.
      const declared = r.contentType;
      if (declared && !declared.startsWith("image/")) {
        throw new Error(`That URL returned ${declared}, not an image`);
      }
      const sniffed = imageSize(r.body);
      const mime =
        declared ||
        (sniffed ? MIME_BY_EXT[sniffed.format === "jpeg" ? "jpg" : sniffed.format] : null);
      if (!mime) throw new Error("Couldn't tell what kind of file that URL returned");

      base.blob = await putBlob(r.body, mime);
      base.mime = mime;
      base.bytes = r.body.byteLength;
      base.sourceUrl ??= safe.toString();
      if (sniffed) {
        base.width = sniffed.width;
        base.height = sniffed.height;
      }
      base.title ??= itemFilename({ title: null, source_url: base.sourceUrl, blob: base.blob });
      await enrich(base, r.body, mime);
    } catch (e) {
      base.status = "failed";
      base.error = e instanceof Error ? e.message : "Could not fetch that image";
    }
    return base;
  }

  // 3. A page URL — record the intent now, screenshot after the response.
  if (typeof raw.url === "string" && raw.url.trim()) {
    base.kind = "shot";
    try {
      const safe = await assertSafeUrl(raw.url);
      base.sourceUrl = safe.toString();
      base.title ??= safe.hostname.replace(/^www\./, "");
      base.status = "capturing";
      base.capture = safe.toString();
    } catch (e) {
      base.status = "failed";
      base.error = e instanceof Error ? e.message : "That doesn't look like a URL";
    }
    return base;
  }

  // 4. Nothing but words — a note card.
  if (base.note || base.title) {
    base.kind = "note";
    return base;
  }

  base.status = "failed";
  base.error = "Nothing to add — send dataUrl, imageUrl, url or note";
  return base;
}

/** Fill in thumbnail/palette/dimensions via Chrome. Degrades quietly without it. */
async function enrich(target: Ingested, data: Buffer, mime: string): Promise<void> {
  if (target.thumb && target.colors.length && target.width) return;
  if (!(await browserAvailable())) return;
  try {
    const a = await analyseImage(data, mime);
    target.thumb ??= a.thumb;
    if (!target.colors.length) target.colors = swatchesFromBuckets(a.colors);
    if (!target.width) target.width = a.width;
    if (!target.height) target.height = a.height;
  } catch {
    /* an undecodable image still belongs on the board, just without a preview */
  }
}

async function insertItem(boardId: string, item: Ingested, position: number) {
  const { rows } = await pool.query(
    `INSERT INTO board_items
       (board_id, kind, status, title, note, tags, source_url, blob, mime,
        bytes, width, height, thumb, colors, error, position)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
     RETURNING ${ITEM_COLS}`,
    [
      boardId, item.kind, item.status, item.title, item.note, item.tags, item.sourceUrl,
      item.blob, item.mime, item.bytes, item.width, item.height, item.thumb,
      JSON.stringify(item.colors), item.error, position,
    ]
  );
  return rows[0];
}

/**
 * Finish a 'capturing' row. Runs detached from the request that created it, so
 * every failure has to land in the row itself rather than on a dead reply.
 */
async function runCapture(itemId: string, url: string): Promise<void> {
  try {
    const shot = await captureShot(url);
    const blob = await putBlob(shot.data, shot.mime);
    await pool.query(
      `UPDATE board_items
         SET status = 'ready', blob = $2, mime = $3, bytes = $4, width = $5, height = $6,
             thumb = $7, colors = $8, source_url = $9,
             title = COALESCE(NULLIF($10, ''), title), error = NULL, updated_at = now()
       WHERE id = $1`,
      [
        itemId, blob, shot.mime, shot.data.byteLength, shot.width, shot.height,
        shot.thumb, JSON.stringify(swatchesFromBuckets(shot.colors)), shot.finalUrl,
        shot.title ?? "",
      ]
    );
  } catch (e) {
    const reason = e instanceof Error ? e.message : "Screenshot failed";
    await pool
      .query(
        `UPDATE board_items SET status = 'failed', error = $2, updated_at = now() WHERE id = $1`,
        [itemId, reason.slice(0, 400)]
      )
      .catch(() => {});
  }
}

// ------------------------------------------------------------------ routes ----

export default async function boardRoutes(app: FastifyInstance) {
  const bad = (reply: any, msg: string, code = 400) => reply.code(code).send({ error: msg });

  /** Serving the originals. Keys are hashes we minted, and isBlobKey enforces it. */
  app.get("/api/blobs/:key", async (req, reply) => {
    const { key } = req.params as { key: string };
    if (!isBlobKey(key)) return bad(reply, "bad blob key");
    const data = await getBlob(key);
    if (!data) return bad(reply, "not found", 404);
    const download = (req.query as { download?: string }).download !== undefined;
    reply
      .header("content-type", mimeForKey(key))
      // Content-addressed: the bytes behind a key can never change.
      .header("cache-control", "public, max-age=31536000, immutable")
      .header("cross-origin-resource-policy", "cross-origin");
    if (download) reply.header("content-disposition", `attachment; filename="${key}"`);
    return reply.send(data);
  });

  app.get("/api/boards", async () => {
    const { rows } = await pool.query(
      // Two lateral joins on purpose: the count must see every row, while the
      // covers must see only the first four (they are base64 thumbnails, and
      // shipping a whole board's worth to render a switcher entry is absurd).
      `SELECT b.id, b.name, b.note, b.tags, b.created_at, b.updated_at,
              COALESCE(n.count, 0)::int        AS item_count,
              COALESCE(c.covers, '{}'::text[]) AS covers,
              n.last_at
       FROM boards b
       LEFT JOIN LATERAL (
         SELECT count(*) AS count, max(created_at) AS last_at
         FROM board_items WHERE board_id = b.id
       ) n ON true
       LEFT JOIN LATERAL (
         SELECT array_agg(thumb) AS covers
         FROM (SELECT thumb FROM board_items
               WHERE board_id = b.id AND thumb IS NOT NULL
               ORDER BY position, created_at LIMIT 4) t
       ) c ON true
       ORDER BY b.updated_at DESC LIMIT 200`
    );
    return rows;
  });

  app.post("/api/boards", async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const { rows } = await pool.query(
      `INSERT INTO boards (name, note, tags) VALUES ($1, $2, $3) RETURNING ${BOARD_COLS}`,
      [text(body.name, 120) ?? "Untitled board", text(body.note, 4000), cleanTags(body.tags)]
    );
    return reply.code(201).send({ ...rows[0], item_count: 0, covers: [], items: [] });
  });

  app.get("/api/boards/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return bad(reply, "not found", 404);
    const board = await pool.query(`SELECT ${BOARD_COLS} FROM boards WHERE id = $1`, [id]);
    if (!board.rows[0]) return bad(reply, "not found", 404);
    const items = await pool.query(
      `SELECT ${ITEM_COLS} FROM board_items WHERE board_id = $1 ORDER BY position, created_at`,
      [id]
    );
    return { ...board.rows[0], item_count: items.rows.length, items: items.rows };
  });

  app.patch("/api/boards/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return bad(reply, "not found", 404);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const sets: string[] = [];
    const params: unknown[] = [];
    if (typeof body.name === "string") {
      params.push(text(body.name, 120) ?? "Untitled board");
      sets.push(`name = $${params.length}`);
    }
    if (typeof body.note === "string") {
      params.push(text(body.note, 4000));
      sets.push(`note = $${params.length}`);
    }
    if (Array.isArray(body.tags)) {
      params.push(cleanTags(body.tags));
      sets.push(`tags = $${params.length}`);
    }
    if (!sets.length) return bad(reply, "nothing to update");
    sets.push("updated_at = now()");
    params.push(id);
    const { rows } = await pool.query(
      `UPDATE boards SET ${sets.join(", ")} WHERE id = $${params.length} RETURNING ${BOARD_COLS}`,
      params
    );
    if (!rows[0]) return bad(reply, "not found", 404);
    return rows[0];
  });

  app.delete("/api/boards/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return bad(reply, "not found", 404);
    // Blobs are content-addressed and may be shared with other boards, so the
    // rows go and the bytes stay. Pruning is a housekeeping job, not a delete.
    const { rowCount } = await pool.query(`DELETE FROM boards WHERE id = $1`, [id]);
    if (!rowCount) return bad(reply, "not found", 404);
    return reply.code(204).send();
  });

  /** Add one item or a batch. Returns the rows; capture jobs finish afterwards. */
  app.post("/api/boards/:id/items", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return bad(reply, "not found", 404);
    const exists = await pool.query(`SELECT 1 FROM boards WHERE id = $1`, [id]);
    if (!exists.rowCount) return bad(reply, "not found", 404);

    const body = (req.body ?? {}) as Record<string, unknown>;
    const raws = (Array.isArray(body.items) ? body.items : [body])
      .filter((x): x is Record<string, unknown> => !!x && typeof x === "object")
      .slice(0, MAX_ITEMS_PER_REQUEST);
    if (!raws.length) return bad(reply, "no items");

    const { rows: posRows } = await pool.query(
      `SELECT COALESCE(max(position), 0) AS max FROM board_items WHERE board_id = $1`,
      [id]
    );
    let position = Number(posRows[0].max) || 0;

    const created: any[] = [];
    const pending: { itemId: string; url: string }[] = [];
    for (const raw of raws) {
      const item = await ingest(raw);
      const row = await insertItem(id, item, (position += 1));
      created.push(row);
      if (item.capture) pending.push({ itemId: row.id, url: item.capture });
    }

    await pool.query(`UPDATE boards SET updated_at = now() WHERE id = $1`, [id]);
    reply.code(201).send({ items: created });

    // Detached on purpose: the cards are already on screen, these fill in later.
    for (const p of pending) {
      runCapture(p.itemId, p.url).catch((err) => app.log.error(err));
    }
    return reply;
  });

  /** One row. Exists so a client polling a capture doesn't refetch the board. */
  app.get("/api/boards/:id/items/:itemId", async (req, reply) => {
    const { id, itemId } = req.params as { id: string; itemId: string };
    if (!UUID_RE.test(id) || !UUID_RE.test(itemId)) return bad(reply, "not found", 404);
    const { rows } = await pool.query(
      `SELECT ${ITEM_COLS} FROM board_items WHERE board_id = $1 AND id = $2`,
      [id, itemId]
    );
    if (!rows[0]) return bad(reply, "not found", 404);
    return rows[0];
  });

  app.patch("/api/boards/:id/items/:itemId", async (req, reply) => {
    const { id, itemId } = req.params as { id: string; itemId: string };
    if (!UUID_RE.test(id) || !UUID_RE.test(itemId)) return bad(reply, "not found", 404);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const sets: string[] = [];
    const params: unknown[] = [];
    if ("title" in body) {
      params.push(text(body.title, 300));
      sets.push(`title = $${params.length}`);
    }
    if ("note" in body) {
      params.push(text(body.note, 4000));
      sets.push(`note = $${params.length}`);
    }
    if (Array.isArray(body.tags)) {
      params.push(cleanTags(body.tags));
      sets.push(`tags = $${params.length}`);
    }
    if (!sets.length) return bad(reply, "nothing to update");
    sets.push("updated_at = now()");
    params.push(id, itemId);
    const { rows } = await pool.query(
      `UPDATE board_items SET ${sets.join(", ")}
       WHERE board_id = $${params.length - 1} AND id = $${params.length}
       RETURNING ${ITEM_COLS}`,
      params
    );
    if (!rows[0]) return bad(reply, "not found", 404);
    return rows[0];
  });

  app.delete("/api/boards/:id/items/:itemId", async (req, reply) => {
    const { id, itemId } = req.params as { id: string; itemId: string };
    if (!UUID_RE.test(id) || !UUID_RE.test(itemId)) return bad(reply, "not found", 404);
    const { rowCount } = await pool.query(
      `DELETE FROM board_items WHERE board_id = $1 AND id = $2`,
      [id, itemId]
    );
    if (!rowCount) return bad(reply, "not found", 404);
    return reply.code(204).send();
  });

  /** Drag-to-reorder. Ids not in the list keep their place after the ones that are. */
  app.post("/api/boards/:id/order", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return bad(reply, "not found", 404);
    const ids = ((req.body ?? {}) as { ids?: unknown }).ids;
    if (!Array.isArray(ids)) return bad(reply, "ids is required");
    const clean = ids.filter((x): x is string => typeof x === "string" && UUID_RE.test(x));
    if (!clean.length) return bad(reply, "ids is required");
    await pool.query(
      `UPDATE board_items AS bi SET position = o.ord, updated_at = now()
       FROM unnest($2::uuid[]) WITH ORDINALITY AS o(id, ord)
       WHERE bi.board_id = $1 AND bi.id = o.id`,
      [id, clean]
    );
    return reply.code(204).send();
  });

  /** One palette for the whole board — every item's colours, weighted by area. */
  app.get("/api/boards/:id/palette", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return bad(reply, "not found", 404);
    const { rows } = await pool.query(
      `SELECT colors, width, height FROM board_items
       WHERE board_id = $1 AND status = 'ready'`,
      [id]
    );
    const observations = rows.flatMap((r: any) => {
      // Weight each item by its own colour shares, not raw pixel counts: a 4K
      // screenshot must not outvote five carefully chosen reference crops.
      const swatches: Swatch[] = Array.isArray(r.colors) ? r.colors : [];
      return swatches.map((s) => ({
        rgb: s.rgb,
        weight: (s.ratio || 0) * 1000,
        property: "image",
      }));
    });
    const { primary, secondary, all } = buildSitePalette(observations, { mergeThreshold: 12 });
    return { primary, secondary, all: all.slice(0, 40), items: rows.length };
  });

  /** Every original on the board as one zip. */
  app.post("/api/boards/:id/bundle", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return bad(reply, "not found", 404);
    const board = await pool.query(`SELECT name FROM boards WHERE id = $1`, [id]);
    if (!board.rows[0]) return bad(reply, "not found", 404);

    const { rows } = await pool.query(
      `SELECT title, source_url, blob FROM board_items
       WHERE board_id = $1 AND blob IS NOT NULL ORDER BY position, created_at`,
      [id]
    );
    const taken = new Set<string>();
    const entries: ZipEntry[] = [];
    for (const row of rows) {
      const data = await getBlob(row.blob);
      if (!data) continue;
      entries.push({ name: uniqueName(itemFilename(row), taken), data });
    }
    if (!entries.length) return bad(reply, "nothing to download", 502);

    const name = (board.rows[0].name as string).replace(/[^\w.\- ]+/g, "_").slice(0, 60) || "board";
    return reply
      .header("content-type", "application/zip")
      .header("content-disposition", `attachment; filename="${name}.zip"`)
      .send(makeZip(entries));
  });

  /** The board tool needs to know whether URL capture is possible before offering it. */
  app.get("/api/boards-capabilities", async () => ({
    capture: await browserAvailable(),
    reason: browserError(),
  }));
}
