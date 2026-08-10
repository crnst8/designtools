import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The blob store resolves BLOB_DIR at import time, so it has to be redirected
// before the module is loaded or the test writes into the real .data directory.
const dir = await mkdtemp(join(tmpdir(), "designtools-blobs-"));
process.env.BLOB_DIR = dir;

const { decodeDataUrl, isBlobKey, putBlob, getBlob, extForMime, mimeForKey } = await import(
  "../src/lib/blobs.ts"
);
const { swatchesFromBuckets } = await import("../src/routes/boards.ts");
const { listBlobs, deleteBlob } = await import("../src/lib/blobs.ts");
const { selectPrunable, PRUNE_GRACE_MS } = await import("../src/lib/prune.ts");

// A 1x1 red PNG, the smallest thing that is genuinely an image.
const PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const PNG_DATA_URL = `data:image/png;base64,${PNG_B64}`;

// -------------------------------------------------------------- data URLs ----

test("decodeDataUrl accepts a base64 image and returns its bytes", () => {
  const out = decodeDataUrl(PNG_DATA_URL);
  assert.ok(out);
  assert.equal(out.mime, "image/png");
  assert.equal(out.data.readUInt32BE(0), 0x89504e47);
});

test("decodeDataUrl rejects everything that isn't a base64 image", () => {
  // The paste path feeds arbitrary clipboard content in here.
  assert.equal(decodeDataUrl("hello"), null);
  assert.equal(decodeDataUrl(undefined), null);
  assert.equal(decodeDataUrl("data:text/html;base64,PGgxPmhpPC9oMT4="), null);
  assert.equal(decodeDataUrl("data:image/png,notbase64"), null);
  assert.equal(decodeDataUrl("data:image/png;base64,"), null);
});

test("decodeDataUrl refuses an oversized payload before allocating it", () => {
  const huge = `data:image/png;base64,${"A".repeat(2000)}`;
  assert.equal(decodeDataUrl(huge, 100), null);
  assert.ok(decodeDataUrl(huge, 10_000));
});

test("decodeDataUrl tolerates uppercase and surrounding whitespace", () => {
  assert.ok(decodeDataUrl(`  DATA:IMAGE/PNG;BASE64,${PNG_B64}  `));
});

// ------------------------------------------------------------ blob storage ----

test("blob keys round-trip and are content-addressed", async () => {
  const key = await putBlob(Buffer.from("first"), "image/png");
  const same = await putBlob(Buffer.from("first"), "image/png");
  const other = await putBlob(Buffer.from("second"), "image/png");

  assert.equal(key, same, "identical bytes must reuse one key");
  assert.notEqual(key, other);
  assert.match(key, /^[0-9a-f]{64}\.png$/);
  assert.equal((await getBlob(key))?.toString(), "first");
});

test("isBlobKey rejects anything that could escape the store", () => {
  // This value reaches readFile, so path traversal has to die here.
  assert.equal(isBlobKey("../../../etc/passwd"), false);
  assert.equal(isBlobKey("a".repeat(64) + "/../x.png"), false);
  assert.equal(isBlobKey("not-a-hash.png"), false);
  assert.equal(isBlobKey(42), false);
  assert.equal(isBlobKey("a".repeat(64)), true);
  assert.equal(isBlobKey("a".repeat(64) + ".jpg"), true);
});

test("getBlob returns null for a rejected key rather than throwing", async () => {
  assert.equal(await getBlob("../secrets"), null);
  assert.equal(await getBlob("b".repeat(64) + ".png"), null);
});

test("mime and extension mapping agree in both directions", () => {
  assert.equal(extForMime("image/jpeg"), "jpg");
  assert.equal(extForMime("IMAGE/WEBP"), "webp");
  assert.equal(extForMime("application/pdf"), "bin");
  assert.equal(mimeForKey("a".repeat(64) + ".jpg"), "image/jpeg");
  assert.equal(mimeForKey("a".repeat(64) + ".bin"), "application/octet-stream");
});

// ---------------------------------------------------------------- palettes ----

test("swatchesFromBuckets ranks by pixel count and merges near-duplicates", () => {
  const swatches = swatchesFromBuckets([
    [255, 84, 112, 900],
    [253, 86, 113, 100], // perceptually the same accent; must fold into the one above
    [12, 12, 14, 400],
  ]);
  assert.equal(swatches.length, 2);
  assert.equal(swatches[0].hex, "#ff5470");
  assert.equal(swatches[0].population, 1000);
  assert.equal(swatches[1].hex, "#0c0c0e");
  // Shares are normalised across the whole set.
  assert.ok(Math.abs(swatches[0].ratio + swatches[1].ratio - 1) < 1e-9);
});

test("swatchesFromBuckets caps how much colour one item contributes", () => {
  const many = Array.from({ length: 200 }, (_, i) => [i, 255 - i, (i * 7) % 255, 10] as
    [number, number, number, number]);
  assert.ok(swatchesFromBuckets(many).length <= 10);
});

// ----------------------------------------------------------------- pruning ----

const blob = (key: string, ageMs: number, bytes = 10) => ({
  key,
  bytes,
  mtimeMs: Date.now() - ageMs,
});
const HOUR = 60 * 60 * 1000;

test("selectPrunable never touches a referenced blob", () => {
  const stored = [blob("a", 5 * HOUR), blob("b", 5 * HOUR)];
  const { prunable } = selectPrunable(stored, new Set(["a"]), Date.now(), PRUNE_GRACE_MS);
  assert.deepEqual(prunable.map((b) => b.key), ["b"]);
});

test("selectPrunable spares blobs younger than the grace window", () => {
  // A blob is written before the row that references it exists, so a sweep that
  // lands mid-ingest must not delete an image that is about to be used.
  const stored = [blob("fresh", 30_000), blob("old", 5 * HOUR)];
  const { prunable, skippedRecent } = selectPrunable(stored, new Set(), Date.now(), PRUNE_GRACE_MS);
  assert.deepEqual(prunable.map((b) => b.key), ["old"]);
  assert.equal(skippedRecent, 1);
});

test("selectPrunable keeps a blob shared by several rows exactly once", () => {
  // Content-addressing means one file backs N rows; the last row to go frees it.
  const shared = blob("shared", 5 * HOUR);
  assert.equal(selectPrunable([shared], new Set(["shared"]), Date.now(), PRUNE_GRACE_MS).prunable.length, 0);
  assert.equal(selectPrunable([shared], new Set(), Date.now(), PRUNE_GRACE_MS).prunable.length, 1);
});

test("selectPrunable with no grace window sweeps every orphan", () => {
  const stored = [blob("a", 0), blob("b", 0), blob("c", 0)];
  const { prunable, skippedRecent } = selectPrunable(stored, new Set(["b"]), Date.now(), 0);
  assert.deepEqual(prunable.map((b) => b.key).sort(), ["a", "c"]);
  assert.equal(skippedRecent, 0);
});

test("listBlobs and deleteBlob walk the sharded store", async () => {
  const key = await putBlob(Buffer.from("prune me"), "image/png");
  const found = (await listBlobs()).find((b) => b.key === key);
  assert.ok(found, "written blob should be listed");
  assert.equal(found.bytes, 8);

  assert.equal(await deleteBlob(key), true);
  assert.equal(await getBlob(key), null);
  assert.equal((await listBlobs()).some((b) => b.key === key), false);
});

test("deleteBlob refuses a key that isn't ours", async () => {
  assert.equal(await deleteBlob("../../etc/passwd"), false);
});

test.after(() => rm(dir, { recursive: true, force: true }));
