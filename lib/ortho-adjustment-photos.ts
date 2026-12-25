export type CapturePhase =
  | "before_procedure"
  | "during_procedure"
  | "after_procedure"
  | "general";

export const ADJUSTMENT_PHOTO_VIEWS = [
  { id: "intraoral_frontal", ar: "داخل الفم — أمامي", en: "Intraoral Frontal" },
  { id: "intraoral_right", ar: "داخل الفم — جانبي يمين", en: "Intraoral Right Buccal" },
  { id: "intraoral_left", ar: "داخل الفم — جانبي يسار", en: "Intraoral Left Buccal" },
  { id: "intraoral_upper", ar: "داخل الفم — إطباقي علوي", en: "Intraoral Upper Occlusal" },
  { id: "intraoral_lower", ar: "داخل الفم — إطباقي سفلي", en: "Intraoral Lower Occlusal" },
  { id: "extraoral_frontal", ar: "خارج الفم — أمامي", en: "Extraoral Frontal" },
  { id: "extraoral_smile", ar: "خارج الفم — ابتسامة", en: "Extraoral Smile" },
  { id: "extraoral_profile", ar: "خارج الفم — جانبي (بروفايل)", en: "Extraoral Profile" },
  { id: "overjet_view", ar: "لقطة البروز الأمامي (Overjet)", en: "Overjet Close-up" },
  { id: "breakage_detail", ar: "تفصيل حاصرة/سلك/جهاز", en: "Bracket / Wire / Appliance Detail" },
] as const;

export const CAPTURE_PHASES: ReadonlyArray<{ id: CapturePhase; ar: string; en: string }> = [
  { id: "before_procedure", ar: "قبل الإجراء", en: "Before Procedure" },
  { id: "during_procedure", ar: "أثناء الإجراء", en: "During Procedure" },
  { id: "after_procedure", ar: "بعد الإجراء", en: "After Procedure" },
  { id: "general", ar: "توثيق عام", en: "General" },
];

export function normalizeCapturePhase(raw: string | null | undefined): CapturePhase {
  if (
    raw === "before_procedure" ||
    raw === "during_procedure" ||
    raw === "after_procedure" ||
    raw === "general"
  ) {
    return raw;
  }
  return "general";
}

import { detectUploadContentType } from "./magic-bytes";

export type SniffedAdjustmentImage =
  | { ext: "jpg"; mimeType: "image/jpeg" }
  | { ext: "png"; mimeType: "image/png" }
  | { ext: "webp"; mimeType: "image/webp" }
  | { ext: "gif"; mimeType: "image/gif" }
  | { ext: "bmp"; mimeType: "image/bmp" }
  | { ext: "tif"; mimeType: "image/tiff" }
  | { ext: "avif"; mimeType: "image/avif" }
  | { ext: "heic"; mimeType: "image/heic" };

export function sniffAdjustmentImageType(bytes: Buffer): SniffedAdjustmentImage | null {
  const detected = detectUploadContentType(bytes);
  if (detected?.isImage) {
    return { ext: detected.extension, mimeType: detected.mimeType } as SniffedAdjustmentImage;
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: "jpg", mimeType: "image/jpeg" };
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return { ext: "png", mimeType: "image/png" };
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
    bytes.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return { ext: "webp", mimeType: "image/webp" };
  }
  return null;
}

export interface AdjustmentPhotoRecord {
  id: number;
  adjustmentId: number;
  caseId: number;
  patientId: number;
  visitId: number | null;
  documentId: number;
  url: string;
  parentPhotoId: number | null;
  photoStage: string;
  capturePhase: CapturePhase;
  photoView: string;
  caption: string;
  isDerived: boolean;
  clientUploadKey: string | null;
  performingDoctor: string | null;
  takenAt: string;
  uploadedBy: string;
  mimeType: string;
  sizeBytes: number;
  title: string;
}

export interface AdjustmentLockRecord {
  adjustmentId: number;
  locked: boolean;
  approvedBy: string;
  approvedAt: string;
  reopenedBy: string | null;
  reopenedAt: string | null;
  reopenReason: string | null;
}
