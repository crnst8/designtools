// The MCP control surface.
//
// Two halves that answer different questions:
//
//   status / tools / call   what does the MCP server expose, and what happens if
//                           I run this tool? Driven by a real MCP client attached
//                           to a real spawned server (lib/mcpClient.ts).
//   activity                what have agents actually been doing? Agents run their
//                           own copy of the server, so the only way to know is for
//                           that server to report each call here.

import type { FastifyInstance } from "fastify";
import { pool, ACTIVITY_LIMIT } from "../db.ts";
import { callTool, clientError, snapshot } from "../lib/mcpClient.ts";
import { pruneBlobs } from "../lib/prune.ts";

const ACTIVITY_COLS = `id, tool, client, ok, ms, args, summary, error, created_at`;

/** Arguments can carry a multi-megabyte pasted image; the feed only needs a gist. */
const MAX_ARG_CHARS = 400;

function trimArgs(input: unknown): unknown {
  if (input === null || typeof input !== "object") return input ?? {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (typeof v === "string") {
      out[k] = v.length > MAX_ARG_CHARS ? `${v.slice(0, MAX_ARG_CHARS)}… (${v.length} chars)` : v;
    } else if (Array.isArray(v)) {
      out[k] = v.slice(0, 8).map((x) => trimArgs(x));
    } else if (v && typeof v === "object") {
      out[k] = trimArgs(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export default async function mcpRoutes(app: FastifyInstance) {
  /** Is the server reachable, and what does it expose? */
  app.get("/api/mcp/status", async () => {
    const snap = await snapshot();
    return { ...snap, error: snap.error ?? clientError() };
  });

  /** Run a tool for real, through the protocol, exactly as an agent would. */
  app.post("/api/mcp/call", async (req, reply) => {
    const body = (req.body ?? {}) as { name?: unknown; arguments?: unknown };
    const name = typeof body.name === "string" ? body.name : "";
    if (!name) return reply.code(400).send({ error: "name is required" });
    const args =
      body.arguments && typeof body.arguments === "object" && !Array.isArray(body.arguments)
        ? (body.arguments as Record<string, unknown>)
        : {};

    const started = Date.now();
    try {
      const result = await callTool(name, args);
      // The MCP server logs its own activity, so nothing is recorded here.
      return { ok: !result.isError, tookMs: Date.now() - started, result };
    } catch (e) {
      return reply
        .code(502)
        .send({ error: e instanceof Error ? e.message : "Tool call failed", tookMs: Date.now() - started });
    }
  });

  app.get("/api/mcp/activity", async (req) => {
    const { limit } = req.query as { limit?: string };
    const n = Math.min(Math.max(Number(limit) || 60, 1), ACTIVITY_LIMIT);
    const { rows } = await pool.query(
      `SELECT ${ACTIVITY_COLS} FROM mcp_activity ORDER BY created_at DESC LIMIT $1`,
      [n]
    );
    return rows;
  });

  /**
   * Reported by every MCP server instance, agent-owned or ours. Fire-and-forget
   * from the caller's side, so this must be forgiving and must never 500.
   */
  app.post("/api/mcp/activity", async (req, reply) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const tool = typeof b.tool === "string" ? b.tool.slice(0, 80) : "";
    if (!tool) return reply.code(400).send({ error: "tool is required" });

    const { rows } = await pool.query(
      `INSERT INTO mcp_activity (tool, client, ok, ms, args, summary, error)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${ACTIVITY_COLS}`,
      [
        tool,
        typeof b.client === "string" ? b.client.slice(0, 80) : null,
        b.ok !== false,
        Math.max(0, Math.round(Number(b.ms) || 0)),
        JSON.stringify(trimArgs(b.args)),
        typeof b.summary === "string" ? b.summary.slice(0, 300) : null,
        typeof b.error === "string" ? b.error.slice(0, 400) : null,
      ]
    );

    await pool.query(
      `DELETE FROM mcp_activity WHERE id IN (
         SELECT id FROM mcp_activity ORDER BY created_at DESC OFFSET $1
       )`,
      [ACTIVITY_LIMIT]
    );
    return reply.code(201).send(rows[0]);
  });

  app.delete("/api/mcp/activity", async (_req, reply) => {
    await pool.query(`DELETE FROM mcp_activity`);
    return reply.code(204).send();
  });

  /**
   * Blob GC. Runs on a timer anyway; this is the manual handle, and `dry` makes
   * it safe to look before you sweep.
   */
  app.post("/api/blobs/prune", async (req) => {
    const { dry } = req.query as { dry?: string };
    return pruneBlobs({ dryRun: dry !== undefined && dry !== "false" });
  });
}
