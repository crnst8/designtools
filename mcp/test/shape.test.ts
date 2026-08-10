import { test } from "node:test";
import assert from "node:assert/strict";
import { slimItem, toSwatch, toSwatches } from "../src/shape.ts";
import type { BoardItem } from "../src/client.ts";

const item = (over: Partial<BoardItem> = {}): BoardItem => ({
  id: "i1",
  board_id: "b1",
  kind: "image",
  status: "ready",
  title: "shot.png",
  note: null,
  tags: [],
  source_url: null,
  blob: "abc.png",
  mime: "image/png",
  bytes: 120,
  width: 64,
  height: 64,
  thumb: "data:image/jpeg;base64,AAAA",
  colors: [],
  error: null,
  position: 1,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  ...over,
});

test("slimItem strips the base64 preview from every result", () => {
  const out = slimItem(item());
  // A board of 300 items would otherwise be hundreds of thousands of tokens.
  assert.equal("thumb" in out, false);
  assert.equal(out.has_image, true);
  assert.equal(out.title, "shot.png");
});

test("slimItem reports an item with no stored original", () => {
  assert.equal(slimItem(item({ blob: null, status: "capturing" })).has_image, false);
});

test("toSwatch parses hex with and without the hash", () => {
  assert.deepEqual(toSwatch("#ff5470"), {
    hex: "#ff5470",
    rgb: [255, 84, 112],
    population: 1,
    ratio: 0,
    name: "",
  });
  assert.deepEqual(toSwatch("  00D9C0 ")?.rgb, [0, 217, 192]);
  assert.equal(toSwatch("#000000")?.hex, "#000000");
});

test("toSwatch rejects anything that isn't a 6-digit hex", () => {
  for (const bad of ["blue", "#fff", "#ff54700", "rgb(1,2,3)", ""]) {
    assert.equal(toSwatch(bad), null, `expected ${JSON.stringify(bad)} to be rejected`);
  }
});

test("toSwatches names the bad entries instead of dropping them", () => {
  // Agents hand-write these; a silent drop turns into "palette is empty".
  const { swatches, invalid } = toSwatches(["#ff5470", "chartreuse", "#00d9c0"]);
  assert.equal(swatches.length, 2);
  assert.deepEqual(invalid, ["chartreuse"]);
});
