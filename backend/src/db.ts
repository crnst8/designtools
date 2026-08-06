import pg from "pg";

const { Pool } = pg;

export const pool = new Pool({
  connectionString:
    process.env.DATABASE_URL ??
    "postgres://designtools:designtools@localhost:5544/designtools",
  max: 8,
});

const SCHEMA = `
CREATE TABLE IF NOT EXISTS collections (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name             text NOT NULL,
  tags             text[] NOT NULL DEFAULT '{}',
  source_name      text,
  thumb            text,
  primary_colors   jsonb NOT NULL DEFAULT '[]',
  secondary_colors jsonb NOT NULL DEFAULT '[]',
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS collections_tags_idx    ON collections USING gin (tags);
CREATE INDEX IF NOT EXISTS collections_created_idx ON collections (created_at DESC);

-- Extractor additions: a collection can come from a site scan and carry its fonts.
ALTER TABLE collections ADD COLUMN IF NOT EXISTS source_url text;
ALTER TABLE collections ADD COLUMN IF NOT EXISTS fonts jsonb NOT NULL DEFAULT '[]';

-- Scan history. Every scrape and site extraction is recorded automatically so a
-- slow scan can be reopened instantly instead of re-run. The payload column holds
-- the full result; summary is the light metadata the drawer list renders from.
CREATE TABLE IF NOT EXISTS scans (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind       text NOT NULL,
  url        text NOT NULL,
  title      text,
  thumb      text,
  summary    jsonb NOT NULL DEFAULT '{}',
  payload    jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Re-scanning a URL updates its entry rather than filling history with repeats.
CREATE UNIQUE INDEX IF NOT EXISTS scans_kind_url_idx ON scans (kind, url);
CREATE INDEX IF NOT EXISTS scans_created_idx ON scans (created_at DESC);
`;

/** How many history entries to keep. Older ones are pruned on write. */
export const HISTORY_LIMIT = 200;

/** Idempotent migration run on boot — keeps dev frictionless (no separate migrate step). */
export async function migrate(retries = 30): Promise<void> {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      await pool.query(SCHEMA);
      return;
    } catch (err) {
      if (attempt === retries) throw err;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}
