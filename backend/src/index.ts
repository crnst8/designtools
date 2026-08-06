import Fastify from "fastify";
import cors from "@fastify/cors";
import { pool, migrate } from "./db.ts";
import { closeBrowser } from "./lib/browser.ts";
import collectionRoutes from "./routes/collections.ts";
import assetRoutes from "./routes/assets.ts";
import scrapeRoutes from "./routes/scrape.ts";
import extractRoutes from "./routes/extract.ts";
import scanRoutes from "./routes/scans.ts";

const app = Fastify({
  logger: true,
  // Screenshots and probe payloads are chunky; the default 1 MB is too tight.
  bodyLimit: 8 * 1024 * 1024,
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

const port = Number(process.env.PORT ?? 3031);

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, async () => {
    await closeBrowser();
    await app.close();
    process.exit(0);
  });
}

try {
  await migrate();
  await app.listen({ port, host: "0.0.0.0" });
  app.log.info(`Design Tools API ready on :${port}`);
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
