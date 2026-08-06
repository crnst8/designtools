// A tiny throwaway website for the smoke test to scrape and extract from.
// Serving it locally keeps the test hermetic — no live sites, no flake.
//
// It deliberately exercises the awkward cases: srcset, a lazy-load attribute,
// a CSS background image, an OG meta image, a :root token block and a real
// @font-face pointing at a genuine WOFF file.

import { createServer } from "node:http";
import { bandedPNG, blocksPNG } from "./fixtures.mjs";
import { minimalWOFF } from "./font-fixture.mjs";

const PAGE = (origin) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Fixture Studio</title>
<meta property="og:image" content="${origin}/og.png">
<link rel="stylesheet" href="${origin}/site.css">
<link rel="preload" as="font" type="font/woff" href="${origin}/preloaded.woff" crossorigin>
</head>
<body>
  <header class="hero">
    <h1>Fixture Studio</h1>
    <p class="lede">We make things that are mostly rectangles.</p>
  </header>
  <main>
    <img src="${origin}/bands.png" srcset="${origin}/bands.png 400w, ${origin}/blocks.png 1200w" alt="">
    <img data-src="${origin}/lazy.png" alt="">
    <a href="${origin}/full.png"><img src="${origin}/bands.png" alt=""></a>
    <div class="panel">Panel with a background image.</div>
    <p class="note">Small print in the muted colour.</p>
  </main>
</body>
</html>`;

const CSS = (origin) => `
:root {
  --brand: #ff5470;
  --brand-deep: #b3243c;
  --ink: #101018;
  --paper: #fdfbf7;
  --radius: 12px;
}
@font-face {
  font-family: "Fixture Sans";
  font-style: normal;
  font-weight: 400;
  font-display: swap;
  src: url("${origin}/fixture-regular.woff") format("woff");
}
@font-face {
  font-family: "Fixture Sans";
  font-style: normal;
  font-weight: 700;
  src: url("${origin}/fixture-bold.woff") format("woff");
}
body { margin: 0; background: var(--paper); color: var(--ink); font-family: "Fixture Sans", Georgia, serif; }
.hero { background: var(--brand); color: #ffffff; padding: 120px 40px; }
.hero h1 { font-size: 64px; margin: 0; font-family: "Fixture Sans", sans-serif; }
.lede { font-size: 22px; color: #ffe3e8; }
main { padding: 40px; background: var(--paper); min-height: 700px; }
.panel {
  background-image: url("${origin}/panel-bg.png");
  background-color: #0d9488;
  color: #ffffff;
  padding: 60px;
  border: 3px solid var(--brand-deep);
  border-radius: var(--radius);
}
.note { color: #6b7280; font-size: 13px; }
img { max-width: 320px; display: block; margin: 16px 0; }
`;

const png = { "content-type": "image/png" };

export function startFixtureSite(port = 5199) {
  const bands = bandedPNG();
  const blocks = blocksPNG();
  const regular = minimalWOFF();
  const bold = minimalWOFF();
  const preloaded = minimalWOFF();

  const server = createServer((req, res) => {
    const origin = `http://127.0.0.1:${port}`;
    const path = (req.url ?? "/").split("?")[0];
    const send = (status, headers, body) => {
      res.writeHead(status, headers);
      res.end(body);
    };

    switch (path) {
      case "/":
        return send(200, { "content-type": "text/html; charset=utf-8" }, PAGE(origin));
      case "/site.css":
        return send(200, { "content-type": "text/css" }, CSS(origin));
      case "/bands.png":
      case "/lazy.png":
      case "/og.png":
      case "/panel-bg.png":
        return send(200, png, bands);
      case "/blocks.png":
      case "/full.png":
        return send(200, png, blocks);
      case "/fixture-regular.woff":
        return send(200, { "content-type": "font/woff" }, regular);
      case "/fixture-bold.woff":
        return send(200, { "content-type": "font/woff" }, bold);
      case "/preloaded.woff":
        return send(200, { "content-type": "font/woff" }, preloaded);
      default:
        return send(404, { "content-type": "text/plain" }, "not found");
    }
  });

  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => resolve({ server, origin: `http://127.0.0.1:${port}` }));
  });
}
