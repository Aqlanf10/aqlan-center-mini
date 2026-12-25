/**
 * التحقق من بصمة المحتوى (magic bytes) — P2/S9.
 *
 * المشكلة: التحقق الحالي يعتمد على MIME Type الذي **يكتبه العميل** في
 * ترويسة multipart. ملف تنفيذي باسم image/png ومحتوى خبيث يمرّ إلى
 * التخزين، ثم يُقدَّم للطبيب بالمُمَوّه نفسه — والمتصفح بلا nosniff يعيده
 * وفق المُمَوّه. الحل: فحص بايتات الملف الفعلية قبل الحفظ.
 *
 * الفحص هنا خفيف عمدًا: بصمة الرأس المنطقية لكل نوع مسموح، بلا parser
 * ثقيل — الهدف تمييز «هذا فعلًا JPEG/PNG/WebP/PDF» لا التحقق الكامل من
 * سلامة الملف (ذلك عمل عارض الملفات، ومسؤولية مضاعفة لا تشتري أمنًا هنا).
 *
 * الاسم الأصلي من العميل لا يُخزَّن أصلًا — التخزين content-addressed
 * بمفتاح sha256 (lib/storage.ts) — وهذا باقٍ كما هو.
 */

const GENERIC_DECLARED_MIMES = new Set([
  "",
  "application/octet-stream",
  "binary/octet-stream",
  "application/unknown",
  "unknown/unknown",
]);

const MIME_ALIASES: Record<string, string> = {
  "image/jpg": "image/jpeg",
  "image/pjpeg": "image/jpeg",
  "image/x-png": "image/png",
  "image/x-webp": "image/webp",
  "image/x-ms-bmp": "image/bmp",
  "image/x-bmp": "image/bmp",
  "image/heif": "image/heic",
  "image/heic-sequence": "image/heic",
  "image/heif-sequence": "image/heic",
  "application/x-pdf": "application/pdf",
};

const DANGEROUS_DECLARED_MIMES = new Set([
  "text/html",
  "application/xhtml+xml",
  "image/svg+xml",
  "text/javascript",
  "application/javascript",
  "application/x-javascript",
  "application/x-sh",
  "application/x-executable",
  "application/x-msdownload",
  "application/x-dosexec",
  "application/x-httpd-php",
]);

export type VerifiedUploadMime =
  | "image/jpeg"
  | "image/png"
  | "image/webp"
  | "image/gif"
  | "image/bmp"
  | "image/tiff"
  | "image/avif"
  | "image/heic"
  | "application/pdf";

export interface DetectedUploadType {
  mimeType: VerifiedUploadMime;
  extension: string;
  isImage: boolean;
  category: "image" | "pdf";
}

export function normalizeDeclaredMime(raw: string | null | undefined): string {
  const base = String(raw ?? "").split(";")[0].trim().toLowerCase();
  return MIME_ALIASES[base] ?? base;
}

function isValidJpegBytes(bytes: Buffer): boolean {
  if (bytes.length < 12) return false;
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return false;
  const marker = bytes[3];
  return marker !== 0x00 && marker !== 0xff;
}

function isValidPngBytes(bytes: Buffer): boolean {
  if (bytes.length < 16) return false;
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!bytes.subarray(0, 8).equals(signature)) return false;
  return bytes.subarray(12, 16).toString("latin1") === "IHDR";
}

function isValidWebpBytes(bytes: Buffer): boolean {
  if (bytes.length < 16) return false;
  if (bytes.toString("latin1", 0, 4) !== "RIFF") return false;
  if (bytes.toString("latin1", 8, 12) !== "WEBP") return false;
  const chunk = bytes.toString("latin1", 12, 16);
  if (chunk !== "VP8 " && chunk !== "VP8L" && chunk !== "VP8X") return false;
  const declaredSize = bytes.readUInt32LE(4);
  // Allow odd-length encoders that omit the trailing RIFF pad byte (declaredSize === bytes.length - 7).
  return declaredSize >= 8 && declaredSize <= bytes.length - 7;
}

function isValidGifBytes(bytes: Buffer): boolean {
  if (bytes.length < 14) return false;
  const sig = bytes.toString("ascii", 0, 6);
  if (sig !== "GIF87a" && sig !== "GIF89a") return false;
  const w = bytes.readUInt16LE(6);
  const h = bytes.readUInt16LE(8);
  return w > 0 && h > 0 && w <= 32768 && h <= 32768;
}

function isValidBmpBytes(bytes: Buffer): boolean {
  if (bytes.length < 26) return false;
  if (bytes[0] !== 0x42 || bytes[1] !== 0x4d) return false; // "BM"
  const dibSize = bytes.readUInt32LE(14);
  if (![12, 40, 52, 56, 108, 124].includes(dibSize)) return false;
  if (dibSize === 12) {
    const w = bytes.readUInt16LE(18);
    const h = bytes.readUInt16LE(20);
    return w > 0 && h > 0 && w <= 32768 && h <= 32768;
  }
  const w = bytes.readInt32LE(18);
  const h = Math.abs(bytes.readInt32LE(22));
  return w > 0 && h > 0 && w <= 32768 && h <= 32768;
}

function isValidTiffBytes(bytes: Buffer): boolean {
  if (bytes.length < 12) return false;
  const le = bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00;
  const be = bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a;
  if (!le && !be) return false;
  const ifdOffset = le ? bytes.readUInt32LE(4) : bytes.readUInt32BE(4);
  return ifdOffset >= 8 && ifdOffset + 2 <= bytes.length;
}

function detectIsoBmffImage(bytes: Buffer): "image/avif" | "image/heic" | null {
  if (bytes.length < 16) return null;
  const boxSize = bytes.readUInt32BE(0);
  if (boxSize < 16 || boxSize > Math.min(bytes.length, 4096)) return null;
  if (bytes.toString("ascii", 4, 8) !== "ftyp") return null;
  const brands: string[] = [bytes.toString("ascii", 8, 12)];
  for (let offset = 16; offset + 4 <= boxSize; offset += 4) {
    brands.push(bytes.toString("ascii", offset, offset + 4));
  }
  if (brands.some((b) => b === "avif" || b === "avis")) return "image/avif";
  if (brands.some((b) => ["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"].includes(b))) {
    return "image/heic";
  }
  return null;
}

function isValidPdfBytes(bytes: Buffer): boolean {
  if (bytes.length < 16) return false;
  // PDF spec allows header within first 1024 bytes (e.g. after UTF-8 BOM or whitespace) and supports PDF 1.x & 2.x.
  const head = bytes.subarray(0, Math.min(bytes.length, 1024)).toString("latin1");
  const idx = head.indexOf("%PDF-");
  if (idx < 0 || idx > 64) return false;
  if (!/^%PDF-[12]\.\d/.test(head.slice(idx, idx + 8))) return false;
  const tail = bytes.subarray(Math.max(0, bytes.length - 4096)).toString("latin1");
  return tail.includes("%%EOF");
}

/**
 * كشف نوع المحتوى من البايتات الفعلية فقط — لا يثق بالامتداد المزدوج ولا بـ MIME المرسل من المتصفح.
 */
export function detectUploadContentType(bytes: Buffer): DetectedUploadType | null {
  if (!bytes || bytes.length < 12) return null;
  if (isValidJpegBytes(bytes)) return { mimeType: "image/jpeg", extension: "jpg", isImage: true, category: "image" };
  if (isValidPngBytes(bytes)) return { mimeType: "image/png", extension: "png", isImage: true, category: "image" };
  if (isValidWebpBytes(bytes)) return { mimeType: "image/webp", extension: "webp", isImage: true, category: "image" };
  if (isValidGifBytes(bytes)) return { mimeType: "image/gif", extension: "gif", isImage: true, category: "image" };
  if (isValidBmpBytes(bytes)) return { mimeType: "image/bmp", extension: "bmp", isImage: true, category: "image" };
  if (isValidTiffBytes(bytes)) return { mimeType: "image/tiff", extension: "tif", isImage: true, category: "image" };
  const isoBmff = detectIsoBmffImage(bytes);
  if (isoBmff === "image/avif") return { mimeType: "image/avif", extension: "avif", isImage: true, category: "image" };
  if (isoBmff === "image/heic") return { mimeType: "image/heic", extension: "heic", isImage: true, category: "image" };
  if (isValidPdfBytes(bytes)) return { mimeType: "application/pdf", extension: "pdf", isImage: false, category: "pdf" };
  return null;
}

/**
 * هل بايتات الملف تطابق نوع MIME المعلن؟
 * أي تنافر (المُمَوّه صورة والمحتوى تنفيذي/نص أو نوع مختلف) ⇒ false.
 */
export function contentMatchesMimeType(bytes: Buffer, mimeType: string): boolean {
  if (!bytes || bytes.length < 12) return false; // أقصر ملف مشروع أكبر من هذا.
  const normalized = normalizeDeclaredMime(mimeType);

  switch (normalized) {
    case "image/jpeg":
      return isValidJpegBytes(bytes);

    case "image/png":
      return isValidPngBytes(bytes);

    case "image/webp":
      return isValidWebpBytes(bytes);

    case "image/gif":
      return isValidGifBytes(bytes);

    case "image/bmp":
      return isValidBmpBytes(bytes);

    case "image/tiff":
      return isValidTiffBytes(bytes);

    case "image/avif":
      return detectIsoBmffImage(bytes) === "image/avif";

    case "image/heic":
      return detectIsoBmffImage(bytes) === "image/heic";

    case "application/pdf":
      return isValidPdfBytes(bytes);

    default:
      return false;
  }
}

export type VerifiedUploadResolution =
  | {
      ok: true;
      mimeType: VerifiedUploadMime;
      extension: string;
      isImage: boolean;
      category: "image" | "pdf";
      normalizedFromDeclaredMime: boolean;
    }
  | {
      ok: false;
      reason: "empty" | "too_large" | "disallowed_type" | "signature_mismatch";
      message: string;
    };

export const DEFAULT_VERIFIED_DOCUMENT_MIMES: readonly VerifiedUploadMime[] = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/bmp",
  "image/tiff",
  "image/avif",
  "image/heic",
  "application/pdf",
];

/**
 * حارس الرفع الموحّد لكل مسارات الملفات والصور والأشعة:
 * - يفحص الحد الأقصى للحجم والملف الفارغ قبل القبول.
 * - يستنتج النوع الحقيقي من magic bytes (لا من الامتداد المزدوج مثل `.jpg.webp` ولا من MIME المتصفح).
 * - يقبل الملفات الحقيقية عند وصول MIME فارغ أو `application/octet-stream` أو عند إعلان `image/jpeg` لمحتوى WebP حقيقي،
 *   ويخزّنها بنوعها الحقيقي الموثّق (canonical MIME + extension).
 * - يرفض فورًا الملفات المزيفة أو القابلة للتنفيذ أو HTML/SVG أو التضارب بين فئتي صورة وPDF.
 */
export function resolveVerifiedUpload(input: {
  bytes: Buffer;
  declaredMime?: string | null;
  maxBytes: number;
  allowedMimes?: readonly VerifiedUploadMime[];
}): VerifiedUploadResolution {
  if (!input.bytes || input.bytes.length === 0) {
    return { ok: false, reason: "empty", message: "الملف فارغ." };
  }
  if (input.bytes.length > input.maxBytes) {
    return {
      ok: false,
      reason: "too_large",
      message: `حجم الملف يتجاوز الحد المسموح (${Math.max(1, Math.round(input.maxBytes / (1024 * 1024)))} ميغابايت).`,
    };
  }

  const normalizedDeclared = normalizeDeclaredMime(input.declaredMime);
  if (DANGEROUS_DECLARED_MIMES.has(normalizedDeclared)) {
    return { ok: false, reason: "signature_mismatch", message: SIGNATURE_MISMATCH_MESSAGE };
  }

  const detected = detectUploadContentType(input.bytes);
  if (!detected) {
    return { ok: false, reason: "signature_mismatch", message: SIGNATURE_MISMATCH_MESSAGE };
  }

  const allowedSet = new Set<string>(input.allowedMimes ?? DEFAULT_VERIFIED_DOCUMENT_MIMES);
  if (!allowedSet.has(detected.mimeType)) {
    return {
      ok: false,
      reason: "disallowed_type",
      message: "نوع الملف غير مقبول في هذا المسار. ارفع ملف JPEG أو PNG أو WebP أو PDF سليمًا.",
    };
  }

  // Block cross-category spoofing (e.g., claiming image/* on a PDF or application/pdf on an image),
  // while allowing empty/generic MIME or image-to-image normalization (e.g., .jpg.webp declared as image/jpeg).
  if (!GENERIC_DECLARED_MIMES.has(normalizedDeclared)) {
    const declaredIsImage = normalizedDeclared.startsWith("image/");
    const declaredIsPdf = normalizedDeclared === "application/pdf";
    if (detected.category === "image" && !declaredIsImage) {
      return { ok: false, reason: "signature_mismatch", message: SIGNATURE_MISMATCH_MESSAGE };
    }
    if (detected.category === "pdf" && !declaredIsPdf) {
      return { ok: false, reason: "signature_mismatch", message: SIGNATURE_MISMATCH_MESSAGE };
    }
  }

  return {
    ok: true,
    mimeType: detected.mimeType,
    extension: detected.extension,
    isImage: detected.isImage,
    category: detected.category,
    normalizedFromDeclaredMime: normalizedDeclared !== detected.mimeType,
  };
}

/** رسالة عربية موحدة للرفض — تُدمج في رد المسار. */
export const SIGNATURE_MISMATCH_MESSAGE =
  "محتوى الملف لا يطابق نوعًا مدعومًا وسليمًا. ارفع صورة (JPEG أو PNG أو WebP أو BMP أو TIFF أو AVIF أو HEIC) أو ملف PDF سليمًا.";
