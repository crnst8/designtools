import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseColor, collectColors, collectFontFaces, collectFontStacks, collectImports, primaryFamily,
} from "../src/lib/css.ts";
import { buildSitePalette } from "../src/lib/palette.ts";
import { collectImageUrls, largestFromSrcset, stylesheetLinks, fontPreloads } from "../src/lib/html.ts";
import { imageSize } from "../src/lib/imageSize.ts";
import { makeZip, uniqueName } from "../src/lib/zip.ts";
import { familyFromFilename, familyFromUrl, weightFromFilename } from "../src/routes/extract.ts";

// ------------------------------------------------------------------ colour ----

test("parseColor handles hex, functional and named notations", () => {
  assert.deepEqual(parseColor("#ff5470"), { rgb: [255, 84, 112], alpha: 1 });
  assert.deepEqual(parseColor("#f57"), { rgb: [255, 85, 119], alpha: 1 });
  assert.deepEqual(parseColor("#ff547080")?.rgb, [255, 84, 112]);
  assert.equal(Math.round((parseColor("#ff547080")?.alpha ?? 0) * 100), 50);
  assert.deepEqual(parseColor("rgb(255, 84, 112)"), { rgb: [255, 84, 112], alpha: 1 });
  assert.deepEqual(parseColor("rgba(255 84 112 / 0.5)"), { rgb: [255, 84, 112], alpha: 0.5 });
  assert.deepEqual(parseColor("hsl(0, 100%, 50%)"), { rgb: [255, 0, 0], alpha: 1 });
  assert.deepEqual(parseColor("rebeccapurple"), { rgb: [102, 51, 153], alpha: 1 });
  assert.equal(parseColor("transparent"), null);
  assert.equal(parseColor("currentColor"), null);
  assert.equal(parseColor("var(--brand)"), null);
});

test("collectColors ignores colour words inside identifiers", () => {
  // Tailwind v4 emits this shape constantly; "red" here is a variable name.
  const hits = collectColors(".a { color: var(--color-red-500); background: #101828 }");
  assert.deepEqual(
    hits.map((h) => h.rgb),
    [[16, 24, 40]],
    "only the literal hex should be picked up"
  );
});

test("collectColors ignores at-rule preludes", () => {
  // A feature probe, not a design decision. Tailwind ships hundreds of these.
  const css = "@supports (color:color-mix(in lab, red, red)){ .b { color: #030712 } }";
  const hits = collectColors(css);
  assert.deepEqual(hits.map((h) => h.rgb), [[3, 7, 18]]);
});

test("collectColors reads bare keywords in colour properties only", () => {
  assert.deepEqual(collectColors(".c { background: teal }").map((h) => h.rgb), [[0, 128, 128]]);
  // `tan` is a real CSS colour, but not when it's a typeface.
  assert.deepEqual(collectColors('.d { font-family: Tan, serif }').map((h) => h.rgb), []);
});

test("collectColors weights design tokens above ordinary declarations", () => {
  const [token] = collectColors(":root { --brand: #ff5470 }");
  const [border] = collectColors(".e { border-color: #ff5470 }");
  assert.ok(token.weight > border.weight);
});

// ----------------------------------------------------------------- palette ----

test("buildSitePalette merges perceptual near-duplicates into the heavier colour", () => {
  const p = buildSitePalette([
    { rgb: [255, 84, 112], weight: 100, property: "background-color" },
    { rgb: [254, 85, 111], weight: 10, property: "background-color" }, // imperceptibly different
    { rgb: [0, 0, 0], weight: 40, property: "color" },
  ]);
  assert.equal(p.all.length, 2);
  assert.equal(p.all[0].hex, "#ff5470");
  assert.equal(p.all[0].population, 110);
});

test("buildSitePalette ranks by weight and reports shares that sum to 1", () => {
  const p = buildSitePalette([
    { rgb: [255, 255, 255], weight: 70, property: "background-color" },
    { rgb: [255, 84, 112], weight: 30, property: "color" },
  ]);
  assert.deepEqual(p.all.map((s) => s.hex), ["#ffffff", "#ff5470"]);
  assert.equal(Math.round(p.all.reduce((n, s) => n + s.ratio, 0)), 1);
});

test("buildSitePalette labels roles from the properties a colour appeared in", () => {
  const p = buildSitePalette([
    { rgb: [255, 255, 255], weight: 50, property: "background-color" },
    { rgb: [17, 17, 17], weight: 40, property: "color" },
    { rgb: [255, 84, 112], weight: 30, property: "--brand" },
  ]);
  const byHex = Object.fromEntries(p.all.map((s) => [s.hex, s.role]));
  assert.equal(byHex["#ffffff"], "background");
  assert.equal(byHex["#111111"], "text");
  assert.equal(byHex["#ff5470"], "accent");
});

// ------------------------------------------------------------------- fonts ----

test("collectFontFaces resolves relative sources and reads descriptors", () => {
  const css = `@font-face {
    font-family: "Fixture Sans";
    font-style: italic;
    font-weight: 700;
    font-display: swap;
    unicode-range: U+0000-00FF;
    src: url("../fonts/fixture.woff2") format("woff2"),
         url(../fonts/fixture.woff) format("woff");
  }`;
  const [face] = collectFontFaces(css, "https://example.com/css/site.css");
  assert.equal(face.family, "Fixture Sans");
  assert.equal(face.style, "italic");
  assert.equal(face.weight, "700");
  assert.equal(face.display, "swap");
  assert.equal(face.unicodeRange, "U+0000-00FF");
  assert.deepEqual(face.src.map((s) => s.url), [
    "https://example.com/fonts/fixture.woff2",
    "https://example.com/fonts/fixture.woff",
  ]);
  assert.deepEqual(face.src.map((s) => s.format), ["woff2", "woff"]);
});

test("collectFontStacks counts declarations and skips @font-face bodies", () => {
  const css = `@font-face { font-family: "Hidden"; src: url(a.woff2) }
               .a { font-family: Inter, sans-serif }
               .b { font-family: Inter, sans-serif }`;
  const stacks = collectFontStacks(css);
  assert.equal(stacks.get("Inter, sans-serif"), 2);
  assert.equal(stacks.has('"Hidden"'), false);
});

test("primaryFamily skips generic keywords", () => {
  assert.equal(primaryFamily('system-ui, "Söhne", sans-serif'), "Söhne");
  assert.equal(primaryFamily("sans-serif"), null);
});

test("filename inference recovers family and weight from hashed asset names", () => {
  assert.equal(familyFromFilename("SourceCodePro-Medium.f5ba3e6a.woff2"), "Source Code Pro");
  assert.equal(weightFromFilename("SourceCodePro-Medium.f5ba3e6a.woff2"), "500");
  assert.equal(weightFromFilename("Inter-Bold.woff2"), "700");
  assert.equal(familyFromFilename("a3f9c81e2b4d.woff2"), null, "pure hashes tell us nothing");
  assert.equal(familyFromFilename("font.woff2"), null, "generic stems are not family names");
});

test("family inference rejects opaque CDN cache keys rather than inventing a name", () => {
  // Google serves Inter as /s/inter/v20/UcCo3FwrK3iLTcviYwYZ8UA3.woff2 — the
  // filename is a cache key, the family is the path segment.
  assert.equal(familyFromFilename("UcCo3FwrK3iLTcviYwYZ8UA3.woff2"), null);
  assert.equal(
    familyFromUrl(
      "https://fonts.gstatic.com/s/inter/v20/UcCo3FwrK3iLTcviYwYZ8UA3.woff2",
      "UcCo3FwrK3iLTcviYwYZ8UA3.woff2"
    ),
    "inter"
  );
  assert.equal(
    familyFromUrl(
      "https://fonts.gstatic.com/s/source-serif-4/v8/pxiSyogzv91QhV44Z.woff2",
      "pxiSyogzv91QhV44Z.woff2"
    ),
    "source serif 4"
  );
  // Self-hosted files keep working through the filename path.
  assert.equal(
    familyFromUrl("https://example.com/f/SourceCodePro-Medium.f5ba3e6a.woff2", "SourceCodePro-Medium.f5ba3e6a.woff2"),
    "Source Code Pro"
  );
});

// -------------------------------------------------------------------- html ----

test("collectImageUrls finds img, srcset, lazy attrs, gallery links and og meta", () => {
  const html = `
    <meta property="og:image" content="/og.png">
    <img src="/a.png" srcset="/small.png 400w, /large.png 1200w">
    <img data-src="/lazy.png">
    <a href="/full.jpg"><img src="/thumb.jpg"></a>
    <div style="background-image:url('/bg.png')"></div>`;
  const urls = collectImageUrls(html, "https://example.com/page");
  const found = Object.fromEntries(urls.map((u) => [u.url, u.source]));
  assert.equal(found["https://example.com/og.png"], "meta");
  assert.equal(found["https://example.com/large.png"], "srcset", "srcset picks the widest candidate");
  assert.equal(found["https://example.com/lazy.png"], "lazy");
  assert.equal(found["https://example.com/full.jpg"], "link");
  assert.equal(found["https://example.com/bg.png"], "inline-css");
});

test("largestFromSrcset understands both w and x descriptors", () => {
  assert.equal(largestFromSrcset("a.png 1x, b.png 3x", "https://e.com/"), "https://e.com/b.png");
  assert.equal(largestFromSrcset("a.png 100w, b.png 900w", "https://e.com/"), "https://e.com/b.png");
});

test("stylesheetLinks and fontPreloads read the right rel values", () => {
  const html = `<link rel="stylesheet" href="/s.css">
                <link rel="preload" as="style" href="/p.css">
                <link rel="preload" as="font" href="/f.woff2" crossorigin>
                <link rel="icon" href="/i.png">`;
  assert.deepEqual(stylesheetLinks(html, "https://e.com/").map((s) => s.url), [
    "https://e.com/s.css",
    "https://e.com/p.css",
  ]);
  assert.deepEqual(fontPreloads(html, "https://e.com/"), ["https://e.com/f.woff2"]);
});

test("collectImports resolves @import in both syntaxes", () => {
  const css = `@import url("a.css"); @import 'b.css';`;
  assert.deepEqual(collectImports(css, "https://e.com/css/"), [
    "https://e.com/css/a.css",
    "https://e.com/css/b.css",
  ]);
});

// ------------------------------------------------------------- image sizes ----

test("imageSize reads dimensions from real file headers", () => {
  const png = Buffer.alloc(24);
  png.writeUInt32BE(0x89504e47, 0);
  png.writeUInt32BE(640, 16);
  png.writeUInt32BE(480, 20);
  assert.deepEqual(imageSize(png), { width: 640, height: 480, format: "png" });

  const gif = Buffer.alloc(16);
  gif.write("GIF89a", 0, "ascii");
  gif.writeUInt16LE(300, 6);
  gif.writeUInt16LE(200, 8);
  assert.deepEqual(imageSize(gif), { width: 300, height: 200, format: "gif" });

  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 16"></svg>');
  assert.deepEqual(imageSize(svg), { width: 24, height: 16, format: "svg" });
});

test("imageSize walks JPEG segments to the SOF marker", () => {
  // SOI, a 4-byte APP0 to skip, then SOF0 declaring 120x90.
  const jpeg = Buffer.from([
    0xff, 0xd8,
    0xff, 0xe0, 0x00, 0x04, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x5a, 0x00, 0x78,
    0, 0, 0, 0, 0, 0, 0,
  ]);
  assert.deepEqual(imageSize(jpeg), { width: 120, height: 90, format: "jpeg" });
});

// --------------------------------------------------------------------- zip ----

test("makeZip writes a readable archive with correct local headers", () => {
  const zip = makeZip([
    { name: "a.txt", data: Buffer.from("hello") },
    { name: "b.txt", data: Buffer.from("world!") },
  ]);
  assert.equal(zip.readUInt32LE(0), 0x04034b50, "local file header signature");
  assert.equal(zip.readUInt32LE(zip.length - 22), 0x06054b50, "end of central directory");
  assert.equal(zip.readUInt16LE(zip.length - 14), 2, "entry count");
  assert.ok(zip.includes(Buffer.from("hello")) && zip.includes(Buffer.from("world!")));
});

test("uniqueName strips path traversal and de-duplicates", () => {
  const taken = new Set<string>();
  // Separators become underscores, then any leading dots are dropped, so the
  // result can never escape the archive root or start a hidden file.
  assert.equal(uniqueName("../../etc/passwd", taken), "_.._etc_passwd");
  assert.equal(uniqueName("logo.png", taken), "logo.png");
  assert.equal(uniqueName("logo.png", taken), "logo_2.png");
  assert.equal(uniqueName("logo.png", taken), "logo_3.png");
});
