import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import { convertBmpToLosslessPngPreview, parseAndConvertBmpToPng } from "../lib/bmp-to-png";
import {
  needsBrowserPreviewMime,
  parseHeifStructure,
  renderSafeImagePreview,
  verifyAndDecodeUploadedMedia,
} from "../lib/image-decode";
import { imageSize } from "../lib/imageSize";
import { resolveVerifiedUpload } from "../lib/magic-bytes";

const WIDTH = 16;
const HEIGHT = 12;

function hasCommand(cmd: string): boolean {
  try {
    execFileSync("which", [cmd], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function makeRawRgb(w = WIDTH, h = HEIGHT): Buffer {
  const raw = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      raw[i] = (x * 15 + 10) & 0xff;
      raw[i + 1] = (y * 19 + 20) & 0xff;
      raw[i + 2] = ((x + y) * 9 + 30) & 0xff;
    }
  }
  return raw;
}

function makeBmp24(w = WIDTH, h = HEIGHT, topDown = false): Buffer {
  const rowStride = Math.ceil((w * 3) / 4) * 4;
  const pixelBytes = rowStride * h;
  const buf = Buffer.alloc(54 + pixelBytes);
  buf[0] = 0x42;
  buf[1] = 0x4d;
  buf.writeUInt32LE(buf.length, 2);
  buf.writeUInt32LE(54, 10);
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(w, 18);
  buf.writeInt32LE(topDown ? -h : h, 22);
  buf.writeUInt16LE(1, 26);
  buf.writeUInt16LE(24, 28);
  buf.writeUInt32LE(0, 30);
  buf.writeUInt32LE(pixelBytes, 34);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const off = 54 + y * rowStride + x * 3;
      buf[off] = (x * 11) & 0xff; // B
      buf[off + 1] = (y * 17) & 0xff; // G
      buf[off + 2] = ((x + y) * 7) & 0xff; // R
    }
  }
  return buf;
}

function makeBmp32(w = WIDTH, h = HEIGHT, withAlpha = true, topDown = false): Buffer {
  const rowStride = w * 4;
  const pixelBytes = rowStride * h;
  const buf = Buffer.alloc(54 + pixelBytes);
  buf[0] = 0x42;
  buf[1] = 0x4d;
  buf.writeUInt32LE(buf.length, 2);
  buf.writeUInt32LE(54, 10);
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(w, 18);
  buf.writeInt32LE(topDown ? -h : h, 22);
  buf.writeUInt16LE(1, 26);
  buf.writeUInt16LE(32, 28);
  buf.writeUInt32LE(0, 30);
  buf.writeUInt32LE(pixelBytes, 34);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const off = 54 + y * rowStride + x * 4;
      buf[off] = 40; // B
      buf[off + 1] = 120; // G
      buf[off + 2] = 200; // R
      buf[off + 3] = withAlpha ? (x === 0 ? 0 : 220) : 0; // A
    }
  }
  return buf;
}

function makeBmp8Indexed(w = WIDTH, h = HEIGHT, paletteColors = 16, topDown = false): Buffer {
  const paletteSize = paletteColors * 4;
  const pixelOffset = 54 + paletteSize;
  const rowStride = Math.ceil(w / 4) * 4;
  const pixelBytes = rowStride * h;
  const buf = Buffer.alloc(pixelOffset + pixelBytes);
  buf[0] = 0x42;
  buf[1] = 0x4d;
  buf.writeUInt32LE(buf.length, 2);
  buf.writeUInt32LE(pixelOffset, 10);
  buf.writeUInt32LE(40, 14);
  buf.writeInt32LE(w, 18);
  buf.writeInt32LE(topDown ? -h : h, 22);
  buf.writeUInt16LE(1, 26);
  buf.writeUInt16LE(8, 28);
  buf.writeUInt32LE(0, 30);
  buf.writeUInt32LE(pixelBytes, 34);
  buf.writeUInt32LE(paletteColors, 46); // biClrUsed
  for (let c = 0; c < paletteColors; c++) {
    const p = 54 + c * 4;
    buf[p] = (c * 16) & 0xff; // B
    buf[p + 1] = (255 - c * 10) & 0xff; // G
    buf[p + 2] = (c * 12) & 0xff; // R
    buf[p + 3] = 0;
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      buf[pixelOffset + y * rowStride + x] = (x + y) % paletteColors;
    }
  }
  return buf;
}

function makeIsoStub(brand: string): Buffer {
  const buf = Buffer.alloc(24);
  buf.writeUInt32BE(24, 0);
  buf.write("ftyp", 4, "ascii");
  buf.write(brand, 8, "ascii");
  buf.writeUInt32BE(0, 12);
  buf.write(brand, 16, "ascii");
  buf.write("mif1", 20, "ascii");
  return buf;
}

function makeIsoBox(type: string, payload: Buffer): Buffer {
  const hdr = Buffer.alloc(8);
  hdr.writeUInt32BE(8 + payload.length, 0);
  hdr.write(type, 4, "ascii");
  return Buffer.concat([hdr, payload]);
}

function makeIsoFullBox(type: string, version: number, flags: number, payload: Buffer): Buffer {
  const vf = Buffer.alloc(4);
  vf[0] = version;
  vf[1] = (flags >> 16) & 0xff;
  vf[2] = (flags >> 8) & 0xff;
  vf[3] = flags & 0xff;
  return makeIsoBox(type, Buffer.concat([vf, payload]));
}

function makeMinimalValidHeicWithIrot(w: number, h: number, angle: 0 | 1 | 2 | 3): Buffer {
  const ftypPayload = Buffer.concat([
    Buffer.from("heic", "ascii"),
    Buffer.alloc(4),
    Buffer.from("mif1heic", "ascii"),
  ]);
  const ftyp = makeIsoBox("ftyp", ftypPayload);

  const hdlr = makeIsoFullBox(
    "hdlr",
    0,
    0,
    Buffer.concat([Buffer.alloc(4), Buffer.from("pict", "ascii"), Buffer.alloc(13)]),
  );
  const pitmPayload = Buffer.alloc(2);
  pitmPayload.writeUInt16BE(1, 0);
  const pitm = makeIsoFullBox("pitm", 0, 0, pitmPayload);

  const ispePayload = Buffer.alloc(8);
  ispePayload.writeUInt32BE(w, 0);
  ispePayload.writeUInt32BE(h, 4);
  const ispe = makeIsoFullBox("ispe", 0, 0, ispePayload);
  const hvcC = makeIsoBox("hvcC", Buffer.alloc(24, 1));
  const irot = makeIsoBox("irot", Buffer.from([angle]));
  const ipco = makeIsoBox("ipco", Buffer.concat([ispe, hvcC, irot]));

  // ipma: version=0, flags=0, 1 entry for item 1 associating props 1, 2, 3
  const ipmaPayload = Buffer.from([0, 0, 0, 1, 0, 1, 3, 1, 2, 3]);
  const ipma = makeIsoFullBox("ipma", 0, 0, ipmaPayload);
  const iprp = makeIsoBox("iprp", Buffer.concat([ipco, ipma]));

  const mdatPayload = Buffer.from([0x00, 0x00, 0x00, 0x04, 0x26, 0x01, 0xaf, 0x08]);
  const mdat = makeIsoBox("mdat", mdatPayload);

  // Build placeholder iloc to compute exact mdat payload offset
  const makeIloc = (offset: number, len: number) => {
    const p = Buffer.alloc(2 + 2 + 2 + 2 + 2 + 4 + 4);
    p[0] = 0x44; // offset_size=4, length_size=4
    p[1] = 0x00; // base_offset_size=0
    p.writeUInt16BE(1, 2); // item_count=1
    p.writeUInt16BE(1, 4); // item_id=1
    p.writeUInt16BE(0, 6); // dref=0
    p.writeUInt16BE(1, 8); // extent_count=1
    p.writeUInt32BE(offset, 10);
    p.writeUInt32BE(len, 14);
    return makeIsoFullBox("iloc", 0, 0, p);
  };

  const dummyMeta = makeIsoFullBox("meta", 0, 0, Buffer.concat([hdlr, pitm, iprp, makeIloc(0, 0)]));
  const mdatDataOffset = ftyp.length + dummyMeta.length + 8;
  const meta = makeIsoFullBox(
    "meta",
    0,
    0,
    Buffer.concat([hdlr, pitm, iprp, makeIloc(mdatDataOffset, mdatPayload.length)]),
  );
  return Buffer.concat([ftyp, meta, mdat]);
}

const VALID_PDF_17 = Buffer.from(
  "%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Count 0 /Kids [] >>\nendobj\nxref\n0 3\n0000000000 65535 f \ntrailer\n<< /Size 3 /Root 1 0 R >>\nstartxref\n9\n%%EOF\n",
);

const VALID_PDF_20 = Buffer.from(
  "\xef\xbb\xbf%PDF-2.0\n1 0 obj\n<< /Type /Catalog >>\nendobj\nstartxref\n12\n%%EOF\n",
);

const HEIC_FIXTURE_PATH = join(__dirname, "fixtures/media/sample-real.heic");

describe("Real media decode, structural validation, and browser-safe PNG preview", () => {
  let pngBytes: Buffer;
  let jpegBytes: Buffer;
  let webpBytes: Buffer;
  let gifBytes: Buffer;
  let tiffBytes: Buffer;
  let avifBytes: Buffer;
  let heicBytes: Buffer;
  let bmp24Bytes: Buffer;
  let bmp24TopDownBytes: Buffer;
  let bmp32Bytes: Buffer;
  let bmp8Bytes: Buffer;

  beforeAll(async () => {
    const base = sharp(makeRawRgb(WIDTH, HEIGHT), {
      raw: { width: WIDTH, height: HEIGHT, channels: 3 },
    });
    pngBytes = await base.clone().png().toBuffer();
    jpegBytes = await base.clone().jpeg({ quality: 90 }).toBuffer();
    webpBytes = await base.clone().webp({ quality: 90 }).toBuffer();
    gifBytes = await base.clone().gif().toBuffer();
    tiffBytes = await base.clone().tiff().toBuffer();
    avifBytes = await base.clone().avif({ quality: 75 }).toBuffer();
    heicBytes = readFileSync(HEIC_FIXTURE_PATH);
    bmp24Bytes = makeBmp24(WIDTH, HEIGHT, false);
    bmp24TopDownBytes = makeBmp24(WIDTH, HEIGHT, true);
    bmp32Bytes = makeBmp32(WIDTH, HEIGHT, true, false);
    bmp8Bytes = makeBmp8Indexed(WIDTH, HEIGHT, 16, false);
  });

  it("needsBrowserPreviewMime identifies non-native browser formats accurately", () => {
    for (const m of ["image/bmp", "image/tiff", "image/heic", "image/heif", "IMAGE/HEIC; charset=binary"]) {
      expect(needsBrowserPreviewMime(m), m).toBe(true);
    }
    for (const m of ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif", "application/pdf", "", null, undefined]) {
      expect(needsBrowserPreviewMime(m), String(m)).toBe(false);
    }
  });

  it("verifies and decodes ALL 8 real image formats + PDF 1.7 & PDF 2.0 with exact dimensions", async () => {
    const cases: Array<[string, Buffer, string]> = [
      ["PNG", pngBytes, "image/png"],
      ["JPEG", jpegBytes, "image/jpeg"],
      ["WebP", webpBytes, "image/webp"],
      ["GIF", gifBytes, "image/gif"],
      ["BMP 24-bit", bmp24Bytes, "image/bmp"],
      ["BMP 24-bit top-down", bmp24TopDownBytes, "image/bmp"],
      ["BMP 32-bit", bmp32Bytes, "image/bmp"],
      ["BMP 8-bit indexed", bmp8Bytes, "image/bmp"],
      ["TIFF", tiffBytes, "image/tiff"],
      ["AVIF", avifBytes, "image/avif"],
      ["HEIC (real H.265 fixture)", heicBytes, "image/heic"],
    ];

    for (const [label, buf, mime] of cases) {
      const resolved = resolveVerifiedUpload({ bytes: buf, declaredMime: mime, maxBytes: 10 * 1024 * 1024 });
      expect(resolved.ok, `${label} resolveVerifiedUpload`).toBe(true);
      if (resolved.ok) {
        expect(resolved.mimeType, `${label} canonical mime`).toBe(mime);
      }

      const decoded = await verifyAndDecodeUploadedMedia(buf, mime);
      expect(decoded.ok, `${label} verifyAndDecodeUploadedMedia`).toBe(true);
      if (decoded.ok) {
        expect(decoded.width, `${label} width`).toBe(WIDTH);
        expect(decoded.height, `${label} height`).toBe(HEIGHT);
      }

      // Synchronous header dimension reader must match all 8 image formats too!
      expect(imageSize(buf), `${label} imageSize()`).toEqual({ width: WIDTH, height: HEIGHT });
    }

    // Double-extension .jpg.webp with various declared MIMEs resolves to canonical image/webp & decodes cleanly
    for (const declaredMime of ["image/webp", "", "application/octet-stream", "image/jpeg"]) {
      const resolved = resolveVerifiedUpload({ bytes: webpBytes, declaredMime, maxBytes: 1024 * 1024 });
      expect(resolved.ok).toBe(true);
      if (resolved.ok) {
        expect(resolved.mimeType).toBe("image/webp");
        const decoded = await verifyAndDecodeUploadedMedia(webpBytes, resolved.mimeType);
        expect(decoded).toMatchObject({ ok: true, width: WIDTH, height: HEIGHT, format: "webp" });
      }
    }

    // Real PDF 1.7 and PDF 2.0 pass
    for (const [label, pdf] of [
      ["PDF 1.7", VALID_PDF_17],
      ["PDF 2.0", VALID_PDF_20],
    ] as const) {
      const decoded = await verifyAndDecodeUploadedMedia(pdf, "application/pdf");
      expect(decoded, label).toEqual({ ok: true, width: null, height: null, format: "pdf" });
    }
  });

  it("parseHeifStructure handles real AVIF, real HEIC, and irot 90/270 dimension swapping", () => {
    const avifStruct = parseHeifStructure(avifBytes);
    expect(avifStruct).toMatchObject({ valid: true, width: WIDTH, height: HEIGHT, codec: "av1" });

    const heicStruct = parseHeifStructure(heicBytes);
    expect(heicStruct).toMatchObject({ valid: true, width: WIDTH, height: HEIGHT, codec: "hevc" });

    // irot angle=1 (90° CCW) and angle=3 (270° CCW) swap width and height
    const rot90 = makeMinimalValidHeicWithIrot(400, 200, 1);
    expect(parseHeifStructure(rot90)).toMatchObject({ valid: true, width: 200, height: 400, codec: "hevc" });
    expect(imageSize(rot90)).toEqual({ width: 200, height: 400 });

    const rot270 = makeMinimalValidHeicWithIrot(400, 200, 3);
    expect(parseHeifStructure(rot270)).toMatchObject({ valid: true, width: 200, height: 400, codec: "hevc" });

    const rot180 = makeMinimalValidHeicWithIrot(400, 200, 2);
    expect(parseHeifStructure(rot180)).toMatchObject({ valid: true, width: 400, height: 200, codec: "hevc" });
  });

  it("renders real decodable lossless PNG previews for BMP, TIFF, AVIF, and HEIC without mutating originals", async () => {
    const previewCases: Array<[string, Buffer, string]> = [
      ["BMP 24-bit", bmp24Bytes, "image/bmp"],
      ["BMP 8-bit indexed", bmp8Bytes, "image/bmp"],
      ["BMP 32-bit", bmp32Bytes, "image/bmp"],
      ["TIFF", tiffBytes, "image/tiff"],
      ["AVIF", avifBytes, "image/avif"],
    ];

    if (hasCommand("heif-convert") || hasCommand("ffmpeg")) {
      previewCases.push(["HEIC (real H.265)", heicBytes, "image/heic"]);
    }

    for (const [label, orig, mime] of previewCases) {
      const snapshot = Buffer.from(orig);
      const preview = await renderSafeImagePreview(orig, mime);
      expect(preview.ok, `${label} preview ok`).toBe(true);
      if (preview.ok) {
        expect(preview.mimeType).toBe("image/png");
        // Verify PNG magic signature 89 50 4E 47
        expect(preview.bytes.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        // Verify output PNG is genuinely decodable with matching exact dimensions
        const meta = await sharp(preview.bytes, { failOn: "error" }).metadata();
        expect(meta.format, `${label} preview format`).toBe("png");
        expect(meta.width, `${label} preview width`).toBe(WIDTH);
        expect(meta.height, `${label} preview height`).toBe(HEIGHT);
        await sharp(preview.bytes, { failOn: "error" }).resize(1, 1).raw().toBuffer();
      }
      // Original diagnostic bytes must never be mutated
      expect(orig.equals(snapshot), `${label} original immutable`).toBe(true);
    }

    // Explicitly verify heif-convert path executes on this host when present
    if (hasCommand("heif-convert")) {
      const heicPreview = await renderSafeImagePreview(heicBytes, "image/heic");
      expect(heicPreview.ok).toBe(true);
      if (heicPreview.ok) {
        expect(heicPreview.bytes.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        expect(imageSize(heicPreview.bytes)).toEqual({ width: WIDTH, height: HEIGHT });
      }
    }
  });

  it("hardened BMP parser rejects truncated pixel arrays, bad dimensions, bad pixelOffset, bad DIB size, and out-of-range palette indices", () => {
    // Truncated pixel array
    expect(convertBmpToLosslessPngPreview(bmp24Bytes.subarray(0, bmp24Bytes.length - 1))).toBeNull();
    // Invalid DIB header size
    const badDib = Buffer.from(bmp24Bytes);
    badDib.writeUInt32LE(44, 14);
    expect(parseAndConvertBmpToPng(badDib)).toBeNull();
    // Invalid pixelOffset (< 14 + dibSize)
    const badOffset = Buffer.from(bmp24Bytes);
    badOffset.writeUInt32LE(20, 10);
    expect(parseAndConvertBmpToPng(badOffset)).toBeNull();
    // Dimensions > 16384
    const hugeDim = Buffer.from(bmp24Bytes);
    hugeDim.writeInt32LE(20000, 18);
    expect(parseAndConvertBmpToPng(hugeDim)).toBeNull();
    // Zero width / negative width
    const zeroW = Buffer.from(bmp24Bytes);
    zeroW.writeInt32LE(0, 18);
    expect(parseAndConvertBmpToPng(zeroW)).toBeNull();
    const negW = Buffer.from(bmp24Bytes);
    negW.writeInt32LE(-16, 18);
    expect(parseAndConvertBmpToPng(negW)).toBeNull();
    // 8-bit BMP with out-of-range palette index
    const badIdx = Buffer.from(bmp8Bytes);
    badIdx[54 + 16 * 4] = 99; // palette only has 16 colors
    expect(parseAndConvertBmpToPng(badIdx)).toBeNull();
  });

  it("strictly rejects truncated and corrupted files across EVERY format", async () => {
    // 1. 24-byte ftypheic and ftypavif stubs
    const stubHeic = makeIsoStub("heic");
    const stubAvif = makeIsoStub("avif");
    expect(parseHeifStructure(stubHeic).valid).toBe(false);
    expect(parseHeifStructure(stubAvif).valid).toBe(false);
    expect((await verifyAndDecodeUploadedMedia(stubHeic, "image/heic")).ok).toBe(false);
    expect((await verifyAndDecodeUploadedMedia(stubAvif, "image/avif")).ok).toBe(false);
    expect(imageSize(stubHeic)).toBeNull();
    expect(imageSize(stubAvif)).toBeNull();

    // 2. Truncated JPEG missing EOI
    const truncJpegNoEoi = jpegBytes.subarray(0, jpegBytes.length - 2);
    expect((await verifyAndDecodeUploadedMedia(truncJpegNoEoi, "image/jpeg")).ok).toBe(false);
    // 6-byte JPEG stub
    expect(
      (await verifyAndDecodeUploadedMedia(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), "image/jpeg")).ok,
    ).toBe(false);

    // 3. Corrupt PNG IDAT & zeroed header-only PNG stub
    const corruptPng = Buffer.from(pngBytes);
    const idatIdx = corruptPng.indexOf("IDAT");
    expect(idatIdx).toBeGreaterThan(0);
    corruptPng[idatIdx + 6] ^= 0xff;
    corruptPng[idatIdx + 7] ^= 0xff;
    expect((await verifyAndDecodeUploadedMedia(corruptPng, "image/png")).ok).toBe(false);

    const headerOnlyPng = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from([0, 0, 0, 13]),
      Buffer.from("IHDR"),
      Buffer.alloc(25, 0),
    ]);
    expect((await verifyAndDecodeUploadedMedia(headerOnlyPng, "image/png")).ok).toBe(false);

    // 4. Truncated WebP
    const truncWebp = webpBytes.subarray(0, Math.floor(webpBytes.length / 2));
    expect((await verifyAndDecodeUploadedMedia(truncWebp, "image/webp")).ok).toBe(false);

    // 5. Truncated GIF
    const truncGif = gifBytes.subarray(0, Math.floor(gifBytes.length / 2));
    expect((await verifyAndDecodeUploadedMedia(truncGif, "image/gif")).ok).toBe(false);

    // 6. Truncated BMP
    const truncBmp = bmp24Bytes.subarray(0, bmp24Bytes.length - 8);
    expect((await verifyAndDecodeUploadedMedia(truncBmp, "image/bmp")).ok).toBe(false);

    // 7. Truncated TIFF
    const truncTiff = tiffBytes.subarray(0, Math.floor(tiffBytes.length / 2));
    expect((await verifyAndDecodeUploadedMedia(truncTiff, "image/tiff")).ok).toBe(false);

    // 8. Truncated AVIF
    const truncAvif = avifBytes.subarray(0, Math.floor(avifBytes.length / 2));
    expect((await verifyAndDecodeUploadedMedia(truncAvif, "image/avif")).ok).toBe(false);

    // 9. Truncated HEIC (cuts off mdat -> fails parseHeifStructure iloc bounds immediately)
    const truncHeic = heicBytes.subarray(0, heicBytes.length - 10);
    expect(parseHeifStructure(truncHeic).valid).toBe(false);
    expect((await verifyAndDecodeUploadedMedia(truncHeic, "image/heic")).ok).toBe(false);

    // 10. Corrupted HEIC mdat bitstream (when heif-convert or ffmpeg is installed, bitstream decode rejects!)
    if (hasCommand("heif-convert") || hasCommand("ffmpeg")) {
      const corruptHeic = Buffer.from(heicBytes);
      const mdatIdx = corruptHeic.indexOf("mdat");
      expect(mdatIdx).toBeGreaterThan(0);
      for (let i = mdatIdx + 4; i < corruptHeic.length; i++) {
        corruptHeic[i] ^= 0xaa;
      }
      expect((await verifyAndDecodeUploadedMedia(corruptHeic, "image/heic")).ok).toBe(false);
    }

    // 11. Truncated / stub PDFs (missing %%EOF or missing object/xref structure)
    expect((await verifyAndDecodeUploadedMedia(Buffer.from("%PDF-2.0\n"), "application/pdf")).ok).toBe(false);
    expect((await verifyAndDecodeUploadedMedia(Buffer.from("%PDF-1.7\n1 0 obj\n<< >>\nendobj\n"), "application/pdf")).ok).toBe(false);
    expect((await verifyAndDecodeUploadedMedia(Buffer.from("%PDF-1.4\njust-text\n%%EOF\n"), "application/pdf")).ok).toBe(false);
  });
});
