<center>
  <img src="docs/logo.png" width=50px alt="cascade" />

# design tools


### A quick & easy tool to extract design elements from URLs or images.

  <img src="docs/screenshot_bandcamp.png" width=720px alt="cascade" />

 </center>
  <br />







 

# Quick start

Requires Docker (for Postgres), Node 20+, and Google Chrome (for the extractor's
browser engine — it falls back gracefully if Chrome is missing).

```bash
./dev start      # Postgres in Docker + backend + frontend, installs deps on first run
```

Open **http://localhost:5180**.

```bash
./dev stop       # stop everything
./dev restart    # stop then start
./dev status     # what's running
./dev logs       # tail backend + frontend logs
```

### Menu bar launcher

If you'd rather not touch a terminal:

```bash
./launcher/build.sh      # produces "Design Tools.app" at the repo root
```

Open the app and the whole stack comes up behind a menu bar icon — Postgres,
backend, frontend. The menu gives you **Open in Browser**, **Open Terminal**,
**View Logs**, **Restart** and **Stop Servers**; **Quit** shuts the stack down,
so nothing is left holding a port. The icon reflects live state, polled from the
ports themselves: filled palette = running, warning = a service is down.

`/Design Tools.app/` is a **gitignored build artifact** — it records this
checkout's absolute path — so re-run `build.sh` after moving the repo or editing
`launcher/main.swift`. The launcher writes its own copy of `./dev`'s output to
`.dev/launcher.log`; that's the file to read when a start fails, because those
errors happen before `backend.log` exists.

---

| Tab | What it does |
| --- | --- |
| **Palette** | Drop/paste an image → extract its palette, eyedrop exact colours, crop a region, export to Photoshop |
| **Images** | Paste a page URL → pull every image off it, filter by real dimensions, download as `.zip` |
| **Extract** | Paste a site URL → get its colour palette, design tokens, and the actual webfont files |
| **Board** | Paste/drop screenshots, or a URL → full-page capture, all organised on a moodboard |
| **MCP** | What agents can do, and what they did — tool catalogue, live runner, call feed |

Plus an [**MCP server**](./mcp/README.md) so agents can read and build boards,
palettes and extractions themselves.

--- 

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| `⌘1` … `⌘5` | Switch tool |
| `G` | Toggle Collections |
| `⌘V` | Paste image from clipboard (Palette, Board) |
| `←` `→` `Esc` | Step / close the board lightbox |
| `I` | Eyedropper mode |
| `C` | Crop mode |
| `⌘S` | Save palette |
| `Esc` | Clear crop / close panels |

## Ports

| Service | URL |
| --- | --- |
| Frontend (Vite) | http://localhost:5180 |
| Backend (Fastify) | http://localhost:3031 |
| Postgres | localhost:5544 |
| MCP server | stdio — `mcp/bin/designtools-mcp.mjs` |

<br />

# How it works

## Palette

Paste or drop an image and the palette appears in ~tens of milliseconds. Colour
quantisation (median-cut + perceptual merge) runs in a web worker on a 256px
downscale, so it never blocks the UI; the full-resolution image is kept only for
pixel-accurate eyedropping.

Export to:

- `.ase` (**Adobe Swatch Exchange**) — imports into Photoshop / Illustrator / InDesign as a named swatch library
- `.aco` (Photoshop Color Swatches) — loads into the Swatches panel
- `CSS` custom properties
- `JSON`
- GIMP `.gpl`
- plaintext `#HEX` list

## Images

Finds `<img>`, `srcset`, lazy-load attributes (`data-src` and friends), gallery
links that point at a full-size file, Open Graph / Twitter card art, favicons,
video posters and CSS `background-image` URLs — including inside linked
stylesheets.

Every candidate is then actually fetched, so the grid shows **real** dimensions
and file size rather than whatever the markup claimed. Filter by minimum size,
restrict to the page's own domain, select what you want and download a `.zip`.

Images render through the backend proxy, which means the canvas stays untainted —
that's why "Palette" works on a remote image without a CORS error.

## Extract

Two engines:

**Browser** (default) loads the page in headless Chrome. It watches the network
for font requests, so you get the font files the site *actually loads* — including
ones injected by JS or hidden behind `@import` chains — and it weights each colour
by how much of the rendered page it covers. Takes ~3–8s.

**Static** fetches the HTML and stylesheets and mines them as text. ~1s, but blind
to anything JavaScript injects. The browser engine falls back to this automatically
if Chrome is unavailable or the scan fails.

You get:

- a palette ranked by on-screen area, with each colour labelled by role (surface / text / accent / border)
- the `:root` custom properties the site declares — its design tokens, with values
- every font file, grouped by family, **previewed in the actual typeface** (the file is loaded through the proxy and rendered with the FontFace API)
- the declared `font-family` stacks with the share of rendered text each one sets
- one-click `.zip` of all font files

> Fonts and colours are pulled for reference. Check the licence before shipping
> someone else's typeface.

## Board

A moodboard built for speed. Three ways in, all one gesture:

- **⌘V** anywhere on the tab drops a clipboard screenshot straight on
- **drag and drop** image files onto the page
- **type a URL** and get a full-page screenshot of it

Pasted and dropped images are decoded, thumbnailed and quantised *in the browser*
— the card is on the board before the upload finishes, and the server never has
to decode anything. Page captures cost a few seconds, so the card appears
immediately as a live placeholder and fills itself in when the screenshot lands.

Every reference carries the palette pulled from it, and **Board palette** merges
them all into one ranked set for the board as a whole. Drag to reorder, click for
a lightbox, send any item to Palette, or download the lot as a `.zip`.

Originals live on disk in a content-addressed store (`backend/.data/blobs`) —
Postgres only holds metadata and a small preview, so a 300-item board opens in
one cheap query.

## Agents (MCP)

```bash
claude mcp add designtools -- node "$PWD/mcp/bin/designtools-mcp.mjs"
```

Agents get boards (including `view_board_item`, which hands back the actual
picture), saved palettes, site extraction and image scraping. Same API as the
UI, so both see the same data live. See [`mcp/README.md`](./mcp/README.md).

The **MCP tab** is the control surface for it:

- **status** — is the server reachable, what version, how many tools; plus the
  install command to copy
- **catalogue** — every tool with its real schema, read-only and destructive
  ones flagged
- **runner** — fill in a tool's arguments and run it for real. The backend keeps
  a live MCP *client* attached to a spawned copy of the server, so this drives
  the same protocol an agent does — it can't drift from the tool definitions
- **activity** — every call from every client (agents and the runner alike),
  with arguments, duration and result

It's also where you sweep unreferenced board blobs (**Prune**, with a dry run
first). That happens automatically 30s after boot and every 6 hours anyway;
blobs younger than an hour are always spared, because a blob is written just
before the row that references it.



## Notes

Private and LAN addresses are reachable by default, so you can point the tools at
your own dev server. Set `BLOCK_PRIVATE_HOSTS=1` if you ever expose the backend
beyond localhost.

Only scrape what you have the right to. Check a site's terms of use and don't
hammer servers.

See [`CLAUDE.md`](./CLAUDE.md) for architecture and contributor/agent notes.
