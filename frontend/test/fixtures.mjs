// Minimal RGB PNG encoder — generates deterministic test images without any
// native image dependency. Used by the browser smoke test.
import zlib from "node:zlib";

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

/** rgbAt(x,y) -> [r,g,b]. Returns a PNG Buffer (color type 2, 8-bit). */
export function makePNG(width, height, rgbAt) {
  const raw = Buffer.alloc(height * (1 + width * 3));
  let o = 0;
  for (let y = 0; y < height; y++) {
    raw[o++] = 0; // filter: none
    for (let x = 0; x < width; x++) {
      const [r, g, b] = rgbAt(x, y);
      raw[o++] = r;
      raw[o++] = g;
      raw[o++] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolour
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Three vertical bands: red 60%, blue 30%, green 10% of the width. */
export function bandedPNG(width = 200, height = 120) {
  return makePNG(width, height, (x) => {
    if (x < width * 0.6) return [214, 40, 56];
    if (x < width * 0.9) return [38, 78, 200];
    return [40, 180, 110];
  });
}

/** Six bands of varying widths — exercises the primary/secondary split. */
export function blocksPNG(width = 240, height = 120) {
  const bands = [
    [0.0, 0.3, [210, 40, 50]],
    [0.3, 0.5, [40, 90, 200]],
    [0.5, 0.66, [240, 200, 60]],
    [0.66, 0.8, [30, 170, 120]],
    [0.8, 0.92, [150, 60, 180]],
    [0.92, 1.0, [235, 120, 40]],
  ];
  return makePNG(width, height, (x) => {
    const f = x / width;
    for (const [a, b, c] of bands) if (f >= a && f < b) return c;
    return [235, 120, 40];
  });
}
