import { describe, it, expect } from "vitest";
import {
  rgbToHex,
  hexToRgb,
  rgbToLab,
  deltaE,
  colorName,
  readableInk,
} from "../src/lib/color";
import { medianCut, mergeSimilar } from "../src/lib/quantize";
import { extractPalette } from "../src/lib/extract";
import { encodeASE, encodeACO, encodeCSS, encodeGPL, type NamedColor } from "../src/lib/export";

describe("color", () => {
  it("round-trips hex <-> rgb", () => {
    expect(rgbToHex(255, 84, 112)).toBe("#ff5470");
    expect(hexToRgb("#ff5470")).toEqual([255, 84, 112]);
    expect(hexToRgb("#fff")).toEqual([255, 255, 255]);
  });

  it("clamps out-of-range channels", () => {
    expect(rgbToHex(-10, 300, 128)).toBe("#00ff80");
  });

  it("deltaE is 0 for identical and large for opposite", () => {
    const black = rgbToLab(0, 0, 0);
    const white = rgbToLab(255, 255, 255);
    expect(deltaE(black, black)).toBe(0);
    expect(deltaE(black, white)).toBeGreaterThan(95);
  });

  it("names obvious colours", () => {
    expect(colorName(0, 0, 0)).toBe("Black");
    expect(colorName(255, 255, 255)).toBe("White");
    expect(colorName(220, 20, 20)).toContain("Red");
    expect(colorName(20, 20, 220)).toContain("Blue");
  });

  it("picks readable ink for contrast", () => {
    expect(readableInk(255, 255, 255)).toBe("#0b0b0d");
    expect(readableInk(0, 0, 0)).toBe("#ffffff");
  });
});

// Build a packed pixel buffer from weighted colours.
function packed(spec: [number, number, number, number][]): Uint32Array {
  const arr: number[] = [];
  for (const [r, g, b, count] of spec) {
    const p = (r << 16) | (g << 8) | b;
    for (let i = 0; i < count; i++) arr.push(p);
  }
  return Uint32Array.from(arr);
}

describe("quantize", () => {
  it("recovers dominant colours ordered by population", () => {
    const px = packed([
      [200, 30, 40, 600], // red, most common
      [30, 60, 200, 300], // blue
      [40, 200, 80, 100], // green
    ]);
    const out = medianCut(px, 6);
    expect(out.length).toBeGreaterThanOrEqual(3);
    expect(out[0].population).toBeGreaterThanOrEqual(out[1].population);
    // top colour should be reddish
    const [r, g, b] = out[0].rgb;
    expect(r).toBeGreaterThan(g);
    expect(r).toBeGreaterThan(b);
  });

  it("merges near-duplicate colours", () => {
    const colors = [
      { rgb: [200, 30, 40] as [number, number, number], population: 500 },
      { rgb: [202, 32, 41] as [number, number, number], population: 200 },
      { rgb: [30, 60, 200] as [number, number, number], population: 150 },
    ];
    const merged = mergeSimilar(colors, 12);
    expect(merged.length).toBe(2);
    expect(merged[0].population).toBe(700); // two reds combined
  });
});

function imageOf(spec: [number, number, number, number][]): ImageDataLike {
  const total = spec.reduce((s, x) => s + x[3], 0);
  const data = new Uint8ClampedArray(total * 4);
  let i = 0;
  for (const [r, g, b, count] of spec) {
    for (let k = 0; k < count; k++) {
      data[i++] = r;
      data[i++] = g;
      data[i++] = b;
      data[i++] = 255;
    }
  }
  return { data, width: total, height: 1 } as ImageDataLike;
}
type ImageDataLike = { data: Uint8ClampedArray; width: number; height: number };

describe("extractPalette", () => {
  it("splits prominent primaries from secondaries", () => {
    const img = imageOf([
      [220, 40, 50, 6000],
      [40, 70, 220, 3000],
      [240, 210, 90, 1500],
      [30, 180, 120, 500],
    ]);
    const p = extractPalette(img as unknown as ImageData, {
      primaryCount: 2,
      secondaryCount: 4,
    });
    expect(p.primary.length).toBe(2);
    expect(p.primary[0].ratio).toBeGreaterThan(p.primary[1].ratio);
    expect(p.primary[0].hex).toMatch(/^#[0-9a-f]{6}$/);
    // ratios should be a sensible share of the image
    expect(p.primary[0].ratio).toBeGreaterThan(0.3);
  });

  it("handles empty/transparent input gracefully", () => {
    const data = new Uint8ClampedArray(40); // all zero alpha
    const p = extractPalette({ data, width: 10, height: 1 } as unknown as ImageData);
    expect(p.primary).toEqual([]);
    expect(p.sampled).toBe(0);
  });
});

const swatches: NamedColor[] = [
  { name: "Coral", rgb: [255, 84, 112], hex: "#ff5470" },
  { name: "Teal", rgb: [0, 217, 192], hex: "#00d9c0" },
];

describe("ASE export", () => {
  it("produces a valid ASEF file with a group and colours", () => {
    const bytes = encodeASE("My Palette", swatches);
    const dv = new DataView(bytes.buffer);
    // signature
    expect(String.fromCharCode(...bytes.slice(0, 4))).toBe("ASEF");
    expect(dv.getUint16(4)).toBe(1); // major version
    const blockCount = dv.getUint32(8);
    expect(blockCount).toBe(swatches.length + 2); // group start + colours + group end

    // First block is a group-start (0xC001).
    expect(dv.getUint16(12)).toBe(0xc001);

    // Walk to the first colour block and verify the red channel float.
    let off = 12;
    const firstBlockLen = dv.getUint32(off + 2);
    off += 6 + firstBlockLen; // skip group start
    expect(dv.getUint16(off)).toBe(0x0001); // colour block
    const dataStart = off + 6;
    const nameLen = dv.getUint16(dataStart); // UTF-16 units incl null
    const colorModelOff = dataStart + 2 + nameLen * 2;
    expect(String.fromCharCode(...bytes.slice(colorModelOff, colorModelOff + 4))).toBe("RGB ");
    const r = dv.getFloat32(colorModelOff + 4);
    expect(r).toBeCloseTo(255 / 255, 5);
  });
});

describe("ACO export", () => {
  it("writes v1 and v2 blocks with names", () => {
    const bytes = encodeACO(swatches);
    const dv = new DataView(bytes.buffer);
    expect(dv.getUint16(0)).toBe(1); // version 1
    expect(dv.getUint16(2)).toBe(swatches.length);
    // v1 colour 0 red channel = 255*257
    expect(dv.getUint16(6)).toBe(255 * 257);
    // v2 block starts after v1: 4 header + count*10 bytes
    const v2 = 4 + swatches.length * 10;
    expect(dv.getUint16(v2)).toBe(2);
    expect(dv.getUint16(v2 + 2)).toBe(swatches.length);
  });
});

// Full decoders prove the files are well-formed end to end — a single wrong byte
// silently breaks the Photoshop import, so we round-trip every swatch.
function decodeASE(bytes: Uint8Array) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let off = 0;
  const sig = String.fromCharCode(...bytes.slice(0, 4));
  off = 4;
  const major = dv.getUint16(off);
  off += 2;
  off += 2; // minor
  const count = dv.getUint32(off);
  off += 4;
  const blocks: { type: string; name?: string; rgb?: number[] }[] = [];
  for (let i = 0; i < count; i++) {
    const type = dv.getUint16(off);
    off += 2;
    const len = dv.getUint32(off);
    off += 4;
    const end = off + len;
    if (type === 0xc002) {
      blocks.push({ type: "groupEnd" });
      off = end;
      continue;
    }
    const nameLen = dv.getUint16(off);
    off += 2;
    let name = "";
    for (let c = 0; c < nameLen - 1; c++) {
      name += String.fromCharCode(dv.getUint16(off));
      off += 2;
    }
    off += 2; // null
    if (type === 0xc001) {
      blocks.push({ type: "groupStart", name });
      off = end;
      continue;
    }
    const model = String.fromCharCode(...bytes.slice(off, off + 4));
    off += 4;
    let rgb: number[] | undefined;
    if (model === "RGB ") {
      rgb = [dv.getFloat32(off), dv.getFloat32(off + 4), dv.getFloat32(off + 8)].map((f) => Math.round(f * 255));
    }
    blocks.push({ type: "color", name, rgb });
    off = end;
  }
  return { sig, major, count, blocks };
}

function decodeACOv2(bytes: Uint8Array) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let off = 0;
  const v1 = dv.getUint16(off);
  off += 2;
  const c1 = dv.getUint16(off);
  off += 2;
  off += c1 * 10; // skip v1 colour table
  const v2 = dv.getUint16(off);
  off += 2;
  const c2 = dv.getUint16(off);
  off += 2;
  const colors: { rgb: number[]; name: string }[] = [];
  for (let i = 0; i < c2; i++) {
    off += 2; // colour space
    const rgb = [dv.getUint16(off), dv.getUint16(off + 2), dv.getUint16(off + 4)].map((v) => Math.round(v / 257));
    off += 8; // 4 components
    const nameLen = dv.getUint32(off);
    off += 4;
    let name = "";
    for (let c = 0; c < nameLen - 1; c++) {
      name += String.fromCharCode(dv.getUint16(off));
      off += 2;
    }
    off += 2; // null
    colors.push({ rgb, name });
  }
  return { v1, v2, c2, colors };
}

describe("Adobe round-trips", () => {
  it("ASE decodes back to a named group with every swatch intact", () => {
    const d = decodeASE(encodeASE("My Palette", swatches));
    expect(d.sig).toBe("ASEF");
    expect(d.major).toBe(1);
    expect(d.blocks[0]).toEqual({ type: "groupStart", name: "My Palette" });
    expect(d.blocks[1]).toEqual({ type: "color", name: "Coral", rgb: [255, 84, 112] });
    expect(d.blocks[2]).toEqual({ type: "color", name: "Teal", rgb: [0, 217, 192] });
    expect(d.blocks[d.blocks.length - 1].type).toBe("groupEnd");
  });

  it("ACO v2 decodes back to named RGB swatches", () => {
    const d = decodeACOv2(encodeACO(swatches));
    expect([d.v1, d.v2, d.c2]).toEqual([1, 2, 2]);
    expect(d.colors[0]).toEqual({ rgb: [255, 84, 112], name: "Coral" });
    expect(d.colors[1]).toEqual({ rgb: [0, 217, 192], name: "Teal" });
  });
});

describe("text exports", () => {
  it("CSS uses custom properties", () => {
    const css = encodeCSS("My Palette", swatches);
    expect(css).toContain("--my-palette-1: #ff5470;");
    expect(css).toContain(":root");
  });
  it("GPL has GIMP header", () => {
    const gpl = encodeGPL("My Palette", swatches);
    expect(gpl.startsWith("GIMP Palette")).toBe(true);
    expect(gpl).toContain("255  84 112");
  });
});
