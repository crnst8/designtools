// End-to-end browser smoke test against the running dev server.
// Drives the real worker, canvas, scraper and site extractor using installed Chrome.
//
// Needs `./dev start` running first. Spins up its own fixture website on :5199 so
// the URL-driven tools are tested without touching the live internet.
import { chromium } from "playwright-core";
import { bandedPNG, blocksPNG } from "./fixtures.mjs";
import { startFixtureSite } from "./fixture-site.mjs";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const URL = process.env.URL ?? "http://localhost:5180";
const fail = (m) => {
  console.error("✗ " + m);
  process.exitCode = 1;
};
const ok = (m) => console.log("✓ " + m);
const head = (m) => console.log(`\n\x1b[1;36m${m}\x1b[0m`);

const dir = mkdtempSync(join(tmpdir(), "designtools-"));
const fixture = join(dir, "bands.png");
writeFileSync(fixture, bandedPNG());

const { server, origin } = await startFixtureSite();

// Start from a known-empty history so the assertions below can count exactly.
const API = process.env.API ?? "http://localhost:3031";
await fetch(`${API}/api/scans`, { method: "DELETE" }).catch(() => {});

// The board tool works on real, persisted boards, so the test brings its own
// rather than wiping whatever references the user has collected.
const smokeBoard = await fetch(`${API}/api/boards`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ name: `Smoke ${Date.now()}` }),
})
  .then((r) => r.json())
  .catch(() => null);

const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errors = [];
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
page.on("pageerror", (e) => errors.push(String(e)));

const tab = (name) => page.getByRole("tab", { name }).click();
// Three tools stay mounted at once, so every query has to be scoped to the
// visible page or it will happily match a hidden tab's copy of the same node.
const shown = () => page.locator("main:not(.page--hidden)");
// Click the button rather than pressing "g": after typing in a field the hotkey
// is (correctly) swallowed, and the open drawer's scrim blocks everything behind it.
const openDrawer = async () => {
  await page.getByRole("button", { name: /^Collections/ }).click();
  await page.waitForSelector(".drawer.is-open", { timeout: 3000 });
};
const closeDrawer = async () => {
  await page.locator('.drawer .icon-btn[aria-label="close"]').click();
  await page.waitForSelector(".drawer:not(.is-open)", { timeout: 3000 });
};

try {
  await page.goto(URL, { waitUntil: "networkidle" });
  ok("app loaded");

  // ======================================================== PALETTE =========
  head("Palette");

  const t0 = Date.now();
  await page.setInputFiles('input[type="file"]', fixture);
  await page.waitForSelector(".swatch--primary", { timeout: 8000 });
  const extractMs = Date.now() - t0;
  const primaries = await page.locator(".swatch--primary").count();
  const secondaries = await page.locator(".swatch--secondary").count();
  primaries >= 2
    ? ok(`extracted ${primaries} primary, ${secondaries} secondary in ~${extractMs}ms`)
    : fail("too few primaries");

  const firstHex = (await page.locator(".swatch--primary .swatch__hex").first().innerText()).trim();
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(firstHex.slice(i, i + 2), 16));
  r > g && r > b ? ok(`dominant colour is reddish (${firstHex})`) : fail(`expected reddish, got ${firstHex}`);

  // Eyedropper.
  const box = await page.locator(".canvas-wrap img").boundingBox();
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height / 2);
  await page.waitForSelector(".loupe", { timeout: 2000 });
  await page.mouse.click(box.x + box.width * 0.2, box.y + box.height / 2);
  await page.waitForSelector(".picks .swatch--pick", { timeout: 2000 });
  ok("eyedropper produced a picked swatch");

  // Crop re-extraction.
  await page.getByRole("button", { name: /Crop/ }).click();
  const bx = box.x + box.width * 0.65;
  const by = box.y + box.height * 0.3;
  await page.mouse.move(bx, by);
  await page.mouse.down();
  await page.mouse.move(bx + box.width * 0.2, by + box.height * 0.4, { steps: 6 });
  await page.mouse.up();
  await page.waitForSelector(".crop-rect--active", { timeout: 2000 });
  await page.waitForTimeout(300);
  const cropHex = (await page.locator(".swatch--primary .swatch__hex").first().innerText()).trim();
  const [cr, , cb] = [1, 3, 5].map((i) => parseInt(cropHex.slice(i, i + 2), 16));
  cb > cr ? ok(`crop re-extracted from blue band (${cropHex})`) : fail(`crop expected bluish, got ${cropHex}`);

  // Export.
  await page.getByRole("button", { name: "Pick" }).click();
  const [dl] = await Promise.all([
    page.waitForEvent("download", { timeout: 5000 }),
    page.getByRole("button", { name: "Export .ase" }).click(),
  ]);
  dl.suggestedFilename().endsWith(".ase") ? ok(`exported ${dl.suggestedFilename()}`) : fail("ase download missing");

  // Richer image splits across both groups.
  const fixture6 = join(dir, "blocks.png");
  writeFileSync(fixture6, blocksPNG());
  await page.setInputFiles('input[type="file"]', fixture6);
  await page.waitForTimeout(500);
  const p2 = await page.locator(".swatch--primary").count();
  const s2 = await page.locator(".swatch--secondary").count();
  p2 >= 4 && s2 >= 1
    ? ok(`6-colour image split into ${p2} primary + ${s2} secondary`)
    : fail(`unexpected split: ${p2} primary / ${s2} secondary`);

  // ========================================================= IMAGES =========
  head("Images");

  await tab("Images");
  await shown().locator(".urlbar__input").waitFor({ state: "visible" });
  await shown().locator(".urlbar__input").fill(origin);
  await shown().getByRole("button", { name: "Scrape" }).click();
  await shown().locator(".card").first().waitFor({ timeout: 30000 });

  const cards = await shown().locator(".card").count();
  cards >= 2 ? ok(`scraped ${cards} images from the fixture site`) : fail(`only ${cards} images found`);

  // Thumbnails must render through the proxy (not broken images). They load
  // asynchronously, so wait for the first rather than sampling immediately.
  const loadedThumbs = () =>
    page.evaluate(
      () =>
        [...document.querySelectorAll("main:not(.page--hidden) .card__thumb img")].filter(
          (i) => i.naturalWidth > 0
        ).length
    );
  await page
    .waitForFunction(
      () =>
        [...document.querySelectorAll("main:not(.page--hidden) .card__thumb img")].some(
          (i) => i.naturalWidth > 0
        ),
      null,
      { timeout: 15000 }
    )
    .catch(() => {});
  const rendered = await loadedThumbs();
  rendered > 0 ? ok(`${rendered} thumbnails rendered via the proxy`) : fail("no thumbnail rendered");

  // Discovery covered more than plain <img src>.
  const sources = [...new Set(await shown().locator(".tag--src").allInnerTexts())];
  sources.length >= 2
    ? ok(`discovery sources: ${sources.join(", ")}`)
    : fail(`expected several discovery sources, got ${sources.join(", ")}`);

  // Zip download of everything found.
  const [zip] = await Promise.all([
    page.waitForEvent("download", { timeout: 30000 }),
    shown().getByRole("button", { name: /Download all \.zip/ }).click(),
  ]);
  zip.suggestedFilename().endsWith(".zip") ? ok(`bundled ${zip.suggestedFilename()}`) : fail("zip download missing");

  // Hand-off: send an image into the Palette tool.
  await shown().locator(".card").first().hover();
  await shown().locator(".card").first().getByRole("button", { name: "Palette" }).click();
  await page.waitForSelector(".stage-col .canvas-wrap img", { timeout: 15000 });
  const handedOff = await shown().locator(".canvas-wrap img").count();
  handedOff === 1 ? ok("image handed off to Palette and re-extracted") : fail("hand-off did not load the image");

  // ======================================================== EXTRACT =========
  head("Extract");

  await tab("Extract");
  await shown().locator(".urlbar__input").waitFor({ state: "visible" });
  await shown().locator(".urlbar__input").fill(origin);
  // Scoped to the form: the tab itself is also called "Extract".
  await shown().locator(".urlbar__form button[type=submit]").click();
  await shown().locator(".extraction").waitFor({ timeout: 60000 });

  const engine = (await shown().locator(".pill--ok, .pill--dim").first().innerText()).trim();
  ok(`extraction finished (${engine})`);

  // The hero is #ff5470 over most of the fold — it must rank as a primary.
  const sitePrimaries = await shown().locator(".site-swatch__hex").allInnerTexts();
  sitePrimaries.includes("#ff5470")
    ? ok(`brand colour surfaced in primaries (${sitePrimaries.join(" ")})`)
    : fail(`brand #ff5470 missing from primaries: ${sitePrimaries.join(" ")}`);

  // :root tokens.
  const tokens = await shown().locator(".token__name").allInnerTexts();
  tokens.includes("--brand")
    ? ok(`design tokens read from :root (${tokens.length} found)`)
    : fail(`--brand token missing, got ${tokens.join(", ")}`);

  // Font files captured off the network, grouped by family.
  const fontFamilies = await shown().locator(".fontcard__head h3").allInnerTexts();
  fontFamilies.includes("Fixture Sans")
    ? ok(`font family identified: ${fontFamilies.join(", ")}`)
    : fail(`expected "Fixture Sans", got ${fontFamilies.join(", ") || "nothing"}`);

  const fileRows = await shown().locator(".fontfile").count();
  const networkRows = await shown().locator(".fontfile__src--network").count();
  fileRows >= 2 ? ok(`${fileRows} font files listed (${networkRows} seen on the network)`) : fail(`only ${fileRows} font files`);

  // Bundle the fonts.
  const [fontZip] = await Promise.all([
    page.waitForEvent("download", { timeout: 30000 }),
    shown().getByRole("button", { name: /Download all \.zip/ }).click(),
  ]);
  fontZip.suggestedFilename().endsWith(".zip")
    ? ok(`fonts bundled as ${fontZip.suggestedFilename()}`)
    : fail("font zip missing");

  // Hand-off: site palette into the Palette tool.
  await shown().getByRole("button", { name: "Open in Palette" }).click();
  await page.waitForSelector(".palette-only", { timeout: 5000 });
  const carried = await shown().locator(".swatch--primary").count();
  carried > 0 ? ok(`site palette carried ${carried} primaries into Palette`) : fail("palette hand-off empty");

  // ======================================================== HISTORY =========
  head("History");

  // Both scans above should have been auto-recorded, no explicit save.
  await openDrawer();
  await page.getByRole("button", { name: /^History/ }).click();
  await page.waitForSelector(".drawer .saved", { timeout: 5000 });

  const rows = await page.locator(".drawer .saved").count();
  rows === 2 ? ok("both scans auto-saved to history") : fail(`expected 2 history rows, got ${rows}`);

  const kinds = (await page.locator(".drawer .tag--images, .drawer .tag--site").allInnerTexts()).sort();
  kinds.join(",") === "extract,images"
    ? ok(`history recorded both kinds (${kinds.join(", ")})`)
    : fail(`unexpected history kinds: ${kinds.join(", ")}`);

  // Re-scanning the same URL must update its entry, not add a duplicate.
  await closeDrawer();
  await tab("Images");
  await shown().locator(".urlbar__form button[type=submit]").click();
  await shown().locator(".card").first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(800);
  await openDrawer();
  await page.waitForSelector(".drawer .saved", { timeout: 3000 });
  const afterRescan = await page.locator(".drawer .saved").count();
  afterRescan === 2
    ? ok("re-scanning the same URL updated its entry instead of duplicating")
    : fail(`expected 2 rows after re-scan, got ${afterRescan}`);

  // Reopening a recorded site scan restores it without a network round-trip.
  // Clicking a row switches to the owning tool and closes the drawer itself.
  await page.locator(".drawer .saved", { has: page.locator(".tag--site") }).first().click();
  await page.waitForSelector(".drawer:not(.is-open)", { timeout: 3000 });
  await shown().locator(".extraction").waitFor({ timeout: 5000 });
  const restoredFonts = await shown().locator(".fontfile").count();
  const restoredUrl = await shown().locator(".urlbar__input").inputValue();
  restoredFonts >= 2 && restoredUrl.includes("127.0.0.1")
    ? ok(`reopened scan restored ${restoredFonts} font files and its URL`)
    : fail(`restore incomplete: ${restoredFonts} fonts, url "${restoredUrl}"`);

  // Deleting one row leaves the other.
  await openDrawer();
  await page.waitForSelector(".drawer .saved", { timeout: 3000 });
  await page.locator(".drawer .saved").first().locator(".icon-btn").click();
  await page.waitForTimeout(700);
  const afterDelete = await page.locator(".drawer .saved").count();
  afterDelete === 1 ? ok("deleting a history row works") : fail(`expected 1 row left, got ${afterDelete}`);
  await closeDrawer();

  // ========================================================== BOARD =========
  head("Board");

  await tab("Board");
  await shown().locator(".urlbar__input").waitFor({ timeout: 5000 });
  // Work on our own board rather than whatever the user has open, so the counts
  // below are exact without deleting anyone's references.
  await shown().locator(".urlbar__opts select").selectOption({ label: `${smokeBoard.name} (0)` });
  await page.waitForFunction(
    () => document.querySelectorAll("main:not(.page--hidden) .bcard").length === 0,
    null,
    { timeout: 5000 }
  );
  ok(`switched to the empty board "${smokeBoard.name}"`);

  // Upload: the browser decodes, thumbnails and quantises before it uploads.
  const tUp = Date.now();
  await shown().locator('input[type="file"]').setInputFiles([fixture, fixture6]);
  await shown().locator(".bcard").nth(1).waitFor({ timeout: 15000 });
  await page.waitForFunction(
    () => document.querySelectorAll("main:not(.page--hidden) .bcard.is-busy").length === 0,
    null,
    { timeout: 20000 }
  );
  const uploaded = await shown().locator(".bcard").count();
  uploaded === 2
    ? ok(`uploaded 2 images in ~${Date.now() - tUp}ms`)
    : fail(`expected 2 cards, got ${uploaded}`);

  // Each card carries the palette its own image produced.
  const stripSwatches = await shown().locator(".bcard").first().locator(".bcard__strip i").count();
  stripSwatches >= 3
    ? ok(`card shows a ${stripSwatches}-colour strip extracted client-side`)
    : fail(`expected a colour strip, got ${stripSwatches} swatches`);

  // URL capture: the card appears immediately and resolves in place.
  await shown().locator(".urlbar__input").fill(origin);
  await shown().locator(".urlbar__form button[type=submit]").click();
  await page.waitForFunction(
    () => document.querySelectorAll("main:not(.page--hidden) .bcard").length === 3,
    null,
    { timeout: 5000 }
  );
  ok("page capture card appeared before the screenshot finished");
  await page.waitForFunction(
    () => {
      const cards = document.querySelectorAll("main:not(.page--hidden) .bcard");
      return cards.length === 3 && !document.querySelector("main:not(.page--hidden) .bcard.is-busy");
    },
    null,
    { timeout: 60000 }
  );
  const shot = shown().locator(".bcard--shot").first();
  (await shot.locator("img").count()) === 1
    ? ok("screenshot resolved into the waiting card")
    : fail("screenshot never landed");

  // The lightbox is the only place the original blob is fetched.
  await shot.locator(".bcard__frame").click();
  await page.waitForSelector(".lightbox img", { timeout: 8000 });
  const lightboxSrc = await page.locator(".lightbox img").getAttribute("src");
  lightboxSrc?.startsWith("/api/blobs/")
    ? ok("lightbox loads the original from the blob store")
    : fail(`lightbox src was "${lightboxSrc}"`);
  await page.keyboard.press("Escape");
  await page.waitForSelector(".lightbox", { state: "detached", timeout: 3000 });

  // One palette across every reference on the board.
  await shown().getByRole("button", { name: "Board palette" }).click();
  await page.waitForSelector(".board-palette__chip", { timeout: 8000 });
  const boardChips = await shown().locator(".board-palette__chip").count();
  boardChips >= 4
    ? ok(`board palette merged ${boardChips} colours across 3 references`)
    : fail(`expected a merged palette, got ${boardChips} chips`);

  // Removing an item takes it off the board.
  await shown().locator(".bcard").first().hover();
  await shown().locator(".bcard").first().locator(".bcard__actions .btn").last().click();
  await page.waitForFunction(
    () => document.querySelectorAll("main:not(.page--hidden) .bcard").length === 2,
    null,
    { timeout: 8000 }
  );
  ok("removing an item updates the board");

  // ============================================================ MCP =========
  head("MCP");

  await tab("MCP");
  // The catalogue is introspected from a real spawned MCP server, so this also
  // proves the server starts and speaks the protocol.
  await shown().locator(".mcp__tool").first().waitFor({ timeout: 45000 });
  const toolCount = await shown().locator(".mcp__tool").count();
  const connected = await shown().locator(".mcp__dot.is-up").count();
  connected === 1 && toolCount >= 10
    ? ok(`MCP server connected, ${toolCount} tools introspected`)
    : fail(`expected a connected server with tools, got ${toolCount} tools, up=${connected}`);

  (await shown().locator(".mcp__resource").count()) >= 2
    ? ok("resource templates listed")
    : fail("resource templates missing");

  // Required arguments are caught before a call goes out.
  await shown().locator(".mcp__tool", { hasText: "get_board_palette" }).first().click();
  await shown().locator(".mcp__runbar .btn--primary").click();
  await page.waitForSelector("main:not(.page--hidden) .mcp__err", { timeout: 3000 });
  ok("schema form blocks a call with a missing required argument");

  // Run for real, through the protocol.
  await shown().locator(".mcp__tool", { hasText: "list_boards" }).first().click();
  await shown().locator(".mcp__runbar .btn--primary").click();
  await page.waitForSelector("main:not(.page--hidden) .mcp__result pre", { timeout: 20000 });
  const runOut = await shown().locator(".mcp__result pre").innerText();
  runOut.includes(smokeBoard.name)
    ? ok("ran list_boards through the real MCP server and saw this run's board")
    : fail(`unexpected tool output: ${runOut.slice(0, 120)}`);

  // The call the server just handled shows up in the feed.
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll("main:not(.page--hidden) .mcp__row .mcp__rowtool")].some(
        (e) => e.textContent === "list_boards"
      ),
    null,
    { timeout: 10000 }
  );
  ok("the call was reported to the activity feed");

  // Blob GC. Dry-run only: the board created above is still live, and its blobs
  // must be counted as referenced rather than swept.
  const dry = await fetch(`${API}/api/blobs/prune?dry`, { method: "POST" }).then((r) => r.json());
  dry.referenced >= 1 && dry.scanned >= dry.referenced
    ? ok(`prune sees ${dry.scanned} blobs, ${dry.referenced} referenced, ${dry.skippedRecent} too recent`)
    : fail(`prune reported nonsense: ${JSON.stringify(dry)}`);

  // ===================================================== CONSISTENCY ========
  head("Shell");

  // Tab state must survive switching away and back.
  await tab("Extract");
  const stillThere = await shown().locator(".extraction").count();
  stillThere === 1 ? ok("extraction survived a tab round-trip") : fail("extraction state was lost");

  if (errors.length) fail("console/page errors:\n  " + errors.join("\n  "));
  else ok("no console errors");
} catch (e) {
  fail("exception: " + (e?.stack ?? e));
} finally {
  await browser.close();
  server.close();
  if (smokeBoard?.id) {
    await fetch(`${API}/api/boards/${smokeBoard.id}`, { method: "DELETE" }).catch(() => {});
  }
}

console.log(process.exitCode ? "\nSMOKE FAILED" : "\nSMOKE PASSED");
