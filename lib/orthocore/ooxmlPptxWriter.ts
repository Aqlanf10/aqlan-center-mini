/**
 * Zero-dependency, pure-TypeScript OOXML (.pptx) writer compatible with both
 * browsers (Next.js client bundles) and Node.js (Vitest / SSR).
 *
 * Implements the exact subset of the PptxGenJS API used by
 * `lib/orthocore/pptxExport.ts` without introducing external npm dependencies
 * or modifying `package.json` `overrides`.
 */

const EMU_PER_INCH = 914400;
const SLIDE_W_EMU = 12192000; // 13.333 in (16:9 widescreen)
const SLIDE_H_EMU = 6858000;  // 7.5 in

const inEmu = (inches: number): number => Math.round((Number.isFinite(inches) ? inches : 0) * EMU_PER_INCH);

const ARABIC_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/;

function stripInvalidXmlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    const valid =
      code === 0x09 ||
      code === 0x0a ||
      code === 0x0d ||
      (code >= 0x20 && code <= 0xfffd);
    if (valid) out += raw[i];
  }
  return out;
}

function xmlEscape(raw: string): string {
  return stripInvalidXmlChars(String(raw ?? ""))
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function normHex(color?: string, fallback = "000000"): string {
  const cleaned = String(color ?? "").trim().replace(/^#/, "").toUpperCase();
  if (/^[0-9A-F]{6}$/.test(cleaned)) return cleaned;
  if (/^[0-9A-F]{3}$/.test(cleaned)) {
    return `${cleaned[0]}${cleaned[0]}${cleaned[1]}${cleaned[1]}${cleaned[2]}${cleaned[2]}`;
  }
  return fallback;
}

function alignToXml(align?: string, defaultRtl = false): "l" | "ctr" | "r" | "just" {
  switch (align) {
    case "center": return "ctr";
    case "right": return "r";
    case "left": return "l";
    case "justify": return "just";
    default: return defaultRtl ? "r" : "l";
  }
}

function valignToXml(valign?: string): "t" | "ctr" | "b" {
  switch (valign) {
    case "middle": return "ctr";
    case "bottom": return "b";
    default: return "t";
  }
}

function fontSzHundredths(pt?: number): number {
  const val = typeof pt === "number" && Number.isFinite(pt) && pt > 0 ? pt : 11;
  return Math.max(600, Math.round(val * 100));
}

function lineWidthEmu(pt?: number): number {
  const val = typeof pt === "number" && Number.isFinite(pt) && pt > 0 ? pt : 0.75;
  return Math.max(6350, Math.round(val * 12700));
}

function resolveFillColor(fill?: { color?: string } | string): string | null {
  if (!fill) return null;
  const raw = typeof fill === "string" ? fill : fill.color;
  if (!raw || raw.trim().toLowerCase() === "none") return null;
  return normHex(raw, "FFFFFF");
}

function buildFillXml(fill?: { color?: string } | string): string {
  const hex = resolveFillColor(fill);
  return hex ? `<a:solidFill><a:srgbClr val="${hex}"/></a:solidFill>` : "<a:noFill/>";
}

function buildLineXml(line?: { color?: string; width?: number }): string {
  if (!line || !line.color) return "<a:ln><a:noFill/></a:ln>";
  return `<a:ln w="${lineWidthEmu(line.width)}" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:srgbClr val="${normHex(line.color, "CBD5E1")}"/></a:solidFill></a:ln>`;
}

// ---------- Pure-JS CRC32 + PKZIP (STORE method 0) ----------

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

interface ZipEntry {
  name: string;
  content: string | Uint8Array;
}

function buildZip(files: ZipEntry[]): Uint8Array {
  const encoder = new TextEncoder();
  const entries = files.map((f) => {
    const nameBytes = encoder.encode(f.name);
    const rawBytes = typeof f.content === "string" ? encoder.encode(f.content) : f.content;
    return {
      nameBytes,
      rawBytes,
      crc: crc32(rawBytes),
    };
  });

  let offset = 0;
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];

  for (const e of entries) {
    const isAsciiName = e.nameBytes.every((b) => b < 0x80);
    const zipFlags = isAsciiName ? 0x0000 : 0x0800;

    const localHeader = new Uint8Array(30 + e.nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, zipFlags, true);
    lv.setUint16(8, 0, true); // STORE
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0x5941, true);
    lv.setUint32(14, e.crc, true);
    lv.setUint32(18, e.rawBytes.length, true);
    lv.setUint32(22, e.rawBytes.length, true);
    lv.setUint16(26, e.nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(e.nameBytes, 30);
    localParts.push(localHeader, e.rawBytes);

    const centralHeader = new Uint8Array(46 + e.nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, zipFlags, true);
    cv.setUint16(10, 0, true); // STORE
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x5941, true);
    cv.setUint32(16, e.crc, true);
    cv.setUint32(20, e.rawBytes.length, true);
    cv.setUint32(24, e.rawBytes.length, true);
    cv.setUint16(28, e.nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(e.nameBytes, 46);
    centralParts.push(centralHeader);

    offset += localHeader.length + e.rawBytes.length;
  }

  const centralSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const out = new Uint8Array(offset + centralSize + eocd.length);
  let pos = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

// ---------- Pure-JS base64 + PNG/JPEG dimension reader ----------

function decodeBase64(b64: string): Uint8Array {
  if (typeof globalThis.atob === "function") {
    const bin = globalThis.atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  if (typeof Buffer !== "undefined") {
    const buf = Buffer.from(b64, "base64");
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  throw new Error("Base64 decoding is unavailable in this environment.");
}

function encodeBase64(bytes: Uint8Array): string {
  if (typeof globalThis.btoa === "function") {
    let bin = "";
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      bin += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return globalThis.btoa(bin);
  }
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
  }
  throw new Error("Base64 encoding is unavailable in this environment.");
}

function readImageDimensions(bytes: Uint8Array, ext: "png" | "jpg"): { width: number; height: number } | null {
  if (ext === "png") {
    if (bytes.length < 24) return null;
    // PNG signature check
    if (bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const width = view.getUint32(16, false);
    const height = view.getUint32(20, false);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  // JPEG SOF marker scan
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < bytes.length) {
    if (bytes[i] !== 0xff) {
      i++;
      continue;
    }
    let marker = bytes[i + 1];
    while (marker === 0xff && i + 2 < bytes.length) {
      i++;
      marker = bytes[i + 1];
    }
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      i += 2;
      continue;
    }
    if (i + 3 >= bytes.length) break;
    const segLen = (bytes[i + 2] << 8) | bytes[i + 3];
    if (segLen < 2) break;
    const isSof =
      marker === 0xc0 || marker === 0xc1 || marker === 0xc2 || marker === 0xc3 ||
      marker === 0xc5 || marker === 0xc6 || marker === 0xc7 ||
      marker === 0xc9 || marker === 0xca || marker === 0xcb ||
      marker === 0xcd || marker === 0xce || marker === 0xcf;
    if (isSof && i + 8 < bytes.length) {
      const height = (bytes[i + 5] << 8) | bytes[i + 6];
      const width = (bytes[i + 7] << 8) | bytes[i + 8];
      return width > 0 && height > 0 ? { width, height } : null;
    }
    i += 2 + segLen;
  }
  return null;
}

function fitRect(
  x: number,
  y: number,
  w: number,
  h: number,
  imgSize: { width: number; height: number } | null,
  sizingType?: "contain" | "cover" | "crop",
): { x: number; y: number; w: number; h: number } {
  if (!imgSize || w <= 0 || h <= 0 || !sizingType || sizingType === "cover" || sizingType === "crop") {
    return { x, y, w, h };
  }
  const boxRatio = w / h;
  const imgRatio = imgSize.width / imgSize.height;
  if (imgRatio > boxRatio) {
    const drawW = w;
    const drawH = w / imgRatio;
    return { x, y: y + (h - drawH) / 2, w: drawW, h: drawH };
  }
  const drawH = h;
  const drawW = h * imgRatio;
  return { x: x + (w - drawW) / 2, y, w: drawW, h: drawH };
}

function parseDataUrl(dataUrl?: string): { ext: "png" | "jpg"; bytes: Uint8Array } | null {
  if (!dataUrl || typeof dataUrl !== "string") return null;
  const match = /^data:image\/(png|jpeg|jpg);base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl.trim());
  if (!match) return null;
  const ext: "png" | "jpg" = match[1].toLowerCase() === "png" ? "png" : "jpg";
  try {
    const bytes = decodeBase64(match[2].replace(/\s+/g, ""));
    if (bytes.byteLength === 0) return null;
    return { ext, bytes };
  } catch {
    return null;
  }
}

// ---------- Public Types (compatible with PptxGenJS namespace) ----------

export type ShapeTypeName = "rect" | "roundRect" | "line" | "ellipse";

export interface ShapeProps {
  x: number;
  y: number;
  w: number;
  h: number;
  fill?: { color?: string } | string;
  line?: { color?: string; width?: number };
}

export interface TextRunOptions {
  fontFace?: string;
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  color?: string;
}

export interface TextRun {
  text: string;
  options?: TextRunOptions;
}

export interface TextProps extends TextRunOptions {
  x: number;
  y: number;
  w: number;
  h: number;
  align?: "left" | "center" | "right" | "justify";
  valign?: "top" | "middle" | "bottom";
  fill?: { color?: string } | string;
  line?: { color?: string; width?: number };
}

export interface BorderSpec {
  pt?: number;
  color?: string;
  type?: string;
}

export interface TableOptions {
  x: number;
  y: number;
  w?: number;
  h?: number;
  colW?: number | number[];
  rowH?: number | number[];
  border?: BorderSpec | BorderSpec[];
  fill?: { color?: string } | string;
  color?: string;
  fontFace?: string;
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  align?: "left" | "center" | "right" | "justify";
  valign?: "top" | "middle" | "bottom";
}

export interface ImageProps {
  data?: string;
  path?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  sizing?: {
    type: "contain" | "cover" | "crop";
    w: number;
    h: number;
  };
}

export interface WriteOptions {
  outputType?: "uint8array" | "nodebuffer" | "blob" | "arraybuffer" | "base64";
}

interface InternalMedia {
  fileName: string;
  ext: "png" | "jpg";
  bytes: Uint8Array;
}

interface InternalSlide {
  background?: { color?: string };
  elements: string[];
  mediaRels: Array<{ rId: string; fileName: string }>;
  relByFile: Map<string, string>;
  nextRelIdx: number;
  nextShapeId: number;
}

const THEME1_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="AQLAN Ortho Theme">
  <a:themeElements>
    <a:clrScheme name="AQLAN">
      <a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>
      <a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="0B1F3A"/></a:dk2>
      <a:lt2><a:srgbClr val="F8FAFC"/></a:lt2>
      <a:accent1><a:srgbClr val="0E7490"/></a:accent1>
      <a:accent2><a:srgbClr val="F5922E"/></a:accent2>
      <a:accent3><a:srgbClr val="3D7AB5"/></a:accent3>
      <a:accent4><a:srgbClr val="059669"/></a:accent4>
      <a:accent5><a:srgbClr val="64748B"/></a:accent5>
      <a:accent6><a:srgbClr val="0F294A"/></a:accent6>
      <a:hlink><a:srgbClr val="0563C1"/></a:hlink>
      <a:folHlink><a:srgbClr val="954F72"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="Office">
      <a:majorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface="Arial"/></a:majorFont>
      <a:minorFont><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface="Arial"/></a:minorFont>
    </a:fontScheme>
    <a:fmtScheme name="Office">
      <a:fillStyleLst>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
      </a:fillStyleLst>
      <a:lnStyleLst>
        <a:ln w="6350" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>
        <a:ln w="12700" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>
        <a:ln w="19050" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/></a:ln>
      </a:lnStyleLst>
      <a:effectStyleLst>
        <a:effectStyle><a:effectLst/></a:effectStyle>
        <a:effectStyle><a:effectLst/></a:effectStyle>
        <a:effectStyle><a:effectLst/></a:effectStyle>
      </a:effectStyleLst>
      <a:bgFillStyleLst>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
        <a:solidFill><a:schemeClr val="phClr"/></a:solidFill>
      </a:bgFillStyleLst>
    </a:fmtScheme>
  </a:themeElements>
  <a:objectDefaults/>
  <a:extraClrSchemeLst/>
</a:theme>`;

function buildNineLevelsXml(sz: number, rtl: boolean): string {
  const algn = rtl ? "r" : "l";
  const rtlBit = rtl ? "1" : "0";
  const parts: string[] = [`<a:defPPr><a:defRPr lang="ar-SA"/></a:defPPr>`];
  for (let lvl = 1; lvl <= 9; lvl++) {
    const marL = (lvl - 1) * 457200;
    parts.push(
      `<a:lvl${lvl}pPr marL="${marL}" algn="${algn}" defTabSz="914400" rtl="${rtlBit}" eaLnBrk="1" latinLnBrk="0" hangingPunct="1"><a:defRPr sz="${sz}" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr></a:lvl${lvl}pPr>`,
    );
  }
  return parts.join("");
}

function buildBorderSideXml(tag: "lnL" | "lnR" | "lnT" | "lnB", spec?: BorderSpec): string {
  if (!spec || spec.type === "none") {
    return `<a:${tag} w="0"><a:noFill/></a:${tag}>`;
  }
  const w = lineWidthEmu(spec.pt ?? 0.5);
  const color = normHex(spec.color, "CBD5E1");
  return `<a:${tag} w="${w}" cap="flat" cmpd="sng" algn="ctr"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></a:${tag}>`;
}

function buildParagraphXml(
  runs: Array<{ text: string; fontFace: string; fontSize: number; bold: boolean; italic: boolean; color: string }>,
  align: "l" | "ctr" | "r" | "just",
  defaultRtl: boolean,
): string {
  const combinedText = runs.map((r) => r.text).join("");
  const isRtl = ARABIC_RE.test(combinedText) || (defaultRtl && !/[A-Za-z]/.test(combinedText));
  const rtlBit = isRtl ? "1" : "0";
  const rXml = runs
    .map((r) => {
      const lang = ARABIC_RE.test(r.text) ? "ar-SA" : "en-US";
      const safeFace = xmlEscape(r.fontFace || "Arial");
      return `<a:r><a:rPr lang="${lang}" sz="${fontSzHundredths(r.fontSize)}" b="${r.bold ? 1 : 0}" i="${r.italic ? 1 : 0}" dirty="0"><a:solidFill><a:srgbClr val="${normHex(r.color, "0F172A")}"/></a:solidFill><a:latin typeface="${safeFace}"/><a:ea typeface="${safeFace}"/><a:cs typeface="${safeFace}"/></a:rPr><a:t>${xmlEscape(r.text)}</a:t></a:r>`;
    })
    .join("");
  const endRPr = `<a:endParaRPr lang="${isRtl ? "ar-SA" : "en-US"}" sz="${fontSzHundredths(runs[0]?.fontSize ?? 11)}" dirty="0"/>`;
  return `<a:p><a:pPr algn="${align}" rtl="${rtlBit}"><a:buNone/></a:pPr>${rXml}${endRPr}</a:p>`;
}

class OoxmlPptxWriter {
  layout = "LAYOUT_WIDE";
  rtlMode = false;
  author = "";
  title = "";
  readonly ShapeType = {
    rect: "rect",
    roundRect: "roundRect",
    line: "line",
    ellipse: "ellipse",
  } as const;

  private readonly slides: InternalSlide[] = [];
  private readonly mediaCollector: InternalMedia[] = [];
  private readonly mediaByDataUrl = new Map<string, InternalMedia>();

  addSlide(): OoxmlPptxWriter.Slide {
    const internal: InternalSlide = {
      elements: [],
      mediaRels: [],
      relByFile: new Map<string, string>(),
      nextRelIdx: 2, // rId1 is slideLayout1.xml
      nextShapeId: 10,
    };
    this.slides.push(internal);

    const registerMedia = (dataUrl: string): { rId: string; media: InternalMedia } | null => {
      let media = this.mediaByDataUrl.get(dataUrl);
      if (!media) {
        const parsed = parseDataUrl(dataUrl);
        if (!parsed) return null;
        const idx = this.mediaCollector.length + 1;
        media = {
          fileName: `image${idx}.${parsed.ext}`,
          ext: parsed.ext,
          bytes: parsed.bytes,
        };
        this.mediaCollector.push(media);
        this.mediaByDataUrl.set(dataUrl, media);
      }
      let rId = internal.relByFile.get(media.fileName);
      if (!rId) {
        rId = `rId${internal.nextRelIdx++}`;
        internal.relByFile.set(media.fileName, rId);
        internal.mediaRels.push({ rId, fileName: media.fileName });
      }
      return { rId, media };
    };

    const getDefaultRtl = () => this.rtlMode;

    const api: OoxmlPptxWriter.Slide = {
      get background() {
        return internal.background;
      },
      set background(val: { color?: string } | undefined) {
        internal.background = val;
      },
      addShape(shapeType: ShapeTypeName, opts: ShapeProps) {
        const id = internal.nextShapeId++;
        const x = inEmu(opts.x);
        const y = inEmu(opts.y);
        const w = Math.max(0, inEmu(opts.w));
        const h = Math.max(0, inEmu(opts.h));

        if (shapeType === "line") {
          const lineXml = opts.line
            ? buildLineXml(opts.line)
            : `<a:ln w="9525"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:ln>`;
          internal.elements.push(
            `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="${id}" name="Line ${id}"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="line"><a:avLst/></a:prstGeom>${lineXml}</p:spPr></p:cxnSp>`,
          );
          return api;
        }

        const prst = shapeType === "roundRect" ? "roundRect" : shapeType === "ellipse" ? "ellipse" : "rect";
        internal.elements.push(
          `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Shape ${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="${prst}"><a:avLst/></a:prstGeom>${buildFillXml(opts.fill)}${buildLineXml(opts.line)}</p:spPr></p:sp>`,
        );
        return api;
      },
      addText(text: string | TextRun[], opts: TextProps) {
        const id = internal.nextShapeId++;
        const x = inEmu(opts.x);
        const y = inEmu(opts.y);
        const w = Math.max(0, inEmu(opts.w));
        const h = Math.max(0, inEmu(opts.h));
        const defaultRtl = getDefaultRtl();
        const align = alignToXml(opts.align, defaultRtl);
        const anchor = valignToXml(opts.valign);
        const fontFace = opts.fontFace || "Arial";
        const fontSize = opts.fontSize ?? 11;
        const bold = Boolean(opts.bold);
        const italic = Boolean(opts.italic);
        const color = opts.color || "0F172A";

        let paragraphs: string[];
        if (Array.isArray(text)) {
          const runs = text.map((r) => ({
            text: String(r.text ?? ""),
            fontFace: r.options?.fontFace || fontFace,
            fontSize: r.options?.fontSize ?? fontSize,
            bold: r.options?.bold ?? bold,
            italic: r.options?.italic ?? italic,
            color: r.options?.color || color,
          }));
          paragraphs = [buildParagraphXml(runs, align, defaultRtl)];
        } else {
          const lines = String(text ?? "").split(/\r?\n/);
          paragraphs = (lines.length > 0 ? lines : [""]).map((line) =>
            buildParagraphXml([{ text: line, fontFace, fontSize, bold, italic, color }], align, defaultRtl),
          );
        }

        internal.elements.push(
          `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="TextBox ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${buildFillXml(opts.fill)}${buildLineXml(opts.line)}</p:spPr><p:txBody><a:bodyPr wrap="square" anchor="${anchor}" lIns="45720" rIns="45720" tIns="22860" bIns="22860"><a:normAutofit/></a:bodyPr><a:lstStyle/>${paragraphs.join("")}</p:txBody></p:sp>`,
        );
        return api;
      },
      addTable(rows: OoxmlPptxWriter.TableRow[], opts: TableOptions) {
        if (!Array.isArray(rows) || rows.length === 0) return api;
        const id = internal.nextShapeId++;
        const x = inEmu(opts.x);
        const y = inEmu(opts.y);
        const defaultRtl = getDefaultRtl();
        const colCount = Math.max(1, ...rows.map((r) => (Array.isArray(r) ? r.length : 0)));

        const colWidthsIn: number[] = Array.isArray(opts.colW)
          ? Array.from({ length: colCount }, (_, i) => opts.colW instanceof Array ? (opts.colW[i] ?? 1.5) : 1.5)
          : typeof opts.colW === "number" && opts.colW > 0
          ? Array.from({ length: colCount }, () => opts.colW as number)
          : Array.from({ length: colCount }, () => (opts.w ?? 12.4) / colCount);

        const colWidthsEmu = colWidthsIn.map((cw) => Math.max(1, inEmu(cw)));
        const totalW = colWidthsEmu.reduce((s, cw) => s + cw, 0);

        const rowHeightsIn: number[] = Array.from({ length: rows.length }, (_, rIdx) => {
          if (Array.isArray(opts.rowH)) return opts.rowH[rIdx] ?? 0.28;
          if (typeof opts.rowH === "number" && opts.rowH > 0) return opts.rowH;
          return 0.28;
        });
        const rowHeightsEmu = rowHeightsIn.map((rh) => Math.max(180000, inEmu(rh)));
        const totalH = opts.h ? Math.max(inEmu(opts.h), rowHeightsEmu.reduce((s, rh) => s + rh, 0)) : rowHeightsEmu.reduce((s, rh) => s + rh, 0);

        const gridCols = colWidthsEmu.map((cw) => `<a:gridCol w="${cw}"/>`).join("");
        const tblBorderFallback = Array.isArray(opts.border) ? opts.border[0] : opts.border;

        const trXml = rows
          .map((row, rIdx) => {
            const cells = Array.from({ length: colCount }, (_, cIdx) => {
              const rawCell = Array.isArray(row) ? row[cIdx] : undefined;
              const cellText = typeof rawCell === "string" ? rawCell : String(rawCell?.text ?? "");
              const cellOpts = typeof rawCell === "string" || !rawCell ? {} : (rawCell.options ?? {});

              const fill = cellOpts.fill ?? opts.fill;
              const color = cellOpts.color ?? opts.color ?? "0F172A";
              const fontFace = cellOpts.fontFace ?? opts.fontFace ?? "Arial";
              const fontSize = cellOpts.fontSize ?? opts.fontSize ?? 9.5;
              const bold = cellOpts.bold ?? opts.bold ?? false;
              const italic = cellOpts.italic ?? opts.italic ?? false;
              const align = alignToXml(cellOpts.align ?? opts.align, defaultRtl);
              const anchor = valignToXml(cellOpts.valign ?? opts.valign ?? "middle");

              const bRaw = cellOpts.border ?? tblBorderFallback;
              const borders = Array.isArray(bRaw)
                ? { t: bRaw[0], r: bRaw[1], b: bRaw[2], l: bRaw[3] }
                : { t: bRaw, r: bRaw, b: bRaw, l: bRaw };

              const borderXml =
                buildBorderSideXml("lnL", borders.l) +
                buildBorderSideXml("lnR", borders.r) +
                buildBorderSideXml("lnT", borders.t) +
                buildBorderSideXml("lnB", borders.b);

              const paragraphs = cellText.split(/\r?\n/).map((line) =>
                buildParagraphXml([{ text: line, fontFace, fontSize, bold, italic, color }], align, defaultRtl),
              );

              return `<a:tc><a:txBody><a:bodyPr wrap="square"/><a:lstStyle/>${paragraphs.join("")}</a:txBody><a:tcPr marL="54000" marR="54000" marT="28000" marB="28000" anchor="${anchor}">${borderXml}${buildFillXml(fill)}</a:tcPr></a:tc>`;
            }).join("");
            return `<a:tr h="${rowHeightsEmu[rIdx]}">${cells}</a:tr>`;
          })
          .join("");

        internal.elements.push(
          `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Table ${id}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${totalW}" cy="${totalH}"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1" bandRow="0" rtl="${defaultRtl ? 1 : 0}"><a:tableStyleId>{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}</a:tableStyleId></a:tblPr><a:tblGrid>${gridCols}</a:tblGrid>${trXml}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`,
        );
        return api;
      },
      addImage(opts: ImageProps) {
        if (!opts.data) return api;
        const reg = registerMedia(opts.data);
        if (!reg) return api;
        const id = internal.nextShapeId++;
        const dims = readImageDimensions(reg.media.bytes, reg.media.ext);
        const boxW = opts.sizing?.w ?? opts.w;
        const boxH = opts.sizing?.h ?? opts.h;
        const fitted = fitRect(opts.x, opts.y, boxW, boxH, dims, opts.sizing?.type);
        internal.elements.push(
          `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Image ${id}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${reg.rId}"/><a:srcRect/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${inEmu(fitted.x)}" y="${inEmu(fitted.y)}"/><a:ext cx="${Math.max(1, inEmu(fitted.w))}" cy="${Math.max(1, inEmu(fitted.h))}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:ln><a:noFill/></a:ln></p:spPr></p:pic>`,
        );
        return api;
      },
    };
    return api;
  }

  async write(opts?: WriteOptions): Promise<Uint8Array | ArrayBuffer | Blob | string> {
    const slides = this.slides.length > 0 ? this.slides : [{
      background: { color: "FFFFFF" },
      elements: [],
      mediaRels: [],
      relByFile: new Map<string, string>(),
      nextRelIdx: 2,
      nextShapeId: 10,
    }];

    const slideOverrides = slides
      .map(
        (_, i) =>
          `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
      )
      .join("");

    const slideRels = slides
      .map(
        (_, i) =>
          `<Relationship Id="rId${i + 6}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`,
      )
      .join("");

    const slideIdLst = slides
      .map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 6}"/>`)
      .join("");

    const slideTitlesVector = slides
      .map((_, i) => `<vt:lpstr>Slide ${i + 1}</vt:lpstr>`)
      .join("");

    const isoNow = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
    const safeTitle = xmlEscape(this.title || "Orthodontic Case Presentation");
    const safeAuthor = xmlEscape(this.author || "Aqlan Center");

    const files: ZipEntry[] = [
      {
        name: "[Content_Types].xml",
        content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Default Extension="jpg" ContentType="image/jpeg"/>
  <Default Extension="jpeg" ContentType="image/jpeg"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/presProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presProps+xml"/>
  <Override PartName="/ppt/viewProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.viewProps+xml"/>
  <Override PartName="/ppt/tableStyles.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml"/>
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
  ${slideOverrides}
</Types>`,
      },
      {
        name: "_rels/.rels",
        content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`,
      },
      {
        name: "docProps/core.xml",
        content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title>${safeTitle}</dc:title>
  <dc:creator>${safeAuthor}</dc:creator>
  <cp:lastModifiedBy>${safeAuthor}</cp:lastModifiedBy>
  <cp:revision>1</cp:revision>
  <dcterms:created xsi:type="dcterms:W3CDTF">${isoNow}</dcterms:created>
  <dcterms:modified xsi:type="dcterms:W3CDTF">${isoNow}</dcterms:modified>
</cp:coreProperties>`,
      },
      {
        name: "docProps/app.xml",
        content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">
  <TotalTime>0</TotalTime>
  <Words>0</Words>
  <Application>Microsoft Office PowerPoint</Application>
  <PresentationFormat>Widescreen</PresentationFormat>
  <Paragraphs>0</Paragraphs>
  <Slides>${slides.length}</Slides>
  <Notes>0</Notes>
  <HiddenSlides>0</HiddenSlides>
  <MMClips>0</MMClips>
  <ScaleCrop>false</ScaleCrop>
  <HeadingPairs>
    <vt:vector size="6" baseType="variant">
      <vt:variant><vt:lpstr>Fonts Used</vt:lpstr></vt:variant>
      <vt:variant><vt:i4>1</vt:i4></vt:variant>
      <vt:variant><vt:lpstr>Theme</vt:lpstr></vt:variant>
      <vt:variant><vt:i4>1</vt:i4></vt:variant>
      <vt:variant><vt:lpstr>Slide Titles</vt:lpstr></vt:variant>
      <vt:variant><vt:i4>${slides.length}</vt:i4></vt:variant>
    </vt:vector>
  </HeadingPairs>
  <TitlesOfParts>
    <vt:vector size="${slides.length + 2}" baseType="lpstr">
      <vt:lpstr>Arial</vt:lpstr>
      <vt:lpstr>AQLAN Ortho Theme</vt:lpstr>
      ${slideTitlesVector}
    </vt:vector>
  </TitlesOfParts>
  <LinksUpToDate>false</LinksUpToDate>
  <SharedDoc>false</SharedDoc>
  <HyperlinksChanged>false</HyperlinksChanged>
  <AppVersion>16.0000</AppVersion>
</Properties>`,
      },
      {
        name: "ppt/presentation.xml",
        content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" saveSubsetFonts="1" autoCompressPictures="0">
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
  <p:sldIdLst>${slideIdLst}</p:sldIdLst>
  <p:sldSz cx="${SLIDE_W_EMU}" cy="${SLIDE_H_EMU}"/>
  <p:notesSz cx="6858000" cy="9144000"/>
  <p:defaultTextStyle>${buildNineLevelsXml(1800, this.rtlMode)}</p:defaultTextStyle>
</p:presentation>`,
      },
      {
        name: "ppt/_rels/presentation.xml.rels",
        content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/presProps" Target="presProps.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/viewProps" Target="viewProps.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/tableStyles" Target="tableStyles.xml"/>
  <Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>
  ${slideRels}
</Relationships>`,
      },
      {
        name: "ppt/presProps.xml",
        content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentationPr xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>`,
      },
      {
        name: "ppt/viewProps.xml",
        content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:viewPr xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:normalViewPr horzBarState="maximized"><p:restoredLeft sz="15611" autoAdjust="0"/><p:restoredTop sz="94610" autoAdjust="0"/></p:normalViewPr><p:slideViewPr><p:cSldViewPr snapToGrid="0" snapToObjects="1"><p:cViewPr varScale="1"><p:scale><a:sx n="100" d="100"/><a:sy n="100" d="100"/></p:scale><p:origin x="0" y="0"/></p:cViewPr><p:guideLst/></p:cSldViewPr></p:slideViewPr><p:notesTextViewPr><p:cViewPr><p:scale><a:sx n="1" d="1"/><a:sy n="1" d="1"/></p:scale><p:origin x="0" y="0"/></p:cViewPr></p:notesTextViewPr><p:sorterViewPr><p:cViewPr><p:scale><a:sx n="100" d="100"/><a:sy n="100" d="100"/></p:scale><p:origin x="0" y="0"/></p:cViewPr></p:sorterViewPr><p:gridSpacing cx="76200" cy="76200"/></p:viewPr>`,
      },
      {
        name: "ppt/tableStyles.xml",
        content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:tblStyleLst xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`,
      },
      {
        name: "ppt/theme/theme1.xml",
        content: THEME1_XML,
      },
      {
        name: "ppt/slideMasters/slideMaster1.xml",
        content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
    </p:spTree>
  </p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
  <p:txStyles>
    <p:titleStyle>${buildNineLevelsXml(3200, this.rtlMode)}</p:titleStyle>
    <p:bodyStyle>${buildNineLevelsXml(1800, this.rtlMode)}</p:bodyStyle>
    <p:otherStyle>${buildNineLevelsXml(1800, this.rtlMode)}</p:otherStyle>
  </p:txStyles>
</p:sldMaster>`,
      },
      {
        name: "ppt/slideMasters/_rels/slideMaster1.xml.rels",
        content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>`,
      },
      {
        name: "ppt/slideLayouts/slideLayout1.xml",
        content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank" preserve="1">
  <p:cSld name="Blank">
    <p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sldLayout>`,
      },
      {
        name: "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
        content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`,
      },
    ];

    for (const m of this.mediaCollector) {
      files.push({
        name: `ppt/media/${m.fileName}`,
        content: m.bytes,
      });
    }

    slides.forEach((s, idx) => {
      const slideNum = idx + 1;
      const bgColor = normHex(s.background?.color, "FFFFFF");
      const slideXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld name="Slide ${slideNum}">
    <p:bg><p:bgPr><a:solidFill><a:srgbClr val="${bgColor}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      ${s.elements.join("\n      ")}
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;

      const relEntries = [
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>`,
        ...s.mediaRels.map(
          (mr) =>
            `<Relationship Id="${mr.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${mr.fileName}"/>`,
        ),
      ];
      const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${relEntries.join("\n  ")}
</Relationships>`;

      files.push({ name: `ppt/slides/slide${slideNum}.xml`, content: slideXml });
      files.push({ name: `ppt/slides/_rels/slide${slideNum}.xml.rels`, content: relsXml });
    });

    const bytes = buildZip(files);
    const outputType = opts?.outputType ?? "uint8array";
    switch (outputType) {
      case "nodebuffer":
        return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      case "arraybuffer":
        return bytes.slice().buffer;
      case "blob":
        return new Blob([bytes.slice().buffer], {
          type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        });
      case "base64":
        return encodeBase64(bytes);
      default:
        return bytes;
    }
  }

  async writeFile(opts: { fileName: string }): Promise<string> {
    const bytes = (await this.write({ outputType: "uint8array" })) as Uint8Array;
    if (typeof document !== "undefined" && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
      const blob = new Blob([bytes.slice().buffer], {
        type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = opts.fileName;
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    return opts.fileName;
  }
}

// eslint-disable-next-line @typescript-eslint/no-namespace
namespace OoxmlPptxWriter {
  export interface TableCellProps extends TextRunOptions {
    fill?: { color?: string } | string;
    align?: "left" | "center" | "right" | "justify";
    valign?: "top" | "middle" | "bottom";
    border?: BorderSpec | BorderSpec[];
  }

  export interface TableCell {
    text: string;
    options?: TableCellProps;
  }

  export type TableRow = Array<string | TableCell>;

  export interface Slide {
    background?: { color?: string };
    addShape(shapeType: ShapeTypeName, opts: ShapeProps): Slide;
    addText(text: string | TextRun[], opts: TextProps): Slide;
    addTable(rows: TableRow[], opts: TableOptions): Slide;
    addImage(opts: ImageProps): Slide;
  }
}

export default OoxmlPptxWriter;
