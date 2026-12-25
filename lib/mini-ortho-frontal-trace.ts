import { computePhotoMetrics, ORTHO_FORMULA_VERSION, PHOTO_LANDMARKS_CATALOG, type Point2D } from "./orthocore/orthoMath";
import type { RecordStage } from "./orthocore/types";

export const MINI_FRONTAL_FORMULA = `${ORTHO_FORMULA_VERSION}+mini-frontal-measured-v1`;
const keys = new Set(PHOTO_LANDMARKS_CATALOG.frontal.map(point => point.key));

// A value made from the authorized document row, not the submitted payload.
export type VerifiedMiniFrontalRaster = Readonly<{
  patientId: number; caseId: number; documentId: number; stage: RecordStage;
  width: number; height: number; view: "extraoral_frontal";
}>;
type Calibration = { first: Point2D; second: Point2D; measuredMm: number; reference: string };
type Metric = Pick<ReturnType<typeof computePhotoMetrics>[number], "key" | "labelAr" | "labelEn" | "unit" | "value"> & {
  unavailable: "points" | "geometry" | "calibration" | null;
};
type Result =
  | { ok: false; reason: "source" | "points" | "calibration" | "no_metrics" }
  | { ok: true; documentId: number; stage: RecordStage; formulaVersion: string; metrics: Metric[];
      landmarks: Record<string, Point2D>; calibration: Calibration | null };

const validInt = (value: number) => Number.isSafeInteger(value) && value > 0;
export type MiniFrontalDocumentRow = Readonly<{
  id: number; patientId: number; orthoCaseId: number | null; kind: string;
  photoView: string | null; photoStage: string | null; mimeType: string;
  width: number | null; height: number | null; removedAt: string | null;
}>;
const stages = new Map<string, RecordStage>([["initial", "T0"], ["progress", "T1"], ["debond", "T2"], ["retention", "T3"]]);
const mimeTypes = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/bmp",
  "image/tiff",
  "image/avif",
  "image/heic",
  "image/heif",
]);

export function verifyMiniFrontalRaster(scope: { patientId: number; caseId: number }, row: MiniFrontalDocumentRow): VerifiedMiniFrontalRaster | null {
  const stage = row.photoStage === null ? undefined : stages.get(row.photoStage);
  if (!validInt(scope.patientId) || !validInt(scope.caseId) || !validInt(row.id) || !stage ||
    row.patientId !== scope.patientId || row.orthoCaseId !== scope.caseId || row.removedAt !== null ||
    row.kind !== "photo" || row.photoView !== "extraoral_frontal" || !mimeTypes.has(row.mimeType) ||
    row.width === null || row.height === null || !validInt(row.width) || !validInt(row.height)) return null;
  return { ...scope, documentId: row.id, stage, width: row.width, height: row.height, view: row.photoView };
}

const asRecord = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null;
function parsePoint(input: unknown): Point2D | null {
  const p = asRecord(input);
  if (typeof p?.x !== "number" || typeof p.y !== "number" || !Number.isFinite(p.x) ||
    !Number.isFinite(p.y) || p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1) return null;
  return { x: p.x, y: p.y };
}

export function compileMiniFrontalTrace(scope: { patientId: number; caseId: number }, raster: VerifiedMiniFrontalRaster, raw: unknown): Result {
  const input = asRecord(raw);
  if (!input || ![scope.patientId, scope.caseId, raster.documentId, raster.width, raster.height].every(validInt) ||
    raster.patientId !== scope.patientId || raster.caseId !== scope.caseId || raster.view !== "extraoral_frontal" ||
    !["T0", "T1", "T2", "T3"].includes(raster.stage) || input.stage !== raster.stage ||
    input.documentId !== raster.documentId || input.view !== raster.view) return { ok: false, reason: "source" };
  const submitted = asRecord(input.landmarks);
  if (!submitted) return { ok: false, reason: "points" };
  const landmarks: Record<string, Point2D> = {};
  for (const [key, value] of Object.entries(submitted)) {
    const point = parsePoint(value);
    if (!keys.has(key) || !point) return { ok: false, reason: "points" };
    landmarks[key] = point;
  }

  const distance = (a: Point2D, b: Point2D) => Math.hypot((a.x - b.x) * raster.width, (a.y - b.y) * raster.height);
  let calibration: Calibration | null = null;
  let scale: number | null = null;
  if (input.calibration !== undefined && input.calibration !== null) {
    const proposed = asRecord(input.calibration);
    const first = parsePoint(proposed?.first), second = parsePoint(proposed?.second);
    const mm = proposed?.measuredMm;
    const reference = typeof proposed?.reference === "string" ? proposed.reference.trim() : "";
    if (!first || !second || typeof mm !== "number" || !Number.isFinite(mm) || mm <= 0 ||
      !reference || reference.length > 120) return { ok: false, reason: "calibration" };
    const length = distance(first, second);
    const ratio = length / mm;
    if (length < 1 || ratio <= 0 || !Number.isFinite(ratio) || !Number.isFinite(1 / ratio)) {
      return { ok: false, reason: "calibration" };
    }
    calibration = { first, second, measuredMm: mm, reference };
    scale = ratio;
  }
  const has = (...names: string[]) => names.every(name => Object.hasOwn(landmarks, name));
  const pair = (a: string, b: string) => distance(landmarks[a], landmarks[b]) >= 1;
  const thirds = ["Tr", "G", "Sn", "MeS"] as const;
  const geometry = (key: string): Metric["unavailable"] => {
    if (key.endsWith("_THIRD")) {
      if (!has(...thirds)) return "points";
      return thirds.slice(1).every((name, i) => (landmarks[name].y - landmarks[thirds[i]].y) * raster.height >= 1)
        ? null : "geometry";
    }
    if (key === "COMMISSURE_CANT") {
      if (!has("PuR", "PuL", "ChR", "ChL")) return "points";
      return pair("PuR", "PuL") && pair("ChR", "ChL") ? null : "geometry";
    }
    if (key === "MIDLINE_SHIFT_PHOTO") {
      if (!has("PuR", "PuL", "MidDental")) return "points";
      if (!pair("PuR", "PuL")) return "geometry";
      return scale === null ? "calibration" : null;
    }
    if (key === "NOSE_MOUTH_RATIO") {
      if (!has("AlR", "AlL", "ChR", "ChL")) return "points";
      return pair("AlR", "AlL") && pair("ChR", "ChL") ? null : "geometry";
    }
    return "points";
  };
  const metrics = computePhotoMetrics("frontal", landmarks, raster.width, raster.height, scale).map(metric => {
    const { key, labelAr, labelEn, unit, value } = metric;
    const unavailable = geometry(key) ?? (value === null || !Number.isFinite(value) ? "geometry" : null);
    return { key, labelAr, labelEn, unit, value: unavailable ? null : value, unavailable };
  });
  // A first point or calibration is resumable before any metric is available.
  if (!calibration && Object.keys(landmarks).length === 0) return { ok: false, reason: "no_metrics" };
  return { ok: true, documentId: raster.documentId, stage: raster.stage, formulaVersion: MINI_FRONTAL_FORMULA, landmarks, calibration, metrics };
}
