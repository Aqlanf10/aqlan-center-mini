/**
 * Clinical binary/mesh upload verification for Orthodontic Studio files (STL, OBJ, DICOM).
 * Kept strictly separate from generic expense/login upload allowlists in `lib/storage.ts`.
 */

export const MAX_CLINICAL_STL_TRIANGLES = 1_000_000;
export const MAX_CLINICAL_OBJ_FACES = 1_000_000;

export type ClinicalOrthoMediaKind = "xray" | "other";

export type ClinicalOrthoUploadCheck =
  | {
      ok: true;
      extension: "dcm" | "stl" | "obj";
      canonicalMime: "application/dicom" | "model/stl" | "model/obj";
      kind: ClinicalOrthoMediaKind;
      isImage: false;
    }
  | { ok: false; message: string };

const SCRIPT_OR_HTML_PATTERN = /<\s*(?:!doctype|html|script|svg|iframe|object|embed)\b/i;

function extensionOf(fileName: string): string {
  const clean = fileName.trim().toLowerCase();
  const dot = clean.lastIndexOf(".");
  return dot >= 0 ? clean.slice(dot + 1) : "";
}

export function isClinicalOrthoBinaryExtension(fileName: string): boolean {
  const ext = extensionOf(fileName);
  return ext === "dcm" || ext === "stl" || ext === "obj";
}

export function hasValidDicomSignature(bytes: Buffer): boolean {
  return bytes.length >= 136 && bytes.toString("ascii", 128, 132) === "DICM";
}

export function hasValidStlSignature(bytes: Buffer): boolean {
  if (bytes.length < 16) return false;
  if (bytes.length >= 84) {
    const triCount = bytes.readUInt32LE(80);
    if (triCount > 0 && triCount <= MAX_CLINICAL_STL_TRIANGLES && 84 + triCount * 50 === bytes.length) {
      return true;
    }
  }
  const head = bytes.subarray(0, Math.min(bytes.length, 512)).toString("utf8");
  if (SCRIPT_OR_HTML_PATTERN.test(head)) return false;
  if (!head.trimStart().toLowerCase().startsWith("solid")) return false;
  const text = bytes.toString("utf8");
  if (SCRIPT_OR_HTML_PATTERN.test(text)) return false;
  const facets = text.match(/\bfacet\s+normal\b/gi);
  if (!facets || facets.length === 0 || facets.length > MAX_CLINICAL_STL_TRIANGLES) return false;
  return /\bvertex\s+[+-]?\d/i.test(text);
}

export function hasValidObjSignature(bytes: Buffer): boolean {
  if (bytes.length < 10) return false;
  const text = bytes.toString("utf8");
  if (SCRIPT_OR_HTML_PATTERN.test(text)) return false;
  let vertices = 0;
  let faces = 0;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trimStart();
    if (line.startsWith("v ")) {
      vertices++;
    } else if (line.startsWith("f ")) {
      faces++;
      if (faces > MAX_CLINICAL_OBJ_FACES) return false;
    }
  }
  return vertices >= 3 && faces >= 1;
}

export function validateClinicalOrthoBinaryUpload(input: {
  fileName: string;
  bytes: Buffer;
  maxBytes: number;
}): ClinicalOrthoUploadCheck {
  const ext = extensionOf(input.fileName);
  if (input.bytes.length === 0) {
    return { ok: false, message: "الملف فارغ." };
  }
  if (input.bytes.length > input.maxBytes) {
    return { ok: false, message: "حجم الملف يتجاوز الحد المسموح." };
  }
  if (ext === "dcm") {
    if (!hasValidDicomSignature(input.bytes)) {
      return { ok: false, message: "ملف DICOM غير صالح (بصمة DICM مفقودة أو تالفة)." };
    }
    return { ok: true, extension: "dcm", canonicalMime: "application/dicom", kind: "xray", isImage: false };
  }
  if (ext === "stl") {
    if (!hasValidStlSignature(input.bytes)) {
      return { ok: false, message: "ملف النموذج الثلاثي الأبعاد STL غير صالح أو تالف." };
    }
    return { ok: true, extension: "stl", canonicalMime: "model/stl", kind: "other", isImage: false };
  }
  if (ext === "obj") {
    if (!hasValidObjSignature(input.bytes)) {
      return { ok: false, message: "ملف النموذج الثلاثي الأبعاد OBJ غير صالح أو تالف." };
    }
    return { ok: true, extension: "obj", canonicalMime: "model/obj", kind: "other", isImage: false };
  }
  return { ok: false, message: "امتداد الملف غير مدعوم في وحدة التقويم." };
}
