// Blob garbage collection.
//
// Deleting a board deletes its rows, never its bytes: blobs are content-addressed,
// so the same screenshot on three boards is one file and the last row to go is the
// only one allowed to take it. Rather than refcount on every delete — which gets
// wrong the moment anything else writes a blob — the store is swept periodically
// and anything no row points at is removed.

import { pool } from "../db.ts";
import { deleteBlob, listBlobs, type StoredBlob } from "./blobs.ts";

/**
 * Files younger than this are never swept. A blob is written before the row that
 * references it exists, so without a grace window a sweep that lands mid-ingest
 * would delete an image that is about to be used.
 */
export const PRUNE_GRACE_MS = 60 * 60 * 1000; // 1 hour

export interface PruneResult {
  scanned: number;
  referenced: number;
  removed: number;
  /** Bytes reclaimed. */
  freed: number;
  /** Unreferenced but too young to touch yet. */
  skippedRecent: number;
  tookMs: number;
}

export interface PruneOptions {
  /** Report what would go without deleting anything. */
  dryRun?: boolean;
  graceMs?: number;
}

/**
 * The decision, with no I/O in it: which stored blobs may be deleted right now.
 * Kept pure so the two rules that matter — never touch a referenced blob, never
 * touch a young one — are unit-testable without a database or a disk.
 */
export function selectPrunable(
  stored: StoredBlob[],
  referenced: Set<string>,
  now: number,
  graceMs: number
): { prunable: StoredBlob[]; skippedRecent: number } {
  const prunable: StoredBlob[] = [];
  let skippedRecent = 0;
  for (const blob of stored) {
    if (referenced.has(blob.key)) continue;
    if (now - blob.mtimeMs < graceMs) skippedRecent++;
    else prunable.push(blob);
  }
  return { prunable, skippedRecent };
}

export async function pruneBlobs(opts: PruneOptions = {}): Promise<PruneResult> {
  const started = Date.now();

  const [{ rows }, stored] = await Promise.all([
    pool.query<{ blob: string }>(`SELECT DISTINCT blob FROM board_items WHERE blob IS NOT NULL`),
    listBlobs(),
  ]);
  const referenced = new Set(rows.map((r) => r.blob));
  const { prunable, skippedRecent } = selectPrunable(
    stored,
    referenced,
    started,
    opts.graceMs ?? PRUNE_GRACE_MS
  );

  let removed = 0;
  let freed = 0;
  for (const blob of prunable) {
    if (opts.dryRun || (await deleteBlob(blob.key))) {
      removed++;
      freed += blob.bytes;
    }
  }

  return {
    scanned: stored.length,
    referenced: referenced.size,
    removed,
    freed,
    skippedRecent,
    tookMs: Date.now() - started,
  };
}

/** How often the background sweep runs once the server is up. */
export const PRUNE_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours

/**
 * Sweep on boot and then on a timer. Unref'd so it never holds the process open,
 * and every failure is swallowed: reclaiming disk must not take the API down.
 */
export function startPruner(log: (r: PruneResult) => void, onError: (e: unknown) => void): () => void {
  const run = () => pruneBlobs().then(log).catch(onError);
  // Not on the boot path itself — a cold start shouldn't wait on a disk walk.
  const first = setTimeout(run, 30_000);
  const timer = setInterval(run, PRUNE_INTERVAL_MS);
  first.unref?.();
  timer.unref?.();
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}
