// Content-addressed blob store for moodboard originals.
//
// Screenshots and dropped images are megabytes each and a board can hold
// hundreds of them, so the bytes go on disk and Postgres keeps only metadata
// plus a small JPEG thumbnail (see db.ts board_items). Keys are sha256 hashes:
// the same screenshot added to five boards is stored once, and re-adding an
// image is a no-op write.

import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

/** Override with BLOB_DIR when the backend runs somewhere with a real volume. */
export const BLOB_DIR = resolve(process.env.BLOB_DIR ?? ".data/blobs");

/** Keys are `<64 hex>.<ext>` — the extension keeps the store browsable by hand. */
const KEY_RE = /^[0-9a-f]{64}(\.[a-z0-9]{1,5})?$/;

const EXT_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "image/svg+xml": "svg",
  "image/bmp": "bmp",
  "image/tiff": "tiff",
};

export const MIME_BY_EXT: Record<string, string> = Object.fromEntries(
  Object.entries(EXT_BY_MIME).map(([mime, ext]) => [ext, mime])
);

export function extForMime(mime: string): string {
  return EXT_BY_MIME[mime.toLowerCase()] ?? "bin";
}

export function mimeForKey(key: string): string {
  const ext = key.split(".").pop()?.toLowerCase() ?? "";
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

/**
 * Sharded by the first two hex characters. A flat directory of 50k screenshots
 * makes `ls` unusable and some filesystems slow down; two levels is plenty.
 */
function pathFor(key: string): string {
  return join(BLOB_DIR, key.slice(0, 2), key);
}

/** Rejects anything that isn't a hash we produced — this feeds a file read. */
export function isBlobKey(key: unknown): key is string {
  return typeof key === "string" && KEY_RE.test(key);
}

export async function putBlob(data: Buffer, mime: string): Promise<string> {
  const key = `${createHash("sha256").update(data).digest("hex")}.${extForMime(mime)}`;
  const file = pathFor(key);
  // Identical bytes hash to the same key, so an existing file is already correct.
  if (!(await stat(file).catch(() => null))) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, data);
  }
  return key;
}

export async function getBlob(key: string): Promise<Buffer | null> {
  if (!isBlobKey(key)) return null;
  return readFile(pathFor(key)).catch(() => null);
}

export async function blobSize(key: string): Promise<number> {
  if (!isBlobKey(key)) return 0;
  const s = await stat(pathFor(key)).catch(() => null);
  return s?.size ?? 0;
}

export interface StoredBlob {
  key: string;
  bytes: number;
  /** Last-modified time — the only age signal a content-addressed file has. */
  mtimeMs: number;
}

/** Walk the whole store. Only the pruner needs this; it is not a hot path. */
export async function listBlobs(): Promise<StoredBlob[]> {
  const shards = await readdir(BLOB_DIR, { withFileTypes: true }).catch(() => []);
  const out: StoredBlob[] = [];
  for (const shard of shards) {
    if (!shard.isDirectory()) continue;
    const names = await readdir(join(BLOB_DIR, shard.name)).catch(() => []);
    for (const name of names) {
      if (!isBlobKey(name)) continue;
      const s = await stat(join(BLOB_DIR, shard.name, name)).catch(() => null);
      if (s) out.push({ key: name, bytes: s.size, mtimeMs: s.mtimeMs });
    }
  }
  return out;
}

export async function deleteBlob(key: string): Promise<boolean> {
  if (!isBlobKey(key)) return false;
  return rm(pathFor(key), { force: true })
    .then(() => true)
    .catch(() => false);
}

export interface DecodedDataUrl {
  data: Buffer;
  mime: string;
}

/**
 * Parse a `data:image/png;base64,...` URL. Returns null for anything that isn't
 * a base64 image — the paste path feeds arbitrary clipboard content in here.
 */
export function decodeDataUrl(input: unknown, maxBytes = 32 * 1024 * 1024): DecodedDataUrl | null {
  if (typeof input !== "string") return null;
  const m = /^data:([a-z0-9.+/-]+);base64,([\s\S]+)$/i.exec(input.trim());
  if (!m) return null;
  const mime = m[1].toLowerCase();
  if (!mime.startsWith("image/")) return null;
  // 4 base64 chars per 3 bytes — reject before allocating a huge buffer.
  if ((m[2].length * 3) / 4 > maxBytes) return null;
  const data = Buffer.from(m[2], "base64");
  if (!data.length) return null;
  return { data, mime };
}
