import { contentMatchesMimeType, detectUploadContentType } from "./magic-bytes";

export type VerifiedOrthoMediaExt = "jpg" | "png" | "webp" | "gif" | "bmp" | "tif" | "avif" | "heic" | "pdf" | "dcm" | "stl" | "obj" | "ply";

function isValidBinaryStl(bytes: Buffer): boolean {
  if (bytes.length < 84) return false;
  const triCount = bytes.readUInt32LE(80);
  return triCount > 0 && triCount <= 1_000_000 && 84 + triCount * 50 === bytes.length;
}

function isValidAsciiStl(bytes: Buffer): boolean {
  if (bytes.length < 32) return false;
  const head = bytes.subarray(0, Math.min(bytes.length, 4096)).toString("utf8").trimStart();
  return /^solid\b/i.test(head) && /\bfacet\s+normal\b/i.test(head) && /\bvertex\b/i.test(head);
}

export function isValidStlSignature(bytes: Buffer): boolean {
  return isValidBinaryStl(bytes) || isValidAsciiStl(bytes);
}

export function isValidObjSignature(bytes: Buffer): boolean {
  if (bytes.length < 12) return false;
  // Reject NUL bytes (binary executable/archive spoofed as .obj)
  const checkLen = Math.min(bytes.length, 4096);
  for (let i = 0; i < checkLen; i++) {
    if (bytes[i] === 0x00) return false;
  }
  const sample = bytes.subarray(0, Math.min(bytes.length, 32768)).toString("utf8");
  return /^v\s+[-+]?\d/m.test(sample) && /^f\s+\d/m.test(sample);
}

export function isValidPlySignature(bytes: Buffer): boolean {
  if (bytes.length < 16) return false;
  const head = bytes.subarray(0, Math.min(bytes.length, 512)).toString("ascii");
  return /^ply\r?\n/.test(head) && /\bend_header\r?\n/.test(head);
}

export function isValidDicomSignature(bytes: Buffer): boolean {
  return bytes.length >= 132 && bytes.subarray(128, 132).toString("ascii") === "DICM";
}

/**
 * Verifies actual file binary magic bytes / headers for orthodontic media uploads:
 * jpg, png, webp, gif, bmp, tif, avif, heic, pdf, dcm (DICOM), stl (binary or ASCII), obj (Wavefront), ply.
 * Client-supplied MIME headers are NEVER trusted on their own.
 */
export function detectVerifiedOrthoMediaExtension(
  filename: string,
  _mime: string,
  bytes: Buffer,
): VerifiedOrthoMediaExt | null {
  if (!bytes || bytes.length === 0) return null;
  const detected = detectUploadContentType(bytes);
  if (detected) return detected.extension as VerifiedOrthoMediaExt;
  if (isValidDicomSignature(bytes)) return "dcm";

  const ext = (filename.split(".").pop() || "").trim().toLowerCase();
  if (ext === "stl" && isValidStlSignature(bytes)) return "stl";
  if (ext === "obj" && isValidObjSignature(bytes)) return "obj";
  if (ext === "ply" && isValidPlySignature(bytes)) return "ply";
  return null;
}

export function canonicalMimeForOrthoMediaExt(ext: VerifiedOrthoMediaExt): string {
  switch (ext) {
    case "jpg":
      return "image/jpeg";
    case "png":
      return "image/png";
    case "webp":
      return "image/webp";
    case "gif":
      return "image/gif";
    case "bmp":
      return "image/bmp";
    case "tif":
      return "image/tiff";
    case "avif":
      return "image/avif";
    case "heic":
      return "image/heic";
    case "pdf":
      return "application/pdf";
    case "dcm":
      return "application/dicom";
    case "stl":
    case "obj":
    case "ply":
      return "application/octet-stream";
  }
}

export function verifyDerivedImageDataUrl(
  dataUrl: string,
  maxBytes = 15 * 1024 * 1024,
):
  | { ok: true; ext: "jpg" | "png" | "webp"; mimeType: "image/jpeg" | "image/png" | "image/webp"; bytes: Buffer }
  | { ok: false; status: 400 | 415; message: string } {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl || "");
  if (!match) {
    return { ok: false, status: 400, message: "صيغة الصورة المشتقة غير صالحة." };
  }
  const declaredMime = match[1] as "image/jpeg" | "image/png" | "image/webp";
  const bytes = Buffer.from(match[2].replace(/\s+/g, ""), "base64");
  if (bytes.length === 0 || bytes.length > maxBytes) {
    return { ok: false, status: 400, message: "حجم الصورة غير مسموح." };
  }
  if (!contentMatchesMimeType(bytes, declaredMime)) {
    return {
      ok: false,
      status: 415,
      message: "التوقيع الثنائي للصورة المشتقة لا يطابق نوعها المعلن.",
    };
  }
  const ext = declaredMime === "image/png" ? "png" : declaredMime === "image/webp" ? "webp" : "jpg";
  return { ok: true, ext, mimeType: declaredMime, bytes };
}
