# Design Tools — architecture & agent notes

Five tabs in one app: **Palette** (image → colours), **Images** (page → image
files), **Extract** (site → colours + font files), **Board** (references →
moodboard), **MCP** (what agents can do, and what they did). Plus an **MCP
server** that exposes the same API to agents. Read this before changing things.

Palette is client-heavy — all image processing happens in the browser. Images and
Extract are backend-heavy, because they need to make cross-origin requests and, for
Extract, drive a real browser. Board is deliberately split: the paste/drop path is
pure client, the URL path is pure backend.

## Layout

```
dev                      orchestrator script (start|stop|restart|status|logs)
docker-compose.yml       Postgres 16 (host port 5544 -> 5432)

launcher/main.swift      menu bar launcher — a GUI client of ./dev
launcher/build.sh        compiles it into a gitignored "Design Tools.app"

backend/                 Fastify, port 3031, run with tsx (no build step)
  src/db.ts              pool + idempotent migrate() on boot
  src/index.ts           app wiring + route registration
  src/routes/
    collections.ts       saved palettes (shared by Palette, Extract and Board)
    assets.ts            /api/proxy (CORS-free asset fetch) + /api/bundle (zip)
    scrape.ts            /api/scrape/images — the old images.py, as an API
    extract.ts           /api/extract/site — both engines live here
    scans.ts             /api/scans — auto-saved scrape + extraction history
    boards.ts            /api/boards — moodboards, item ingestion, /api/blobs/:key
    mcp.ts               /api/mcp — server introspection, tool runner, activity feed, blob prune
  src/lib/
    http.ts              outbound fetch: UA, size caps, timeouts, pooled(), host guard
    html.ts              regex tag-scanner: image discovery, stylesheet links, preloads
    css.ts               colour mining, @font-face parsing, font stacks, @import
    palette.ts           weighted observations -> ranked Swatch[] (server-side twin of the client's extract.ts)
    browser.ts           headless Chrome: deepScan (Extract) + captureShot/analyseImage (Board)
    blobs.ts             content-addressed on-disk store for board originals
    prune.ts             sweeps blobs no board row references any more
    mcpClient.ts         a live MCP *client* attached to our own spawned MCP server
    imageSize.ts         dimension sniffing from file headers (no native deps)
    zip.ts               store-only ZIP writer
  test/css.test.ts       node:test unit tests for the parsing/aggregation libs
  test/boards.test.ts    node:test unit tests for blobs + board palette shaping

frontend/                Vite + React + TS, port 5180, proxies /api -> :3031
  src/App.tsx            shell: tabs, hand-offs, collections drawer, toasts
  src/pages/
    PalettePage.tsx      state owner for image/palette/mode/picks/crop
    ImagesPage.tsx       scrape form, result grid, selection, zip
    ExtractPage.tsx      scan form, palette, tokens, font cards
    BoardPage.tsx        moodboard: paste/drop/URL ingestion, grid, reorder, lightbox
    McpPage.tsx          MCP catalogue, schema-driven tool runner, activity feed
  src/lib/
    color.ts             conversions (hex/rgb/lab/hsl), deltaE, contrast ink, naming
    quantize.ts          median-cut quantiser + perceptual (deltaE) merge
    extract.ts           ImageData -> { primary, secondary }
    image.ts             load / downscale / crop / thumbnail / eyedropper sampling
    export.ts            .ase .aco .css .json .gpl encoders + download helper
    paletteWorker.ts     main-thread client for the worker (with sync fallback)
    api.ts               typed backend client + proxied() helper
    handoff.ts           the cross-tool vocabulary (Tab, Handoff, Restore, formatters)
    board.ts             client-side board ingestion (file -> dataUrl + thumb + palette)
  src/workers/quantize.worker.ts
  src/components/        ImageStage, PalettePanel, Swatch, Toolbar, ExportMenu,
                         SaveDialog, CollectionsDrawer, FontPreview,
                         BoardCard, Lightbox, SchemaForm
  test/core.test.ts      vitest unit tests
  test/smoke.mjs         Playwright E2E across every tab
  test/fixture-site.mjs  a throwaway website the smoke test scrapes
  test/font-fixture.mjs  in-process WOFF container generator

mcp/                     stdio MCP server, run with tsx (no build step)
  bin/designtools-mcp.mjs  launcher an MCP client spawns
  src/client.ts          typed HTTP client for the backend — the server owns no state
  src/shape.ts           payload shaping (strip base64 previews, hex -> Swatch)
  src/index.ts           tool + resource registrations
  test/shape.test.ts     node:test unit tests
```

## Data flow

**Palette.** Image arrives (drop/paste/file/hand-off) → `image.ts:toCanvas` makes a
native-res canvas (source of truth for picks) → `toImageData` downscales to ≤256px
(optionally a crop region) → `paletteWorker.extractAsync` transfers pixels to the
worker → `extract.ts:extractPalette` → `quantize.ts` median-cut → `mergeSimilar`
(CIE76 deltaE < 12) → sorted by population, split into primary/secondary.

Eyedropper/crop math lives in `ImageStage.tsx` in **normalised 0..1 coords**, so it
is resolution-independent; converted to native pixels only when sampling.

**Images.** `POST /api/scrape/images` fetches the page, runs `collectImageUrls`
(the images.py algorithm), optionally mines linked stylesheets for `url()`, then
*actually fetches* each candidate through `pooled()` to get true dimensions
(`imageSize.ts`) and byte size before filtering and ranking.

**Extract.** Browser engine: `browser.ts:deepScan` loads the page, records every
response whose resourceType is `font` (or that looks like one), scrolls to trigger
lazy loads, then runs `PAGE_PROBE` to collect computed colours weighted by rendered
area, `:root` tokens, used font stacks and readable stylesheet text. `extract.ts`
refetches cross-origin sheets server-side (their text isn't readable in-page) to
recover `@font-face` metadata, matches it to the captured URLs, and blends three
evidence sources into one palette.

**Board.** Two ingestion paths that share one row shape, split by who owns the
decode. *Paste/drop* is entirely client-side: `board.ts prepareFile` reads the
file, decodes it, and reuses Palette's own machinery (`toCanvas` → `makeThumb` →
`extractAsync`) to produce a thumbnail and palette, then POSTs all of it with the
bytes — the server writes a blob and inserts, no decoding at all. *A page URL* is
server-side: `ingest()` inserts the row as `status:'capturing'` and returns, then
`runCapture()` runs detached, `captureShot()`s the page in Chrome and `UPDATE`s
the row. The client polls `/api/boards/:id` while anything is capturing.

`analyseImage` is the odd one: Chrome is the only image decoder in the stack, so
it doubles as the thumbnailer for anything the client didn't prepare (remote
`imageUrl`s, MCP additions). It draws into a canvas in `about:blank` and returns
a thumb plus 32-level colour buckets, which `swatchesFromBuckets` feeds through
`buildSitePalette`. No Chrome means no thumbnail, not a failed add.

**MCP.** `mcp/` is a second front end over the same HTTP API — it owns no state
and never touches Postgres, so an agent's changes appear in a running UI
immediately. Its one hard rule is in `shape.ts`: base64 previews are stripped
from every text result, because a board's worth of thumbnails is hundreds of
thousands of tokens. `view_board_item` is the only path that returns an image.

**The MCP tab** answers two different questions with two different mechanisms.
*What can agents do* comes from `lib/mcpClient.ts`, which spawns
`mcp/bin/designtools-mcp.mjs` and talks to it as a real MCP client — so the
catalogue and the Run button drive the same protocol an agent does and cannot
drift from the tool definitions. *What did agents do* can't work that way: agents
run their own copy of the server, so `guard()` in `mcp/src/index.ts` reports every
call to `POST /api/mcp/activity`. That report is fire-and-forget and never
awaited — a row can land a moment after the call returns, which is why the feed
also polls.

**Blob GC.** Deleting a board deletes rows, never bytes: blobs are
content-addressed, so one file can back rows on several boards. Instead of
refcounting, `prune.ts` sweeps — anything no `board_items.blob` points at, and
older than `PRUNE_GRACE_MS`, is deleted. The grace window is load-bearing: a blob
is written *before* the row that references it, so a sweep landing mid-ingest
would otherwise delete an image that is about to be used. Runs 30s after boot and
every 6h, unref'd, with every error swallowed.

**History.** Both URL-driven tools call `onScanned()` on success, which POSTs the
whole result to `/api/scans`. Reopening one goes the other way: `App.openScan` fetches
the payload and sets a `Restore`, which the owning page consumes in an effect. The
upsert is keyed on `(kind, url)`, so re-scanning refreshes an entry instead of
duplicating it, and writes prune to `HISTORY_LIMIT`.

## Conventions & gotchas

- **Colours are `Swatch` objects** `{ hex, rgb, population, ratio, name }`. Site
  colours extend that with `{ properties, role }`. The DB stores the base five (see
  `collections.ts cleanSwatches`); keep them in sync if you add fields.
- **Two colour implementations exist on purpose.** `frontend/src/lib/color.ts` runs
  per-pixel in a worker; `backend/src/lib/palette.ts` is its server-side twin. If you
  change `colorName`, `deltaE` or the merge threshold, change both or the same site
  will name colours differently depending on which tool found them.
- **Weighting is share-based, not additive.** `extract.ts` normalises design tokens
  (`TOKEN_SHARE`) and raw CSS colours (`CSS_SHARE`) to a fixed fraction of the
  rendered total via `scaleToShare`. This matters: a design system with 700 tokens or
  a 2 MB stylesheet would otherwise outvote everything actually on screen.
- **CSS colour mining is deliberately conservative.** Bare keywords (`red`) are only
  read inside colour-ish properties, never when a word or hyphen touches them
  (`var(--color-red-500)` is not red), and **at-rule preludes are stripped** —
  Tailwind emits `@supports (color:color-mix(in lab, red, red))` hundreds of times,
  which is enough to hand a site a bright red "brand" colour. There are unit tests
  for all three; keep them passing.
- **Board pixels never go in Postgres.** Originals are content-addressed files
  under `backend/.data/blobs` (`BLOB_DIR` to move it); the row keeps metadata and
  a ~520px JPEG data URL. So: listing a board is one cheap query, `/api/blobs/:key`
  is `immutable`-cacheable, and identical bytes added twice cost one file. Deleting
  a board deletes rows, **not** blobs — they may be shared, and pruning is a
  housekeeping job nobody has written yet.
- **`isBlobKey` is a security boundary, not a tidiness check.** Its value reaches
  `readFile`. Keep it a strict `^[0-9a-f]{64}(\.ext)?$` match; there are tests for
  traversal attempts.
- **Trust the `Content-Type` over `imageSize()` when adding a remote image.**
  `imageSize` sniffs `<svg` anywhere in the first 4 KB, so any HTML page with an
  inline icon "is" an SVG. A URL that 200s with an error page must not become a
  board image.
- **Activity logging must never be awaited.** `guard()` fires the report and
  returns; a tool call must not get slower, or fail, because the feed is down.
  The cost is that a row can appear a beat after the call — the tab polls.
- **The MCP tab spawns a real server process.** `mcpClient.ts` keeps one child
  alive and reconnects if it dies. Don't reimplement the tool list in the
  frontend: the whole point is that it can't drift from `mcp/src/index.ts`.
- **`Handoff` and `Restore` are different things.** A hand-off moves a *result*
  between tools (an image into Palette). A restore rehydrates a tool from its own
  history and must never re-fetch. Don't collapse them.
- **Auto-save is fire-and-forget.** `recordScan` swallows its errors on purpose:
  history is a convenience and must never interrupt or fail the result the user is
  looking at. Backend state is surfaced in the drawer instead.
- **Screenshots live in `scans.thumb`, not in `payload`.** The list endpoint never
  selects `payload`, so the drawer renders without pulling megabytes of scan results.
- **Watch for backticks in `db.ts`.** `SCHEMA` is a template literal; a backtick in
  a SQL comment terminates the string and the failure surfaces as an esbuild syntax
  error at startup, not a SQL error.
- **Everything remote is proxied.** Never point an `<img>` or `FontFace` at a remote
  URL directly: `/api/proxy` keeps it same-origin so canvases stay readable and the
  FontFace API accepts the file. Use `proxied()` from `lib/api.ts`.
- **`page.evaluate` scripts are strings, wrapped in an IIFE** (`(() => {...})()`).
  Playwright treats a string as an *expression*; an un-invoked arrow function
  evaluates to a non-serializable value and you silently get `undefined`. They're
  strings rather than closures so tsc doesn't need DOM globals in the backend.
- **The loupe must stay outside `.canvas-frame`** (which is `overflow:hidden` for the
  crop dim + rounded corners). It lives in `.canvas-wrap`.
- **All five pages stay mounted**, hidden with `.page--hidden`. A 6-second site scan
  or a board screenshot must survive a tab switch. Consequences: page-level `window`
  listeners are gated on an `active` prop (the board's capture poll deliberately is
  *not*), and any DOM query (including in tests) must be scoped to
  `main:not(.page--hidden)` or it will match a hidden tab's copy.
- **No CSS framework** — hand-written `styles.css` with CSS variables. Dark, precise
  design-tool aesthetic; accent `--accent` (#ff5470).
- Backend **auto-migrates on boot** and is idempotent; there is no separate migration
  step. New columns go in `db.ts SCHEMA` as additive `ADD COLUMN IF NOT EXISTS`.
- Adobe formats are hand-rolled big-endian binary in `export.ts`. `.ase` is the
  primary export; `.aco` writes v1 (unnamed) + v2 (named) blocks. Both are covered by
  round-trip unit tests — **if you touch the encoders, run the tests**, a wrong byte
  silently breaks the Photoshop import.
- **Private hosts are allowed by default** (`http.ts BLOCK_PRIVATE_HOSTS`) so the
  tools work against your own dev server. The guard exists for when the backend is
  exposed; don't flip the default without a reason.
- **`kill_port` must stay scoped to `-sTCP:LISTEN`.** A bare `lsof -ti tcp:PORT`
  also matches every *client* connected to that port, so `./dev restart` would
  kill the browser tab on :5180 — or the menu bar launcher, whose health probe
  keeps a connection alive. It presents as the launcher vanishing on restart.
- **The launcher is a GUI client of `./dev`**, so `dev` must stay non-interactive
  and must background its servers: a `read -p` anywhere in `start` hangs an app
  that has no stdin. It runs `./dev` through `zsh -lc` because a Finder-launched
  app inherits a bare PATH with no `node` or `docker`, and it tees that output to
  `.dev/launcher.log` — the failures that matter happen before `backend.log` exists.

## Testing

```bash
cd backend  && npm test          # node:test — css/palette/html/imageSize/zip/blobs
cd frontend && npm test          # vitest — color, quantize, extract, ASE/ACO
cd mcp      && npm test          # node:test — MCP payload shaping
cd frontend && npm run test:smoke # E2E across every tab (needs ./dev start)
npm run typecheck                # in all three
```

`test:smoke` needs `./dev start` running. It generates PNG fixtures in-process
(`test/fixtures.mjs`, a tiny zlib PNG encoder) and serves a fixture website on
:5199 (`test/fixture-site.mjs`) so the scraper and extractor are exercised against
real HTTP without touching the live internet.

The WOFF files that fixture serves are **container fixtures** — valid signature,
header, table directory and compressed tables, but no glyph outlines. They prove
discovery, capture and bundling; they will not rasterise, so don't write a test that
asserts rendered text.

## Extending

- **New export format** → encoder in `export.ts`, then a row in `ExportMenu.tsx`.
- **Tune palette feel (images)** → `extract.ts` (`primaryCount`/`secondaryCount`) and
  the merge threshold (`quantize.ts mergeSimilar`, default deltaE 12).
- **Tune palette feel (sites)** → `palette.ts buildSitePalette` (threshold, counts)
  and the share constants in `routes/extract.ts`.
- **New image discovery source** → `html.ts collectImageUrls`, and add it to the
  smoke test's fixture page so the `discovery sources` assertion covers it.
- **New persisted field** → migrate in `db.ts`, validate in `routes/collections.ts`,
  surface in `api.ts` + `CollectionsDrawer.tsx`.
- **New recordable tool** → add its kind to `routes/scans.ts KINDS`, a `Restore`
  variant in `handoff.ts`, and a branch in `App.openScan`.
- **New board item source** → a branch in `routes/boards.ts ingest()` (return a
  row; never throw, a batch paste must not lose eleven images to one bad URL) and,
  if agents should reach it, an entry in `add_to_board`'s schema in `mcp/src/index.ts`.
- **New MCP tool** → `registerTool` in `mcp/src/index.ts`, wrapped in `guard()`, and
  a call on `mcp/src/client.ts`. Strip base64 out of anything you return.

The smoke test creates and deletes **its own** board rather than wiping boards, so
it can count cards exactly without destroying real references. Keep it that way.

## Ports: frontend 5180 · backend 3031 · Postgres 5544. Change them in `dev`, `vite.config.ts`, `docker-compose.yml`.
