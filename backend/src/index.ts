import Fastify from "fastify";
import cors from "@fastify/cors";
import { pool, migrate } from "./db.ts";
import { closeBrowser } from "./lib/browser.ts";
import collectionRoutes from "./routes/collections.ts";
import assetRoutes from "./routes/assets.ts";
import scrapeRoutes from "./routes/scrape.ts";
import extractRoutes from "./routes/extract.ts";
import scanRoutes from "./routes/scans.ts";
import boardRoutes from "./routes/boards.ts";
import mcpRoutes from "./routes/mcp.ts";
import { startPruner } from "./lib/prune.ts";
import { closeMcpClient } from "./lib/mcpClient.ts";

const app = Fastify({
  logger: true,
  // Screenshots and probe payloads are chunky, and a moodboard paste can carry a
  // dozen base64 images in one request; the default 1 MB is nowhere near enough.
  bodyLimit: 64 * 1024 * 1024,
});

await app.register(cors, { origin: true });

app.get("/api/health", async () => {
  await pool.query("SELECT 1");
  return { ok: true };
});

await app.register(collectionRoutes);
await app.register(assetRoutes);
await app.register(scrapeRoutes);
await app.register(extractRoutes);
await app.register(scanRoutes);
await app.register(boardRoutes);
await app.register(mcpRoutes);

const port = Number(process.env.PORT ?? 3031);

let stopPruner: (() => void) | null = null;

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, async () => {
    stopPruner?.();
    await closeMcpClient();
    await closeBrowser();
    await app.close();
    process.exit(0);
  });
}

try {
  await migrate();
  await app.listen({ port, host: "0.0.0.0" });
  app.log.info(`Design Tools API ready on :${port}`);

  // Board blobs outlive the rows that referenced them (they can be shared), so
  // the store is swept rather than refcounted. Never on the request path.
  stopPruner = startPruner(
    (r) => r.removed > 0 && app.log.info({ prune: r }, `pruned ${r.removed} unreferenced blobs`),
    (e) => app.log.warn({ err: e }, "blob prune failed")
  );
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
