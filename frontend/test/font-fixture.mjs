// A structurally valid WOFF file, generated in-process so the smoke test needs
// no binary fixtures and no network.
//
// Scope note: this is a *container* fixture — correct wOFF signature, header,
// table directory and compressed SFNT tables, which is what the scraper, the
// network sniffer and the zip bundler are being tested on. It contains no glyph
// outlines, so a browser will refuse to render text with it. The smoke test
// asserts discovery and download, not rasterisation.

import { deflateSync } from "node:zlib";

const TAGS = ["OS/2", "cmap", "glyf", "head", "hhea", "hmtx", "loca", "maxp", "name", "post"];

function stubTable(tag) {
  // Sizes loosely mirror the real thing so the directory looks plausible.
  const sizes = { "OS/2": 96, cmap: 32, glyf: 16, head: 54, hhea: 36, hmtx: 8, loca: 8, maxp: 32, name: 32, post: 32 };
  const buf = Buffer.alloc(sizes[tag] ?? 16);
  if (tag === "head") {
    buf.writeUInt32BE(0x00010000, 0); // version
    buf.writeUInt32BE(0x5f0f3cf5, 12); // magic number
    buf.writeUInt16BE(1000, 18); // unitsPerEm
  }
  if (tag === "maxp") buf.writeUInt32BE(0x00010000, 0);
  return buf;
}

function checksum(buf) {
  let sum = 0;
  for (let i = 0; i + 3 < buf.length; i += 4) sum = (sum + buf.readUInt32BE(i)) >>> 0;
  return sum;
}

/** Build a WOFF whose header, directory and table stream are all well-formed. */
export function minimalWOFF() {
  const tables = TAGS.map((tag) => {
    const data = stubTable(tag);
    const packed = deflateSync(data);
    // Per spec, store uncompressed when compression doesn't help.
    const compressed = packed.length < data.length ? packed : data;
    return { tag, data, compressed, origChecksum: checksum(data) };
  });

  const HEADER = 44;
  const DIR_ENTRY = 20;
  let offset = HEADER + DIR_ENTRY * tables.length;

  const dir = Buffer.alloc(DIR_ENTRY * tables.length);
  const blobs = [];
  let sfntSize = 12 + 16 * tables.length;

  tables.forEach((t, i) => {
    const at = i * DIR_ENTRY;
    dir.write(t.tag.padEnd(4, " "), at, 4, "ascii");
    dir.writeUInt32BE(offset, at + 4);
    dir.writeUInt32BE(t.compressed.length, at + 8);
    dir.writeUInt32BE(t.data.length, at + 12);
    dir.writeUInt32BE(t.origChecksum, at + 16);

    blobs.push(t.compressed);
    const padding = (4 - (t.compressed.length % 4)) % 4;
    if (padding) blobs.push(Buffer.alloc(padding));
    offset += t.compressed.length + padding;

    sfntSize += t.data.length + ((4 - (t.data.length % 4)) % 4);
  });

  const body = Buffer.concat(blobs);
  const total = HEADER + dir.length + body.length;

  const header = Buffer.alloc(HEADER);
  header.write("wOFF", 0, 4, "ascii");
  header.writeUInt32BE(0x00010000, 4); // flavor: TrueType outlines
  header.writeUInt32BE(total, 8);
  header.writeUInt16BE(tables.length, 12);
  header.writeUInt16BE(0, 14); // reserved
  header.writeUInt32BE(sfntSize, 16);
  header.writeUInt16BE(1, 20); // majorVersion
  header.writeUInt16BE(0, 22); // minorVersion
  // metaOffset/metaLength/metaOrigLength/privOffset/privLength stay zero.

  return Buffer.concat([header, dir, body]);
}
