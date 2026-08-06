// Dimension sniffing straight from file headers — no native image deps.
// Covers PNG, JPEG, GIF, WebP (all three chunk flavours), BMP, ICO, AVIF/HEIF, SVG.

export interface Dim {
  width: number;
  height: number;
  format: string;
}

function svgSize(buf: Buffer): Dim | null {
  const head = buf.subarray(0, 4096).toString("utf8");
  if (!/<svg[\s>]/i.test(head)) return null;
  const tag = head.match(/<svg[^>]*>/i)?.[0] ?? "";
  const num = (s: string | undefined) => (s ? parseFloat(s) : NaN);
  let w = num(tag.match(/\bwidth\s*=\s*["']?\s*([\d.]+)/i)?.[1]);
  let h = num(tag.match(/\bheight\s*=\s*["']?\s*([\d.]+)/i)?.[1]);
  if (!Number.isFinite(w) || !Number.isFinite(h)) {
    const vb = tag.match(/\bviewBox\s*=\s*["']\s*([-\d.]+)[,\s]+([-\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i);
    if (vb) {
      w = parseFloat(vb[3]);
      h = parseFloat(vb[4]);
    }
  }
  if (!Number.isFinite(w) || !Number.isFinite(h)) return { width: 0, height: 0, format: "svg" };
  return { width: Math.round(w), height: Math.round(h), format: "svg" };
}

function jpegSize(buf: Buffer): Dim | null {
  if (buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = buf[i + 1];
    // Standalone markers carry no length payload.
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    const len = buf.readUInt16BE(i + 2);
    // SOF0..SOF15, excluding DHT (c4), JPG (c8) and DAC (cc).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7), format: "jpeg" };
    }
    if (len < 2) break;
    i += 2 + len;
  }
  return { width: 0, height: 0, format: "jpeg" };
}

function webpSize(buf: Buffer): Dim | null {
  if (buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WEBP") return null;
  const kind = buf.toString("ascii", 12, 16);
  if (kind === "VP8 " && buf.length >= 30) {
    return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff, format: "webp" };
  }
  if (kind === "VP8L" && buf.length >= 25) {
    const bits = buf.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1, format: "webp" };
  }
  if (kind === "VP8X" && buf.length >= 30) {
    const w = buf[24] | (buf[25] << 8) | (buf[26] << 16);
    const h = buf[27] | (buf[28] << 8) | (buf[29] << 16);
    return { width: w + 1, height: h + 1, format: "webp" };
  }
  return { width: 0, height: 0, format: "webp" };
}

/** AVIF / HEIC: walk the ISOBMFF box tree for the `ispe` property. */
function avifSize(buf: Buffer): Dim | null {
  if (buf.length < 12 || buf.toString("ascii", 4, 8) !== "ftyp") return null;
  const brand = buf.toString("ascii", 8, 12);
  const format = brand.startsWith("avi") ? "avif" : brand.startsWith("hei") || brand.startsWith("mif") ? "heic" : "";
  if (!format) return null;
  const idx = buf.indexOf("ispe", 0, "ascii");
  if (idx > 0 && idx + 16 <= buf.length) {
    return { width: buf.readUInt32BE(idx + 8), height: buf.readUInt32BE(idx + 12), format };
  }
  return { width: 0, height: 0, format };
}

export function imageSize(buf: Buffer): Dim | null {
  if (buf.length < 16) return null;

  // PNG / APNG
  if (buf.readUInt32BE(0) === 0x89504e47) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), format: "png" };
  }
  // GIF
  if (buf.toString("ascii", 0, 3) === "GIF") {
    return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8), format: "gif" };
  }
  // BMP
  if (buf.toString("ascii", 0, 2) === "BM") {
    return { width: buf.readInt32LE(18), height: Math.abs(buf.readInt32LE(22)), format: "bmp" };
  }
  // ICO — take the largest entry (0 in the byte means 256).
  if (buf.readUInt32LE(0) === 0x00010000) {
    const n = buf.readUInt16LE(4);
    let best = { width: 0, height: 0, format: "ico" };
    for (let i = 0; i < n && 6 + i * 16 + 2 < buf.length; i++) {
      const w = buf[6 + i * 16] || 256;
      const h = buf[6 + i * 16 + 1] || 256;
      if (w * h > best.width * best.height) best = { width: w, height: h, format: "ico" };
    }
    return best;
  }
  return jpegSize(buf) ?? webpSize(buf) ?? avifSize(buf) ?? svgSize(buf);
}

const EXT_BY_FORMAT: Record<string, string> = {
  png: ".png", jpeg: ".jpg", gif: ".gif", webp: ".webp",
  bmp: ".bmp", ico: ".ico", avif: ".avif", heic: ".heic", svg: ".svg",
};

export function extForFormat(format: string): string {
  return EXT_BY_FORMAT[format] ?? "";
}
