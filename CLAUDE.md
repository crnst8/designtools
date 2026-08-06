# Design Tools — architecture & agent notes

Three tools in one app: **Palette** (image → colours), **Images** (page → image
files), **Extract** (site → colours + font files). Read this before changing things.

Palette is client-heavy — all image processing happens in the browser. Images and
Extract are backend-heavy, because they need to make cross-origin requests and, for
Extract, drive a real browser.

## Layout

```
dev                      orchestrator script (start|stop|restart|status|logs)
docker-compose.yml       Postgres 16 (host port 5544 -> 5432)

backend/                 Fastify, port 3031, run with tsx (no build step)
  src/db.ts              pool + idempotent migrate() on boot
  src/index.ts           app wiring + route registration
  src/routes/
    collections.ts       saved palettes (shared by all three tools)
    assets.ts            /api/proxy (CORS-free asset fetch) + /api/bundle (zip)
    scrape.ts            /api/scrape/images — the old images.py, as an API
    extract.ts           /api/extract/site — both engines live here
    scans.ts             /api/scans — auto-saved scrape + extraction history
  src/lib/
    http.ts              outbound fetch: UA, size caps, timeouts, pooled(), host guard
    html.ts              regex tag-scanner: image discovery, stylesheet links, preloads
    css.ts               colour mining, @font-face parsing, font stacks, @import
    palette.ts           weighted observations -> ranked Swatch[] (server-side twin of the client's extract.ts)
    browser.ts           headless-Chrome engine via playwright-core
    imageSize.ts         dimension sniffing from file headers (no native deps)
    zip.ts               store-only ZIP writer
  test/css.test.ts       node:test unit tests for the parsing/aggregation libs

frontend/                Vite + React + TS, port 5180, proxies /api -> :3031
  src/App.tsx            shell: tabs, hand-offs, collections drawer, toasts
  src/pages/
    PalettePage.tsx      state owner for image/palette/mode/picks/crop
    ImagesPage.tsx       scrape form, result grid, selection, zip
    ExtractPage.tsx      scan form, palette, tokens, font cards
  src/lib/
    color.ts             conversions (hex/rgb/lab/hsl), deltaE, contrast ink, naming
    quantize.ts          median-cut quantiser + perceptual (deltaE) merge
    extract.ts           ImageData -> { primary, secondary }
    image.ts             load / downscale / crop / thumbnail / eyedropper sampling
    export.ts            .ase .aco .css .json .gpl encoders + download helper
    paletteWorker.ts     main-thread client for the worker (with sync fallback)
    api.ts               typed backend client + proxied() helper
    handoff.ts           the cross-tool vocabulary (Tab, Handoff, Restore, formatters)
  src/workers/quantize.worker.ts
  src/components/        ImageStage, PalettePanel, Swatch, Toolbar, ExportMenu,
                         SaveDialog, CollectionsDrawer, FontPreview
  test/core.test.ts      vitest unit tests
  test/smoke.mjs         Playwright E2E across all three tools
  test/fixture-site.mjs  a throwaway website the smoke test scrapes
  test/font-fixture.mjs  in-process WOFF container generator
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
- **All three pages stay mounted**, hidden with `.page--hidden`. A 6-second site scan
  must survive a tab switch. Consequences: page-level `window` listeners are gated on
  an `active` prop, and any DOM query (including in tests) must be scoped to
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

## Testing

```bash
cd backend  && npm test          # node:test — css/palette/html/imageSize/zip
cd frontend && npm test          # vitest — color, quantize, extract, ASE/ACO
cd frontend && npm run test:smoke # E2E across all three tools (needs ./dev start)
npm run typecheck                # in both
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

## Ports: frontend 5180 · backend 3031 · Postgres 5544. Change them in `dev`, `vite.config.ts`, `docker-compose.yml`.
