// Picture helpers shared by the renderers: what kind of image a media file is, and its
// pixel size (needed to show a cropped part of it in SVG and PDF).

export function mimeOf(b: Uint8Array): string {
  if (b[0] === 0x89 && b[1] === 0x50) return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
  if (b[0] === 0x47 && b[1] === 0x49) return "image/gif";
  if (b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57 && b[9] === 0x45) return "image/webp";
  if (b[0] === 0x42 && b[1] === 0x4d) return "image/bmp";
  if (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return "application/pdf";
  return "application/octet-stream";
}

export const isPdf = (b: Uint8Array) => mimeOf(b) === "application/pdf";

/** Pixel size of a PNG, JPEG, GIF, WebP or BMP from its header, or null. */
export function imageSize(b: Uint8Array): { w: number; h: number } | null {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  try {
    const type = mimeOf(b);
    if (type === "image/png") return { w: dv.getUint32(16), h: dv.getUint32(20) };
    if (type === "image/gif") return { w: dv.getUint16(6, true), h: dv.getUint16(8, true) };
    if (type === "image/bmp") return { w: dv.getInt32(18, true), h: Math.abs(dv.getInt32(22, true)) };
    if (type === "image/webp") {
      const kind = String.fromCharCode(b[12], b[13], b[14], b[15]);
      if (kind === "VP8 ") return { w: dv.getUint16(26, true) & 0x3fff, h: dv.getUint16(28, true) & 0x3fff };
      if (kind === "VP8L") {
        const v = dv.getUint32(21, true);
        return { w: (v & 0x3fff) + 1, h: ((v >> 14) & 0x3fff) + 1 };
      }
      if (kind === "VP8X") return { w: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), h: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
      return null;
    }
    if (type === "image/jpeg") {
      let p = 2;
      while (p + 9 < b.length) {
        if (b[p] !== 0xff) return null;
        const m = b[p + 1];
        if (m === 0xd8 || (m >= 0xd0 && m <= 0xd7) || m === 0x01) {
          p += 2;
          continue;
        }
        const len = dv.getUint16(p + 2);
        // SOF0..SOF15, except DHT (C4), JPG (C8) and DAC (CC).
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: dv.getUint16(p + 7), h: dv.getUint16(p + 5) };
        p += 2 + len;
      }
    }
  } catch {
    // Truncated header.
  }
  return null;
}
