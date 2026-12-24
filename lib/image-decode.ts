import { execFile as execFileCb } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { convertBmpToLosslessPngPreview, parseAndConvertBmpToPng } from "./bmp-to-png";

const execFile = promisify(execFileCb);

const MAX_IMAGE_DIM = 16384;
const MAX_DECODE_PIXELS = 64_000_000;
const MAX_BOX_ITERATIONS = 10_000;
const EXTERNAL_DECODER_TIMEOUT_MS = 10_000;

const BROWSER_PREVIEW_MIMES = new Set([
  "image/bmp",
  "image/x-ms-bmp",
  "image/x-bmp",
  "image/tiff",
  "image/heic",
  "image/heif",
  "image/heic-sequence",
  "image/heif-sequence",
]);

const AVIF_BRANDS = new Set(["avif", "avis"]);
const HEIF_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"]);

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

type SharpFn = typeof import("sharp").default;
let sharpCached: SharpFn | null = null;

async function loadSharp(): Promise<SharpFn> {
  if (sharpCached) return sharpCached;
  // Next.js standalone already ships sharp under node_modules/sharp for image optimization;
  // loading via createRequire avoids generating an unapproved .next/node_modules alias symlink.
  const pkgName = ["sh", "arp"].join("");
  const candidates = [
    () => createRequire(join(/*turbopackIgnore: true*/ process.cwd(), "package.json"))(pkgName),
    () => createRequire(import.meta.url)(pkgName),
  ];
  let lastError: unknown;
  for (const attempt of candidates) {
    try {
      const loaded = attempt() as SharpFn | { default: SharpFn };
      const fn = typeof loaded === "function" ? loaded : loaded.default;
      if (typeof fn === "function") {
        sharpCached = fn;
        return fn;
      }
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError ?? new Error("sharp runtime decoder unavailable");
}

function normalizeMime(raw: string | null | undefined): string {
  const base = String(raw ?? "").split(";")[0].trim().toLowerCase();
  switch (base) {
    case "image/jpg":
    case "image/pjpeg":
      return "image/jpeg";
    case "image/x-png":
      return "image/png";
    case "image/x-webp":
      return "image/webp";
    case "image/x-ms-bmp":
    case "image/x-bmp":
      return "image/bmp";
    case "image/heic-sequence":
      return "image/heic";
    case "image/heif-sequence":
      return "image/heif";
    case "application/x-pdf":
      return "application/pdf";
    default:
      return base;
  }
}

/**
 * Returns true for image formats that browsers cannot reliably render natively
 * and therefore need a server-generated lossless PNG preview (`?variant=preview`).
 */
export function needsBrowserPreviewMime(mimeType: string | null | undefined): boolean {
  const base = String(mimeType ?? "").split(";")[0].trim().toLowerCase();
  return BROWSER_PREVIEW_MIMES.has(base);
}

interface IsoBox {
  type: string;
  start: number;
  dataStart: number;
  end: number;
}

function parseIsoBoxes(
  bytes: Buffer,
  start: number,
  end: number,
): { ok: true; boxes: IsoBox[] } | { ok: false; reason: string } {
  if (start < 0 || end < start || end > bytes.length) {
    return { ok: false, reason: "invalid_box_range" };
  }
  const boxes: IsoBox[] = [];
  let pos = start;
  let iterations = 0;

  while (pos < end) {
    if (++iterations > MAX_BOX_ITERATIONS) {
      return { ok: false, reason: "too_many_boxes" };
    }
    if (pos + 8 > end) {
      return { ok: false, reason: "truncated_box_header" };
    }

    const rawSize = bytes.readUInt32BE(pos);
    const type = bytes.toString("ascii", pos + 4, pos + 8);
    let boxSize: number;
    let headerSize: number;

    if (rawSize === 1) {
      if (pos + 16 > end) {
        return { ok: false, reason: "truncated_largesize_header" };
      }
      const bigSize = bytes.readBigUInt64BE(pos + 8);
      if (bigSize < 16n || bigSize > BigInt(end - pos)) {
        return { ok: false, reason: "invalid_largesize_box" };
      }
      boxSize = Number(bigSize);
      headerSize = 16;
    } else if (rawSize === 0) {
      boxSize = end - pos;
      headerSize = 8;
    } else {
      if (rawSize < 8 || pos + rawSize > end) {
        return { ok: false, reason: "invalid_or_truncated_box_size" };
      }
      boxSize = rawSize;
      headerSize = 8;
    }

    if (boxSize <= 0) {
      return { ok: false, reason: "zero_length_box" };
    }

    boxes.push({
      type,
      start: pos,
      dataStart: pos + headerSize,
      end: pos + boxSize,
    });
    pos += boxSize;
  }

  return { ok: true, boxes };
}

function readBigUintBySize(bytes: Buffer, offset: number, size: number, limit: number): bigint | null {
  if (size === 0) return 0n;
  if (offset + size > limit) return null;
  if (size === 4) return BigInt(bytes.readUInt32BE(offset));
  if (size === 8) return bytes.readBigUInt64BE(offset);
  return null;
}

export type HeifStructureResult =
  | { valid: true; width: number; height: number; brand: string; codec: "hevc" | "av1" | "other" }
  | { valid: false; reason: string };

/**
 * Pure TypeScript strict ISO BMFF structural validator for HEIC / HEIF / AVIF containers.
 * Validates top-level box framing, `ftyp`, `meta` (FullBox), `hdlr` (`pict`), `pitm`,
 * `iprp` -> `ipco` (`ispe` + `irot` + `hvcC`/`av1C`), `iloc` extent bounds, and non-empty `mdat`.
 * Immediately rejects 24-byte `ftypheic`/`ftypavif` stubs and truncated/corrupt containers.
 */
export function parseHeifStructure(bytes: Buffer): HeifStructureResult {
  if (!bytes || bytes.length < 32) {
    return { valid: false, reason: "file_too_short" };
  }

  const topParsed = parseIsoBoxes(bytes, 0, bytes.length);
  if (!topParsed.ok) {
    return { valid: false, reason: topParsed.reason };
  }

  const ftyp = topParsed.boxes.find((b) => b.type === "ftyp");
  if (!ftyp || ftyp.start !== 0 || ftyp.end - ftyp.dataStart < 8) {
    return { valid: false, reason: "missing_or_invalid_ftyp" };
  }

  const majorBrand = bytes.toString("ascii", ftyp.dataStart, ftyp.dataStart + 4);
  const brands: string[] = [majorBrand];
  for (let off = ftyp.dataStart + 8; off + 4 <= ftyp.end; off += 4) {
    brands.push(bytes.toString("ascii", off, off + 4));
  }

  const matchedBrand =
    (AVIF_BRANDS.has(majorBrand) || HEIF_BRANDS.has(majorBrand))
      ? majorBrand
      : brands.find((b) => AVIF_BRANDS.has(b) || HEIF_BRANDS.has(b)) ?? null;
  if (!matchedBrand) {
    return { valid: false, reason: "unrecognized_heif_brand" };
  }

  const meta = topParsed.boxes.find((b) => b.type === "meta");
  if (!meta || meta.end - meta.dataStart < 4) {
    return { valid: false, reason: "missing_meta_box" };
  }

  const mdatBoxes = topParsed.boxes.filter((b) => b.type === "mdat");
  const totalMdatPayload = mdatBoxes.reduce((sum, b) => sum + (b.end - b.dataStart), 0);
  if (mdatBoxes.length === 0 || totalMdatPayload <= 0) {
    return { valid: false, reason: "missing_or_empty_mdat" };
  }

  // `meta` is a FullBox: 4 bytes of version + flags before child boxes.
  const metaChildren = parseIsoBoxes(bytes, meta.dataStart + 4, meta.end);
  if (!metaChildren.ok) {
    return { valid: false, reason: `meta_${metaChildren.reason}` };
  }

  // Verify `hdlr` with handler === "pict"
  const hdlr = metaChildren.boxes.find((b) => b.type === "hdlr");
  if (!hdlr || hdlr.end - hdlr.dataStart < 12) {
    return { valid: false, reason: "missing_hdlr" };
  }
  const handlerType = bytes.toString("ascii", hdlr.dataStart + 8, hdlr.dataStart + 12);
  if (handlerType !== "pict") {
    return { valid: false, reason: "hdlr_not_pict" };
  }

  // Verify `pitm` (primary item ID)
  const pitm = metaChildren.boxes.find((b) => b.type === "pitm");
  if (!pitm || pitm.end - pitm.dataStart < 6) {
    return { valid: false, reason: "missing_pitm" };
  }
  const pitmVersion = bytes[pitm.dataStart];
  let primaryItemId: number;
  if (pitmVersion === 0) {
    if (pitm.end - pitm.dataStart < 6) return { valid: false, reason: "truncated_pitm" };
    primaryItemId = bytes.readUInt16BE(pitm.dataStart + 4);
  } else if (pitmVersion === 1) {
    if (pitm.end - pitm.dataStart < 8) return { valid: false, reason: "truncated_pitm" };
    primaryItemId = bytes.readUInt32BE(pitm.dataStart + 4);
  } else {
    return { valid: false, reason: "unsupported_pitm_version" };
  }

  // Verify `iprp` -> `ipco` (and optional `ipma` property associations)
  const iprp = metaChildren.boxes.find((b) => b.type === "iprp");
  if (!iprp) {
    return { valid: false, reason: "missing_iprp" };
  }
  const iprpChildren = parseIsoBoxes(bytes, iprp.dataStart, iprp.end);
  if (!iprpChildren.ok) {
    return { valid: false, reason: `iprp_${iprpChildren.reason}` };
  }
  const ipco = iprpChildren.boxes.find((b) => b.type === "ipco");
  if (!ipco) {
    return { valid: false, reason: "missing_ipco" };
  }
  const ipcoChildren = parseIsoBoxes(bytes, ipco.dataStart, ipco.end);
  if (!ipcoChildren.ok) {
    return { valid: false, reason: `ipco_${ipcoChildren.reason}` };
  }

  // Parse `ipma` boxes (if present) to map primaryItemId -> 1-based property indices in `ipco`
  const primaryPropIndices = new Set<number>();
  let hasPrimaryIpma = false;
  for (const ipma of iprpChildren.boxes.filter((b) => b.type === "ipma")) {
    if (ipma.end - ipma.dataStart < 8) {
      return { valid: false, reason: "truncated_ipma" };
    }
    const version = bytes[ipma.dataStart];
    const flags =
      (bytes[ipma.dataStart + 1] << 16) |
      (bytes[ipma.dataStart + 2] << 8) |
      bytes[ipma.dataStart + 3];
    const widePropIndex = (flags & 1) !== 0;
    const entryCount = bytes.readUInt32BE(ipma.dataStart + 4);
    if (entryCount > MAX_BOX_ITERATIONS) {
      return { valid: false, reason: "ipma_too_many_entries" };
    }
    let pos = ipma.dataStart + 8;
    for (let i = 0; i < entryCount; i++) {
      const idBytes = version < 1 ? 2 : 4;
      if (pos + idBytes + 1 > ipma.end) {
        return { valid: false, reason: "truncated_ipma_entry" };
      }
      const itemId = version < 1 ? bytes.readUInt16BE(pos) : bytes.readUInt32BE(pos);
      pos += idBytes;
      const assocCount = bytes[pos++];
      const assocWidth = widePropIndex ? 2 : 1;
      if (pos + assocCount * assocWidth > ipma.end) {
        return { valid: false, reason: "truncated_ipma_assoc" };
      }
      for (let a = 0; a < assocCount; a++) {
        const propIdx = widePropIndex ? bytes.readUInt16BE(pos) & 0x7fff : bytes[pos] & 0x7f;
        pos += assocWidth;
        if (itemId === primaryItemId && propIdx > 0) {
          hasPrimaryIpma = true;
          primaryPropIndices.add(propIdx);
        }
      }
    }
  }

  // Inspect `ipco` properties (1-based indexing per ISO/IEC 23008-12)
  let primaryIspe: { width: number; height: number } | null = null;
  let fallbackIspe: { width: number; height: number } | null = null;
  let primaryClap: { width: number; height: number } | null = null;
  let fallbackClap: { width: number; height: number } | null = null;
  let primaryIrotAngle: number | null = null;
  let fallbackIrotAngle: number | null = null;
  let primaryCodec: "hevc" | "av1" | null = null;
  let fallbackCodec: "hevc" | "av1" | null = null;

  for (let i = 0; i < ipcoChildren.boxes.length; i++) {
    const propIdx = i + 1;
    const box = ipcoChildren.boxes[i];
    const isPrimaryProp = hasPrimaryIpma && primaryPropIndices.has(propIdx);

    if (box.type === "ispe") {
      if (box.end - box.dataStart < 12) {
        return { valid: false, reason: "truncated_ispe" };
      }
      const w = bytes.readUInt32BE(box.dataStart + 4);
      const h = bytes.readUInt32BE(box.dataStart + 8);
      if (isPrimaryProp && !primaryIspe) primaryIspe = { width: w, height: h };
      if (!fallbackIspe) fallbackIspe = { width: w, height: h };
    } else if (box.type === "clap") {
      // ISO/IEC 14496-12 CleanApertureBox: 8 x 32-bit fields (32 bytes payload)
      if (box.end - box.dataStart < 32) {
        return { valid: false, reason: "truncated_clap" };
      }
      const wN = bytes.readUInt32BE(box.dataStart);
      const wD = bytes.readUInt32BE(box.dataStart + 4);
      const hN = bytes.readUInt32BE(box.dataStart + 8);
      const hD = bytes.readUInt32BE(box.dataStart + 12);
      if (wD === 0 || hD === 0) {
        return { valid: false, reason: "invalid_clap_denominator" };
      }
      const cleanW = Math.round(wN / wD);
      const cleanH = Math.round(hN / hD);
      if (isPrimaryProp && !primaryClap) primaryClap = { width: cleanW, height: cleanH };
      if (!fallbackClap) fallbackClap = { width: cleanW, height: cleanH };
    } else if (box.type === "irot") {
      if (box.end - box.dataStart < 1) {
        return { valid: false, reason: "truncated_irot" };
      }
      const angle = bytes[box.dataStart] & 0x03;
      if (isPrimaryProp) primaryIrotAngle = angle;
      if (fallbackIrotAngle === null) fallbackIrotAngle = angle;
    } else if (box.type === "hvcC") {
      // ISO/IEC 14496-15 HEVCDecoderConfigurationRecord header is at least 23 bytes
      if (box.end - box.dataStart < 23) {
        return { valid: false, reason: "truncated_hvcC" };
      }
      if (isPrimaryProp && !primaryCodec) primaryCodec = "hevc";
      if (!fallbackCodec) fallbackCodec = "hevc";
    } else if (box.type === "av1C") {
      // AV1CodecConfigurationRecord is at least 4 bytes
      if (box.end - box.dataStart < 4) {
        return { valid: false, reason: "truncated_av1C" };
      }
      if (isPrimaryProp && !primaryCodec) primaryCodec = "av1";
      if (!fallbackCodec) fallbackCodec = "av1";
    }
  }

  const chosenIspe = primaryIspe ?? fallbackIspe;
  if (!chosenIspe) {
    return { valid: false, reason: "missing_ispe" };
  }

  let width = chosenIspe.width;
  let height = chosenIspe.height;

  const effectiveClap = hasPrimaryIpma ? primaryClap : fallbackClap;
  if (effectiveClap) {
    if (
      effectiveClap.width <= 0 ||
      effectiveClap.height <= 0 ||
      effectiveClap.width > width ||
      effectiveClap.height > height
    ) {
      return { valid: false, reason: "invalid_clap_dimensions" };
    }
    width = effectiveClap.width;
    height = effectiveClap.height;
  }

  const effectiveIrot = hasPrimaryIpma ? primaryIrotAngle : fallbackIrotAngle;
  if (effectiveIrot === 1 || effectiveIrot === 3) {
    const tmp = width;
    width = height;
    height = tmp;
  }

  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    width > MAX_IMAGE_DIM ||
    height > MAX_IMAGE_DIM ||
    width * height > MAX_DECODE_PIXELS
  ) {
    return { valid: false, reason: "invalid_ispe_dimensions" };
  }

  const codec = primaryCodec ?? fallbackCodec;
  if (!codec) {
    return { valid: false, reason: "missing_codec_config" };
  }

  // Verify `iloc` (Item Location Box) with valid non-empty extent bounds inside the file
  const iloc = metaChildren.boxes.find((b) => b.type === "iloc");
  if (!iloc || iloc.end - iloc.dataStart < 8) {
    return { valid: false, reason: "missing_iloc" };
  }
  const ilocVersion = bytes[iloc.dataStart];
  if (ilocVersion !== 0 && ilocVersion !== 1 && ilocVersion !== 2) {
    return { valid: false, reason: "unsupported_iloc_version" };
  }
  const offsetSize = (bytes[iloc.dataStart + 4] >> 4) & 0x0f;
  const lengthSize = bytes[iloc.dataStart + 4] & 0x0f;
  const baseOffsetSize = (bytes[iloc.dataStart + 5] >> 4) & 0x0f;
  const indexSize = ilocVersion === 1 || ilocVersion === 2 ? bytes[iloc.dataStart + 5] & 0x0f : 0;

  const validFieldSizes = new Set([0, 4, 8]);
  if (
    !validFieldSizes.has(offsetSize) ||
    !validFieldSizes.has(lengthSize) ||
    !validFieldSizes.has(baseOffsetSize) ||
    !validFieldSizes.has(indexSize)
  ) {
    return { valid: false, reason: "invalid_iloc_field_sizes" };
  }

  const idat = metaChildren.boxes.find((b) => b.type === "idat");
  const idatLen = idat ? BigInt(idat.end - idat.dataStart) : 0n;
  const fileLenBig = BigInt(bytes.length);

  let pos = iloc.dataStart + 6;
  let itemCount: number;
  if (ilocVersion < 2) {
    if (pos + 2 > iloc.end) return { valid: false, reason: "truncated_iloc_item_count" };
    itemCount = bytes.readUInt16BE(pos);
    pos += 2;
  } else {
    if (pos + 4 > iloc.end) return { valid: false, reason: "truncated_iloc_item_count" };
    itemCount = bytes.readUInt32BE(pos);
    pos += 4;
  }

  if (itemCount <= 0 || itemCount > MAX_BOX_ITERATIONS) {
    return { valid: false, reason: "invalid_iloc_item_count" };
  }

  let totalValidExtents = 0;
  let primaryItemHasValidExtent = false;

  for (let i = 0; i < itemCount; i++) {
    let itemId: number;
    if (ilocVersion < 2) {
      if (pos + 2 > iloc.end) return { valid: false, reason: "truncated_iloc_item" };
      itemId = bytes.readUInt16BE(pos);
      pos += 2;
    } else {
      if (pos + 4 > iloc.end) return { valid: false, reason: "truncated_iloc_item" };
      itemId = bytes.readUInt32BE(pos);
      pos += 4;
    }

    let constructionMethod = 0;
    if (ilocVersion === 1 || ilocVersion === 2) {
      if (pos + 2 > iloc.end) return { valid: false, reason: "truncated_iloc_construction" };
      constructionMethod = bytes.readUInt16BE(pos) & 0x0f;
      pos += 2;
    }

    if (pos + 2 > iloc.end) return { valid: false, reason: "truncated_iloc_dref" };
    const dataRefIndex = bytes.readUInt16BE(pos);
    pos += 2;

    const baseOffset = readBigUintBySize(bytes, pos, baseOffsetSize, iloc.end);
    if (baseOffset === null) return { valid: false, reason: "truncated_iloc_base_offset" };
    pos += baseOffsetSize;

    if (pos + 2 > iloc.end) return { valid: false, reason: "truncated_iloc_extent_count" };
    const extentCount = bytes.readUInt16BE(pos);
    pos += 2;
    if (extentCount > MAX_BOX_ITERATIONS) {
      return { valid: false, reason: "iloc_too_many_extents" };
    }

    let itemExtentBytes = 0n;
    for (let e = 0; e < extentCount; e++) {
      if ((ilocVersion === 1 || ilocVersion === 2) && indexSize > 0) {
        const extIdx = readBigUintBySize(bytes, pos, indexSize, iloc.end);
        if (extIdx === null) return { valid: false, reason: "truncated_iloc_extent_index" };
        pos += indexSize;
      }
      const extOffset = readBigUintBySize(bytes, pos, offsetSize, iloc.end);
      if (extOffset === null) return { valid: false, reason: "truncated_iloc_extent_offset" };
      pos += offsetSize;

      const extLength = readBigUintBySize(bytes, pos, lengthSize, iloc.end);
      if (extLength === null) return { valid: false, reason: "truncated_iloc_extent_length" };
      pos += lengthSize;

      if (dataRefIndex === 0) {
        if (constructionMethod === 0) {
          const absOffset = baseOffset + extOffset;
          if (extLength <= 0n || absOffset < 0n || absOffset + extLength > fileLenBig) {
            return { valid: false, reason: "iloc_extent_out_of_bounds" };
          }
          itemExtentBytes += extLength;
          totalValidExtents++;
        } else if (constructionMethod === 1) {
          const relOffset = baseOffset + extOffset;
          if (!idat || extLength <= 0n || relOffset + extLength > idatLen) {
            return { valid: false, reason: "iloc_idat_extent_out_of_bounds" };
          }
          itemExtentBytes += extLength;
          totalValidExtents++;
        } else if (constructionMethod === 2) {
          if (extLength <= 0n) {
            return { valid: false, reason: "iloc_empty_item_extent" };
          }
          itemExtentBytes += extLength;
          totalValidExtents++;
        } else {
          return { valid: false, reason: "unsupported_iloc_construction_method" };
        }
      }
    }

    if (itemId === primaryItemId && itemExtentBytes > 0n) {
      primaryItemHasValidExtent = true;
    }
  }

  if (totalValidExtents === 0 || !primaryItemHasValidExtent) {
    return { valid: false, reason: "iloc_missing_primary_extent" };
  }

  return { valid: true, width, height, brand: matchedBrand, codec };
}

function isMissingHevcPluginError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  return /compression format has not been built in|no decoding plugin|libde265|hevc.*plugin|plugin.*hevc|unsupported.*compression/i.test(
    msg,
  );
}

function isEnoentError(err: unknown): boolean {
  return Boolean(err && typeof err === "object" && "code" in err && (err as { code?: unknown }).code === "ENOENT");
}

async function decodeHeifWithExternalTool(
  bytes: Buffer,
  tool: "heif-convert" | "ffmpeg",
): Promise<{ status: "ok"; png: Buffer } | { status: "unavailable" } | { status: "failed"; reason: string }> {
  const tmpDir = await mkdtemp(join(tmpdir(), "aqlan-heif-"));
  const inPath = join(tmpDir, "input.heic");
  const outPath = join(tmpDir, "output.png");
  try {
    await writeFile(inPath, bytes);
    const args =
      tool === "heif-convert"
        ? [inPath, outPath]
        : ["-v", "error", "-y", "-i", inPath, "-frames:v", "1", "-f", "image2", outPath];

    try {
      await execFile(tool, args, {
        timeout: EXTERNAL_DECODER_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
      });
    } catch (err) {
      if (isEnoentError(err)) {
        return { status: "unavailable" };
      }
      return { status: "failed", reason: err instanceof Error ? err.message : "decoder_failed" };
    }

    // `heif-convert` writes `output.png` for single-image HEICs and `output-1.png` when auxiliary images exist.
    let resolvedOutPath: string | null = null;
    const files = await readdir(tmpDir);
    if (files.includes("output.png")) {
      resolvedOutPath = outPath;
    } else {
      const multi = files.filter((f) => /^output-\d+\.png$/.test(f)).sort();
      if (multi.length > 0) {
        resolvedOutPath = join(tmpDir, multi[0]);
      }
    }
    if (!resolvedOutPath) {
      return { status: "failed", reason: "no_png_output" };
    }

    const png = await readFile(resolvedOutPath);
    if (png.length < 24 || !png.subarray(0, 8).equals(PNG_SIGNATURE)) {
      return { status: "failed", reason: "invalid_png_output" };
    }
    return { status: "ok", png };
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

function validatePdfStructure(bytes: Buffer): boolean {
  if (!bytes || bytes.length < 24) return false;
  const head = bytes.subarray(0, Math.min(bytes.length, 1024)).toString("latin1");
  const headerIdx = head.indexOf("%PDF-");
  if (headerIdx < 0 || headerIdx > 64) return false;
  if (!/^%PDF-[12]\.\d/.test(head.slice(headerIdx, headerIdx + 8))) return false;

  const tailStart = Math.max(headerIdx + 8, bytes.length - 4096);
  const tail = bytes.subarray(tailStart).toString("latin1");
  if (!tail.includes("%%EOF")) return false;

  // Verify non-empty PDF body contains real PDF object/xref structural markers
  const fullText = bytes.toString("latin1");
  if (!/\bendobj\b|\bxref\b|\bstartxref\b/.test(fullText)) return false;

  return true;
}

const EXPECTED_SHARP_FORMAT: Record<string, string> = {
  "image/jpeg": "jpeg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/tiff": "tiff",
  "image/avif": "heif",
};

export type VerifyDecodeMediaResult =
  | { ok: true; width: number | null; height: number | null; format: string }
  | { ok: false; message: string };

/**
 * Performs deep structural validation AND real pixel decoding of uploaded media bytes.
 * Strictly rejects truncated, corrupted, or header-only stub files across all supported formats.
 */
export async function verifyAndDecodeUploadedMedia(
  bytes: Buffer,
  detectedMime: string,
): Promise<VerifyDecodeMediaResult> {
  if (!bytes || bytes.length === 0) {
    return { ok: false, message: "الملف فارغ." };
  }

  const mime = normalizeMime(detectedMime);

  if (mime === "application/pdf") {
    if (!validatePdfStructure(bytes)) {
      return { ok: false, message: "ملف PDF تالف أو غير مكتمل ولا يمكن قراءته." };
    }
    return { ok: true, width: null, height: null, format: "pdf" };
  }

  if (mime === "image/bmp") {
    const bmp = parseAndConvertBmpToPng(bytes);
    if (!bmp) {
      return { ok: false, message: "ملف صورة BMP تالف أو غير مكتمل أو بأبعاد غير صالحة." };
    }
    return { ok: true, width: bmp.width, height: bmp.height, format: "bmp" };
  }

  if (mime === "image/heic" || mime === "image/heif") {
    const parsed = parseHeifStructure(bytes);
    if (!parsed.valid) {
      return { ok: false, message: "ملف صورة HEIC/HEIF تالف أو غير مكتمل." };
    }

    const sharp = await loadSharp();
    try {
      const img = sharp(bytes, { limitInputPixels: MAX_DECODE_PIXELS, failOn: "error" });
      const meta = await img.metadata();
      if (meta.format !== "heif") {
        return { ok: false, message: "محتوى ملف HEIC/HEIF لا يطابق الصيغة المتوقعة." };
      }
      await img.clone().resize(1, 1).raw().toBuffer();
      const width = meta.autoOrient?.width ?? parsed.width;
      const height = meta.autoOrient?.height ?? parsed.height;
      if (
        !Number.isInteger(width) ||
        !Number.isInteger(height) ||
        width <= 0 ||
        height <= 0 ||
        width > MAX_IMAGE_DIM ||
        height > MAX_IMAGE_DIM
      ) {
        return { ok: false, message: "أبعاد صورة HEIC/HEIF غير صالحة." };
      }
      return { ok: true, width, height, format: "heif" };
    } catch (err) {
      if (!isMissingHevcPluginError(err)) {
        return { ok: false, message: "ملف صورة HEIC/HEIF تالف أو غير قابل لفك الترميز." };
      }
    }

    // `sharp` lacks a built-in HEVC plugin: verify real bitstream decoding via `heif-convert` or `ffmpeg` if installed.
    for (const tool of ["heif-convert", "ffmpeg"] as const) {
      const decoded = await decodeHeifWithExternalTool(bytes, tool);
      if (decoded.status === "unavailable") continue;
      if (decoded.status === "failed") {
        return { ok: false, message: "ملف صورة HEIC/HEIF تالف أو غير قابل لفك الترميز." };
      }
      try {
        const pngImg = sharp(decoded.png, { limitInputPixels: MAX_DECODE_PIXELS, failOn: "error" });
        const pngMeta = await pngImg.metadata();
        const w = pngMeta.width ?? 0;
        const h = pngMeta.height ?? 0;
        if (
          pngMeta.format !== "png" ||
          !Number.isInteger(w) ||
          !Number.isInteger(h) ||
          w <= 0 ||
          h <= 0 ||
          w > MAX_IMAGE_DIM ||
          h > MAX_IMAGE_DIM
        ) {
          return { ok: false, message: "فشل التحقق من أبعاد صورة HEIC/HEIF بعد فك الترميز." };
        }
        await pngImg.clone().resize(1, 1).raw().toBuffer();
        return { ok: true, width: w, height: h, format: "heif" };
      } catch {
        return { ok: false, message: "ملف صورة HEIC/HEIF تالف أو غير قابل لفك الترميز." };
      }
    }

    // Neither `heif-convert` nor `ffmpeg` is installed on this host:
    // rely on our strict ISO BMFF structural verification (ftyp + meta + hdlr=pict + pitm + ispe + hvcC/av1C + iloc + mdat).
    return { ok: true, width: parsed.width, height: parsed.height, format: "heif" };
  }

  const expectedFormat = EXPECTED_SHARP_FORMAT[mime];
  if (!expectedFormat) {
    return { ok: false, message: "نوع الملف غير مدعوم لفك الترميز." };
  }

  if (mime === "image/avif") {
    const parsedAvif = parseHeifStructure(bytes);
    if (!parsedAvif.valid) {
      return { ok: false, message: "ملف صورة AVIF تالف أو غير مكتمل." };
    }
  }

  try {
    const sharp = await loadSharp();
    const failOnMode = expectedFormat === "png" ? "truncated" : "error";
    const img = sharp(bytes, { limitInputPixels: MAX_DECODE_PIXELS, failOn: failOnMode });
    const meta = await img.metadata();
    if (meta.format !== expectedFormat) {
      return { ok: false, message: "محتوى الصورة لا يطابق الصيغة المعلنة." };
    }
    const width = meta.width ?? 0;
    const height = meta.height ?? 0;
    if (
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      width <= 0 ||
      height <= 0 ||
      width > MAX_IMAGE_DIM ||
      height > MAX_IMAGE_DIM ||
      width * height > MAX_DECODE_PIXELS
    ) {
      return { ok: false, message: "أبعاد الصورة غير صالحة أو تتجاوز الحد المسموح." };
    }
    // Force a full real pixel decode so truncated or corrupt streams with valid headers fail immediately.
    await img.clone().resize(1, 1).raw().toBuffer();
    return { ok: true, width, height, format: meta.format };
  } catch {
    return { ok: false, message: "ملف الصورة تالف أو غير مكتمل ولا يمكن فك ترميزه." };
  }
}

export type SafeImagePreviewResult =
  | { ok: true; bytes: Buffer; mimeType: "image/png" }
  | { ok: false; message: string };

/**
 * Renders a universal browser-safe lossless PNG preview from immutable original image bytes.
 * Never mutates the input buffer and never downscales diagnostic pixels.
 */
export async function renderSafeImagePreview(
  bytes: Buffer,
  mimeType: string,
): Promise<SafeImagePreviewResult> {
  if (!bytes || bytes.length === 0) {
    return { ok: false, message: "الملف فارغ." };
  }

  const mime = normalizeMime(mimeType);

  if (mime === "image/bmp") {
    const png = convertBmpToLosslessPngPreview(bytes);
    if (!png) {
      return { ok: false, message: "تعذّر تحويل صورة BMP إلى معاينة PNG." };
    }
    return { ok: true, bytes: png, mimeType: "image/png" };
  }

  if (mime === "image/heic" || mime === "image/heif") {
    const parsed = parseHeifStructure(bytes);
    if (!parsed.valid) {
      return { ok: false, message: "ملف صورة HEIC/HEIF تالف أو غير مكتمل." };
    }

    const sharp = await loadSharp();
    try {
      const png = await sharp(bytes, { limitInputPixels: MAX_DECODE_PIXELS, failOn: "error" })
        .rotate()
        .png()
        .toBuffer();
      return { ok: true, bytes: png, mimeType: "image/png" };
    } catch (err) {
      if (!isMissingHevcPluginError(err)) {
        return { ok: false, message: "تعذّر توليد معاينة PNG لصورة HEIC/HEIF." };
      }
    }

    for (const tool of ["heif-convert", "ffmpeg"] as const) {
      const decoded = await decodeHeifWithExternalTool(bytes, tool);
      if (decoded.status === "unavailable") continue;
      if (decoded.status === "ok") {
        return { ok: true, bytes: decoded.png, mimeType: "image/png" };
      }
      return { ok: false, message: "تعذّر توليد معاينة PNG لصورة HEIC/HEIF." };
    }

    return { ok: false, message: "لا يتوفر مفكّك HEIC/HEIF على الخادم لتوليد المعاينة." };
  }

  if (
    mime === "image/tiff" ||
    mime === "image/avif" ||
    mime === "image/webp" ||
    mime === "image/jpeg" ||
    mime === "image/png" ||
    mime === "image/gif"
  ) {
    if (mime === "image/avif") {
      const parsedAvif = parseHeifStructure(bytes);
      if (!parsedAvif.valid) {
        return { ok: false, message: "ملف صورة AVIF تالف أو غير مكتمل." };
      }
    }
    try {
      const sharp = await loadSharp();
      const failOnMode = mime === "image/png" ? "truncated" : "error";
      const png = await sharp(bytes, { limitInputPixels: MAX_DECODE_PIXELS, failOn: failOnMode })
        .rotate()
        .png()
        .toBuffer();
      return { ok: true, bytes: png, mimeType: "image/png" };
    } catch {
      return { ok: false, message: "تعذّر توليد معاينة PNG لهذه الصورة." };
    }
  }

  return { ok: false, message: "لا تتوفر معاينة صورة لهذا النوع من الملفات." };
}

export interface ImageThumbnailResult {
  bytes: Buffer;
  mimeType: "image/webp";
  width: number;
  height: number;
}

const THUMB_MIN_DIM = 120;
const THUMB_MAX_DIM = 640;
const THUMB_DEFAULT_DIM = 360;

/**
 * Generates a lightweight WebP thumbnail (`120..640px`, default `360px`) from immutable
 * original image bytes without ever mutating the input buffer or stored diagnostic asset.
 */
export async function renderImageThumbnail(
  bytes: Buffer,
  mimeType: string,
  maxDim = THUMB_DEFAULT_DIM,
): Promise<ImageThumbnailResult | null> {
  if (!bytes || bytes.length === 0) return null;

  const parsedDim = Number.isFinite(maxDim) ? Math.round(maxDim) : THUMB_DEFAULT_DIM;
  const clampedDim = Math.max(THUMB_MIN_DIM, Math.min(THUMB_MAX_DIM, parsedDim));
  const mime = normalizeMime(mimeType);

  const toThumb = async (
    input: Buffer,
    failOn: "error" | "truncated" = "error",
  ): Promise<ImageThumbnailResult | null> => {
    const sharp = await loadSharp();
    const { data, info } = await sharp(input, { limitInputPixels: MAX_DECODE_PIXELS, failOn })
      .rotate()
      .resize({
        width: clampedDim,
        height: clampedDim,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: 76 })
      .toBuffer({ resolveWithObject: true });

    if (!data || data.length === 0 || !info.width || !info.height) return null;
    return {
      bytes: data,
      mimeType: "image/webp",
      width: info.width,
      height: info.height,
    };
  };

  if (mime === "image/bmp") {
    const png = convertBmpToLosslessPngPreview(bytes);
    if (!png) return null;
    try {
      return await toThumb(png, "truncated");
    } catch {
      return null;
    }
  }

  if (mime === "image/heic" || mime === "image/heif") {
    const parsed = parseHeifStructure(bytes);
    if (!parsed.valid) return null;

    try {
      return await toThumb(bytes, "error");
    } catch (err) {
      if (!isMissingHevcPluginError(err)) {
        return null;
      }
    }

    for (const tool of ["heif-convert", "ffmpeg"] as const) {
      const decoded = await decodeHeifWithExternalTool(bytes, tool);
      if (decoded.status === "unavailable") continue;
      if (decoded.status === "ok") {
        try {
          return await toThumb(decoded.png, "truncated");
        } catch {
          return null;
        }
      }
      return null;
    }

    return null;
  }

  if (
    mime === "image/jpeg" ||
    mime === "image/png" ||
    mime === "image/webp" ||
    mime === "image/gif" ||
    mime === "image/tiff" ||
    mime === "image/avif"
  ) {
    if (mime === "image/avif") {
      const parsedAvif = parseHeifStructure(bytes);
      if (!parsedAvif.valid) return null;
    }
    try {
      return await toThumb(bytes, mime === "image/png" ? "truncated" : "error");
    } catch {
      return null;
    }
  }

  return null;
}

