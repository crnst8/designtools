// Saved palettes. Shared by all three tools — an image palette, a site extraction
// and a hand-picked set all land in the same table.

import type { FastifyInstance } from "fastify";
import { pool } from "../db.ts";

type Swatch = {
  hex: string;
  rgb: [number, number, number];
  population: number;
  ratio: number;
  name: string;
};

const HEX = /^#[0-9a-fA-F]{6}$/;

function cleanSwatches(input: unknown): Swatch[] {
  if (!Array.isArray(input)) return [];
  const out: Swatch[] = [];
  for (const c of input) {
    if (!c || typeof c !== "object") continue;
    const hex = (c as any).hex;
    const rgb = (c as any).rgb;
    if (typeof hex !== "string" || !HEX.test(hex)) continue;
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

function cleanTags(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  return [
    ...new Set(
      input
        .filter((t) => typeof t === "string")
        .map((t) => t.trim().toLowerCase())
        .filter((t) => t.length > 0 && t.length <= 40)
    ),
  ].slice(0, 24);
}

/** Fonts ride along with a collection when it came from a site scan. */
function cleanFonts(input: unknown): unknown[] {
  if (!Array.isArray(input)) return [];
  return input
    .filter((f) => f && typeof f === "object")
    .slice(0, 60)
    .map((f: any) => ({
      family: String(f.family ?? "").slice(0, 120),
      url: typeof f.url === "string" ? f.url.slice(0, 2000) : null,
      format: typeof f.format === "string" ? f.format.slice(0, 30) : null,
      weight: String(f.weight ?? "").slice(0, 30),
      style: String(f.style ?? "").slice(0, 30),
      bytes: Number(f.bytes) || 0,
    }));
}

const COLS = `id, name, tags, source_name, source_url, thumb,
              primary_colors, secondary_colors, fonts, created_at`;

export default async function collectionRoutes(app: FastifyInstance) {
  // List, optional ?tag= and ?q= filters.
  app.get("/api/collections", async (req) => {
    const { tag, q } = req.query as { tag?: string; q?: string };
    const where: string[] = [];
    const params: unknown[] = [];
    if (tag) {
      params.push(tag.toLowerCase());
      where.push(`$${params.length} = ANY(tags)`);
    }
    if (q) {
      params.push(`%${q.toLowerCase()}%`);
      where.push(`lower(name) LIKE $${params.length}`);
    }
    const sql = `SELECT ${COLS} FROM collections
                 ${where.length ? "WHERE " + where.join(" AND ") : ""}
                 ORDER BY created_at DESC LIMIT 200`;
    const { rows } = await pool.query(sql, params);
    return rows;
  });

  // Distinct tags with counts (for the filter bar).
  app.get("/api/tags", async () => {
    const { rows } = await pool.query(
      `SELECT t AS tag, count(*)::int AS count
       FROM collections, unnest(tags) AS t
       GROUP BY t ORDER BY count DESC, tag ASC`
    );
    return rows;
  });

  app.get("/api/collections/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const { rows } = await pool.query(`SELECT ${COLS} FROM collections WHERE id = $1`, [id]);
    if (!rows[0]) return reply.code(404).send({ error: "not found" });
    return rows[0];
  });

  app.post("/api/collections", async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const name =
      typeof body.name === "string" && body.name.trim()
        ? body.name.trim().slice(0, 120)
        : "Untitled palette";
    const tags = cleanTags(body.tags);
    const primary = cleanSwatches(body.primary);
    const secondary = cleanSwatches(body.secondary);
    const sourceName = typeof body.sourceName === "string" ? body.sourceName.slice(0, 200) : null;
    const sourceUrl = typeof body.sourceUrl === "string" ? body.sourceUrl.slice(0, 2000) : null;
    const thumb = typeof body.thumb === "string" && body.thumb.length < 400_000 ? body.thumb : null;
    const fonts = cleanFonts(body.fonts);

    if (primary.length + secondary.length === 0) {
      return reply.code(400).send({ error: "palette is empty" });
    }

    const { rows } = await pool.query(
      `INSERT INTO collections (name, tags, source_name, source_url, thumb, primary_colors, secondary_colors, fonts)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING ${COLS}`,
      [
        name, tags, sourceName, sourceUrl, thumb,
        JSON.stringify(primary), JSON.stringify(secondary), JSON.stringify(fonts),
      ]
    );
    return reply.code(201).send(rows[0]);
  });

  app.patch("/api/collections/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as Record<string, unknown>;
    const sets: string[] = [];
    const params: unknown[] = [];
    if (typeof body.name === "string") {
      params.push(body.name.trim().slice(0, 120));
      sets.push(`name = $${params.length}`);
    }
    if (Array.isArray(body.tags)) {
      params.push(cleanTags(body.tags));
      sets.push(`tags = $${params.length}`);
    }
    if (sets.length === 0) return reply.code(400).send({ error: "nothing to update" });
    sets.push(`updated_at = now()`);
    params.push(id);
    const { rows } = await pool.query(
      `UPDATE collections SET ${sets.join(", ")} WHERE id = $${params.length} RETURNING ${COLS}`,
      params
    );
    if (!rows[0]) return reply.code(404).send({ error: "not found" });
    return rows[0];
  });

  app.delete("/api/collections/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const { rowCount } = await pool.query(`DELETE FROM collections WHERE id = $1`, [id]);
    if (!rowCount) return reply.code(404).send({ error: "not found" });
    return reply.code(204).send();
  });
}
