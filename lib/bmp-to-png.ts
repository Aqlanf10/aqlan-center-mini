import { deflateSync } from "node:zlib";

const MAX_PREVIEW_PIXELS = 16_000_000;
const MAX_PREVIEW_DIM = 8192;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

/**
 * Pixel-exact, lossless BMP (24-bit or 32-bit BI_RGB) to PNG preview converter.
 * Never mutates the stored original diagnostic file — used only to serve a browser-safe
 * preview copy with identical width × height and exact pixel geometry.
 */
export function convertBmpToLosslessPngPreview(bytes: Buffer): Buffer | null {
  if (!bytes || bytes.length < 54) return null;
  if (bytes[0] !== 0x42 || bytes[1] !== 0x4d) return null; // "BM"

  const pixelOffset = bytes.readUInt32LE(10);
  const dibSize = bytes.readUInt32LE(14);
  if (dibSize < 40 || pixelOffset < 14 + dibSize || pixelOffset >= bytes.length) return null;

  const rawWidth = bytes.readInt32LE(18);
  const rawHeight = bytes.readInt32LE(22);
  const planes = bytes.readUInt16LE(26);
  const bitsPerPixel = bytes.readUInt16LE(28);
  const compression = bytes.readUInt32LE(30);

  if (planes !== 1 || (bitsPerPixel !== 24 && bitsPerPixel !== 32) || compression !== 0) {
    return null;
  }

  const width = rawWidth;
  const topDown = rawHeight < 0;
  const height = Math.abs(rawHeight);
  if (width <= 0 || height <= 0 || width > MAX_PREVIEW_DIM || height > MAX_PREVIEW_DIM) return null;
  if (width * height > MAX_PREVIEW_PIXELS) return null;

  const bytesPerPixel = bitsPerPixel / 8;
  const rowStride = Math.ceil((width * bytesPerPixel) / 4) * 4;
  if (pixelOffset + rowStride * height > bytes.length) return null;

  const hasAlpha = bitsPerPixel === 32;
  const channels = hasAlpha ? 4 : 3;
  const rawScanlines = Buffer.alloc(height * (1 + width * channels));

  for (let y = 0; y < height; y++) {
    const srcRow = topDown ? y : height - 1 - y;
    const srcStart = pixelOffset + srcRow * rowStride;
    const dstStart = y * (1 + width * channels);
    rawScanlines[dstStart] = 0; // PNG filter type 0 (None)
    for (let x = 0; x < width; x++) {
      const s = srcStart + x * bytesPerPixel;
      const d = dstStart + 1 + x * channels;
      // BMP stores BGR(A); PNG expects RGB(A)
      rawScanlines[d] = bytes[s + 2];
      rawScanlines[d + 1] = bytes[s + 1];
      rawScanlines[d + 2] = bytes[s];
      if (hasAlpha) {
        rawScanlines[d + 3] = bytes[s + 3] === 0 ? 255 : bytes[s + 3];
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = hasAlpha ? 6 : 2; // RGBA or RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = deflateSync(rawScanlines, { level: 6 });
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}
