// Scan history.
//
// Every successful scrape and site extraction is recorded here automatically.
// The point is recall: a browser-engine scan costs 3-8 seconds, so reopening one
// should be instant. `payload` is the complete result, replayed into the UI
// without touching the network again.

import type { FastifyInstance } from "fastify";
import { pool, HISTORY_LIMIT } from "../db.ts";

export type ScanKind = "images" | "site";

const KINDS = new Set<string>(["images", "site"]);

/** Listing never ships `payload` — it's the whole result and the drawer can't use it. */
const LIST_COLS = `id, kind, url, title, thumb, summary, created_at`;

const MAX_THUMB = 400_000;
const MAX_PAYLOAD = 4 * 1024 * 1024;

export default async function scanRoutes(app: FastifyInstance) {
  app.get("/api/scans", async (req) => {
    const { kind } = req.query as { kind?: string };
    const params: unknown[] = [];
    let where = "";
    if (kind && KINDS.has(kind)) {
      params.push(kind);
      where = `WHERE kind = $1`;
    }
    const { rows } = await pool.query(
      `SELECT ${LIST_COLS} FROM scans ${where} ORDER BY created_at DESC LIMIT ${HISTORY_LIMIT}`,
      params
    );
    return rows;
  });

  app.get("/api/scans/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const { rows } = await pool.query(
      `SELECT ${LIST_COLS}, payload FROM scans WHERE id = $1`,
      [id]
    );
    if (!rows[0]) return reply.code(404).send({ error: "not found" });
    return rows[0];
  });

  app.post("/api/scans", async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const kind = typeof body.kind === "string" && KINDS.has(body.kind) ? body.kind : null;
    const url = typeof body.url === "string" ? body.url.trim().slice(0, 2000) : "";
    if (!kind) return reply.code(400).send({ error: "kind must be 'images' or 'site'" });
    if (!url) return reply.code(400).send({ error: "url is required" });

    const title = typeof body.title === "string" ? body.title.slice(0, 300) : null;
    const thumb =
      typeof body.thumb === "string" && body.thumb.length < MAX_THUMB ? body.thumb : null;
    const summary = body.summary && typeof body.summary === "object" ? body.summary : {};

    const payloadJson = JSON.stringify(body.payload ?? {});
    if (payloadJson.length > MAX_PAYLOAD) {
      return reply.code(413).send({ error: "scan payload too large to record" });
    }

    const { rows } = await pool.query(
      `INSERT INTO scans (kind, url, title, thumb, summary, payload)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (kind, url) DO UPDATE
         SET title = EXCLUDED.title,
             thumb = EXCLUDED.thumb,
             summary = EXCLUDED.summary,
             payload = EXCLUDED.payload,
             created_at = now()
       RETURNING ${LIST_COLS}`,
      [kind, url, title, thumb, JSON.stringify(summary), payloadJson]
    );

    // Keep history bounded; the oldest entries fall off the end.
    await pool.query(
      `DELETE FROM scans WHERE id IN (
         SELECT id FROM scans ORDER BY created_at DESC OFFSET $1
       )`,
      [HISTORY_LIMIT]
    );

    return reply.code(201).send(rows[0]);
  });

  app.delete("/api/scans/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const { rowCount } = await pool.query(`DELETE FROM scans WHERE id = $1`, [id]);
    if (!rowCount) return reply.code(404).send({ error: "not found" });
    return reply.code(204).send();
  });

  // Clear all history, or just one kind.
  app.delete("/api/scans", async (req, reply) => {
    const { kind } = req.query as { kind?: string };
    if (kind && KINDS.has(kind)) await pool.query(`DELETE FROM scans WHERE kind = $1`, [kind]);
    else await pool.query(`DELETE FROM scans`);
    return reply.code(204).send();
  });
}
