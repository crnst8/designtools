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

---

| Tab | What it does |
| --- | --- |
| **Palette** | Drop/paste an image → extract its palette, eyedrop exact colours, crop a region, export to Photoshop |
| **Images** | Paste a page URL → pull every image off it, filter by real dimensions, download as `.zip` |
| **Extract** | Paste a site URL → get its colour palette, design tokens, and the actual webfont files |

--- 

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| `⌘1` `⌘2` `⌘3` | Switch tool |
| `G` | Toggle Collections |
| `⌘V` | Paste image from clipboard (Palette) |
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



## Notes

Private and LAN addresses are reachable by default, so you can point the tools at
your own dev server. Set `BLOCK_PRIVATE_HOSTS=1` if you ever expose the backend
beyond localhost.

Only scrape what you have the right to. Check a site's terms of use and don't
hammer servers.

See [`CLAUDE.md`](./CLAUDE.md) for architecture and contributor/agent notes.
