---
name: design-tools
description: >-
  Orientation for the "design" repo (Design Tools) — a local macOS-oriented web
  app that extracts design elements from URLs and images: colour palettes,
  image files, webfonts and design tokens, plus a moodboard and an MCP server
  exposing the same API to agents. Five tabs in one app (Palette, Images,
  Extract, Board, MCP), Fastify backend + Vite/React frontend + Postgres, with a
  macOS menu-bar launcher. Consult this skill BEFORE reading or changing code
  here, and whenever a request touches: colour extraction or the two
  implementations that must stay in sync, image scraping or the proxy/bundle
  routes, site extraction or the headless-Chrome engine, boards or the
  content-addressed blob store, the MCP server or the MCP tab, the launcher app,
  `./dev` lifecycle, the smoke test, or the handoff/restore vocabulary. It says
  what the app is, how data flows, where each concern lives, and the
  conventions and traps — it does NOT restate current code; read the named file
  for implementation detail.
---

# Design Tools

A local web app for extracting design elements from URLs and images — colour
palettes, image files, webfonts and design tokens — plus a moodboard (Board)
and an MCP server that exposes the same API to agents. Five tabs in one app:
**Palette**, **Images**, **Extract**, **Board**, **MCP**.

`CLAUDE.md` at the repo root is the architecture reference; read it before
changing things. This skill is the index.

## Run it

```sh
./dev start        # Postgres in Docker + backend + frontend; UI at :5180
./dev stop | restart | status | logs
```

Backend Fastify on :3031 (tsx, no build step). Frontend Vite + React + TS on
:5180 (proxies `/api` → :3031). MCP server is stdio via tsx. Postgres 16 in
Docker (`designtools-db`, host port 5544). The menu-bar launcher is built from
`launcher/` into a gitignored `Design Tools.app` at the repo root — a GUI
client of `./dev`.

## Tests

```bash
cd backend  && npm test            # node:test — css/palette/html/imageSize/zip/blobs
cd frontend && npm test            # vitest — color, quantize, extract, ASE/ACO
cd mcp      && npm test            # node:test — MCP payload shaping
cd frontend && npm run test:smoke  # E2E across every tab (needs ./dev start)
npm run typecheck                  # in all three
```

`test:smoke` needs `./dev start` running; it serves a fixture site on :5199 so
the scraper/extractor run against real HTTP without the live internet. The WOFF
fixtures are container fixtures — valid structure, no glyphs; don't assert
rendered text.

## Where each concern lives

| Concern | File |
|---|---|
| App shell, tabs, hand-offs, collections drawer | `frontend/src/App.tsx` |
| Palette state + crop/eyedropper | `frontend/src/pages/PalettePage.tsx`, `components/ImageStage.tsx` |
| Client colour math (worker, per-pixel) | `frontend/src/lib/color.ts`, `quantize.ts`, `extract.ts` |
| Server colour twin | `backend/src/lib/palette.ts` |
| Image scraping (page → files) | `backend/src/routes/scrape.ts`, `lib/html.ts`, `lib/http.ts` |
| Site extraction (page → palette + fonts) | `backend/src/routes/extract.ts`, `lib/browser.ts` (deepScan) |
| Boards + content-addressed blobs | `backend/src/routes/boards.ts`, `lib/blobs.ts`, `lib/prune.ts` |
| Proxy + bundle (zip) routes | `backend/src/routes/assets.ts`, `lib/zip.ts` |
| Auto-saved history | `backend/src/routes/scans.ts` |
| MCP server (stdio) | `mcp/` (`index.ts` tools, `shape.ts` payload) |
| MCP tab (live tool runner) | `frontend/src/pages/McpPage.tsx`, `backend/lib/mcpClient.ts` |
| Menu bar launcher | `launcher/main.swift`, `launcher/build.sh` |
| DB schema + idempotent migrate | `backend/src/db.ts` (SCHEMA template literal) |

## Conventions & gotchas

- **Two colour implementations must stay in sync.** `frontend/src/lib/color.ts`
  and `backend/src/lib/palette.ts` — changing `colorName`, `deltaE` or the
  merge threshold requires changing both, or the same site names colours
  differently depending on which tool found them.
- **Colours are `Swatch` objects** `{ hex, rgb, population, ratio, name }`; site
  colours extend with `{ properties, role }`. DB stores the base five.
- **Board pixels never go in Postgres.** Originals are content-addressed files
  under `backend/.data/blobs` (`BLOB_DIR` to move it); rows hold metadata + a
  ~520px JPEG preview. Deleting a board deletes rows, **not** blobs — blobs are
  shared and pruned by `prune.ts` (`PRUNE_GRACE_MS` is load-bearing: a blob is
  written before the row referencing it).
- **`isBlobKey` is a security boundary** (reaches `readFile`): keep it a strict
  `^[0-9a-f]{64}(\.ext)?$` match; traversal tests exist.
- **Everything remote is proxied** — never point an `<img>` or `FontFace` at a
  remote URL; use `/api/proxy` / `proxied()` from `lib/api.ts`.
- **`page.evaluate` scripts are strings wrapped in an IIFE** `(() => {...})()`
  — an un-invoked arrow silently evaluates to `undefined`.
- **All five pages stay mounted**, hidden via `.page--hidden`; scope DOM queries
  to `main:not(.page--hidden)`. Page-level window listeners are gated on an
  `active` prop (the board capture poll deliberately is not).
- **Backend auto-migrates idempotently on boot** — additive
  `ADD COLUMN IF NOT EXISTS` in `db.ts SCHEMA`. Watch for backticks in that
  template literal.
- **Weighting is share-based, not additive** (`scaleToShare`); CSS colour mining
  is deliberately conservative (bare keywords only in colour-ish properties,
  at-rule preludes stripped — Tailwind's `@supports` would otherwise hand a site
  a bright red brand colour). Unit tests cover all three; keep them passing.
- **Trust `Content-Type` over `imageSize()`** when adding remote board images —
  the sniffer treats inline `<svg>` in HTML as SVG.
- **Activity logging / auto-save are fire-and-forget** — never awaited.
  Screenshots live in `scans.thumb`, never in `payload`.
- **`Handoff` ≠ `Restore`:** a hand-off moves a *result* between tools; a
  restore rehydrates a tool from its own history and must never re-fetch.
- **The MCP tab spawns a real server process** — don't reimplement the tool list
  in the frontend; it must not drift from `mcp/src/index.ts`. MCP owns no state
  and never touches Postgres; `shape.ts` strips base64 previews from every text
  result.
- **The loupe must stay outside `.canvas-frame`** (overflow:hidden for crop
  dim + rounded corners); it lives in `.canvas-wrap`.
- **Adobe `.ase`/`.aco` encoders are hand-rolled big-endian binary** — run the
  round-trip unit tests if you touch them.
- **Private hosts are allowed by default** (`BLOCK_PRIVATE_HOSTS` off) so the
  tools work against your own dev server; the guard exists for when the backend
  is exposed. Don't flip the default without a reason.
- **`kill_port` must stay scoped to `-sTCP:LISTEN`** — a bare `lsof -ti tcp:PORT`
  kills connected clients (browser tab, launcher probe). The launcher vanishes
  on restart if you break this.
- **`dev` must stay non-interactive** (no `read -p`) — the launcher runs it with
  no stdin.
- **No CSS framework** — hand-written `styles.css`, dark design-tool aesthetic,
  accent `--accent` (#ff5470).
- The smoke test creates and deletes **its own** board, never real data.

## Environment (key names only)

Backend: `DATABASE_URL`, `PORT` (3031), `BLOCK_PRIVATE_HOSTS` (default 0),
`BLOB_DIR`, `MCP_ENTRY`. MCP: `DESIGN_TOOLS_API`, `MCP_CLIENT_LABEL`. Smoke
test: `URL`, `API`. Ports: frontend 5180, backend 3031, Postgres 5544, fixture
site 5199 (change in `dev`, `vite.config.ts`, `docker-compose.yml`). External:
Google Chrome (headless, optional — extractor falls back to a static engine),
the MCP server over stdio, the macOS launcher (`swiftc` / `xcode-select`).

## Keeping this skill current

Update it when the repo's **shape** changes, not when code changes: a new tab
or page, a new route or backend lib, a changed colour/Swatch contract, a new
board source or MCP tool, a changed port or env var, a new gotcha. Point at
files; never paste code into the skill.