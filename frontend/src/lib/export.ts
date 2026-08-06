// Palette exporters. The headline feature is Adobe-compatible swatch libraries:
//   .ase  Adobe Swatch Exchange  — imports into Photoshop / Illustrator / InDesign
//   .aco  Photoshop Color Swatch — loads straight into the Swatches panel
// Plus developer-friendly CSS / JSON / GIMP (.gpl) formats.

import type { RGB } from "./color";

export interface NamedColor {
  name: string;
  rgb: RGB;
  hex: string;
}

// ---- little-helpers for hand-rolling big-endian binary ----------------------

function u16(n: number): number[] {
  return [(n >> 8) & 0xff, n & 0xff];
}
function u32(n: number): number[] {
  return [(n >>> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}
function f32(n: number): number[] {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setFloat32(0, n, false); // big-endian
  return [...b];
}
// UTF-16BE, null-terminated (Adobe convention for both ASE and ACO v2).
function utf16(s: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    out.push((c >> 8) & 0xff, c & 0xff);
  }
  out.push(0, 0);
  return out;
}

// ---- Adobe Swatch Exchange (.ase) ------------------------------------------

export function encodeASE(groupName: string, colors: NamedColor[]): Uint8Array {
  const blocks: number[][] = [];

  // Group start (0xC001): wraps the swatches so they import as a named library.
  const gName = utf16(groupName);
  const gData = [...u16(gName.length / 2), ...gName];
  blocks.push([0xc0, 0x01, ...u32(gData.length), ...gData]);

  // Colour entries (0x0001).
  for (const c of colors) {
    const nm = utf16(c.name);
    const data = [
      ...u16(nm.length / 2), // name length in UTF-16 units, incl. null
      ...nm,
      0x52, 0x47, 0x42, 0x20, // "RGB "
      ...f32(c.rgb[0] / 255),
      ...f32(c.rgb[1] / 255),
      ...f32(c.rgb[2] / 255),
      ...u16(2), // colour type: 2 = normal (global=0, spot=1)
    ];
    blocks.push([0x00, 0x01, ...u32(data.length), ...data]);
  }

  // Group end (0xC002), zero-length body.
  blocks.push([0xc0, 0x02, ...u32(0)]);

  const out = [
    0x41, 0x53, 0x45, 0x46, // "ASEF"
    ...u16(1), ...u16(0), // version 1.0
    ...u32(blocks.length),
    ...blocks.flat(),
  ];
  return new Uint8Array(out);
}

// ---- Photoshop Color Swatch (.aco) -----------------------------------------
// Version 1 block (no names) followed by version 2 block (with names), exactly
// as Photoshop itself writes them.

export function encodeACO(colors: NamedColor[]): Uint8Array {
  const bytes: number[] = [];
  const push16 = (n: number) => bytes.push(...u16(n));
  const channels = (c: NamedColor) => {
    push16(0); // colour space: 0 = RGB
    push16(Math.round(c.rgb[0] * 257)); // 255 -> 65535
    push16(Math.round(c.rgb[1] * 257));
    push16(Math.round(c.rgb[2] * 257));
    push16(0); // 4th component unused for RGB
  };

  // Version 1
  push16(1);
  push16(colors.length);
  for (const c of colors) channels(c);

  // Version 2 (adds names)
  push16(2);
  push16(colors.length);
  for (const c of colors) {
    channels(c);
    const nm = utf16(c.name);
    bytes.push(...u32(nm.length / 2)); // name length incl. null terminator
    bytes.push(...nm);
  }

  return new Uint8Array(bytes);
}

// ---- text formats -----------------------------------------------------------

export function encodeCSS(name: string, colors: NamedColor[]): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "palette";
  const lines = colors.map((c, i) => `  --${slug}-${i + 1}: ${c.hex}; /* ${c.name} */`);
  return `:root {\n${lines.join("\n")}\n}\n`;
}

export function encodeJSON(name: string, colors: NamedColor[]): string {
  return JSON.stringify(
    { name, colors: colors.map((c) => ({ name: c.name, hex: c.hex, rgb: c.rgb })) },
    null,
    2
  );
}

export function encodeGPL(name: string, colors: NamedColor[]): string {
  const head = `GIMP Palette\nName: ${name}\nColumns: ${Math.min(colors.length, 8)}\n#\n`;
  const rows = colors
    .map((c) => `${String(c.rgb[0]).padStart(3)} ${String(c.rgb[1]).padStart(3)} ${String(c.rgb[2]).padStart(3)}\t${c.name}`)
    .join("\n");
  return head + rows + "\n";
}

export function hexList(colors: NamedColor[]): string {
  return colors.map((c) => c.hex).join("\n");
}

// ---- download helpers -------------------------------------------------------

export function download(data: Uint8Array | string, filename: string, mime: string): void {
  const blob = data instanceof Uint8Array
    ? new Blob([data as BlobPart], { type: mime })
    : new Blob([data], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function safeName(name: string): string {
  return (name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "palette");
}
