/**
 * Case-scoped manual photo-analysis trace verification and metric calculation
 * covering all Classic extraoral (profile, smile) and intraoral (frontal, right, left, upper, lower) views.
 * Keeps `lib/mini-ortho-frontal-trace.ts` untouched for frontal drafts.
 */

import {
  computePhotoMetrics,
  ORTHO_FORMULA_VERSION,
  PHOTO_LANDMARKS_CATALOG,
  type PhotoModeId,
  type Point2D,
} from "./orthocore/orthoMath";
import type { RecordStage } from "./orthocore/types";

export const MINI_FACIAL_FORMULA = `${ORTHO_FORMULA_VERSION}+mini-photo-suite-v2`;

export type MiniFacialView =
  | "extraoral_profile"
  | "extraoral_smile"
  | "intraoral_frontal"
  | "intraoral_right"
  | "intraoral_left"
  | "intraoral_upper"
  | "intraoral_lower";

export const MINI_FACIAL_VIEWS: readonly MiniFacialView[] = [
  "extraoral_profile",
  "extraoral_smile",
  "intraoral_frontal",
  "intraoral_right",
  "intraoral_left",
  "intraoral_upper",
  "intraoral_lower",
] as const;

export function facialViewToPhotoMode(view: MiniFacialView): PhotoModeId {
  if (view === "extraoral_profile") return "profile";
  if (view === "extraoral_smile") return "smile";
  return view;
}

export interface VerifiedMiniFacialRaster {
  documentId: number;
  patientId: number;
  caseId: number;
  stage: RecordStage;
  width: number;
  height: number;
  /** Document's recorded photo view (if any) mapped to a default MiniFacialView. */
  view: MiniFacialView;
  rawPhotoView: string | null;
}

export interface MiniFacialDocumentRow {
  id: number;
  patientId: number;
  orthoCaseId: number | null;
  kind: string;
  photoView: string | null;
  photoStage: string | null;
  mimeType: string;
  width: number | null;
  height: number | null;
  removedAt: string | null;
}

export interface MiniFacialCalibration {
  first: Point2D;
  second: Point2D;
  measuredMm: number;
  reference: string;
}

export interface MiniFacialMetric {
  key: string;
  labelAr: string;
  labelEn: string;
  unit: string;
  normRange?: string;
  interpretation?: string;
  value: number | null;
  unavailable: "points" | "geometry" | "calibration" | null;
}

type Result =
  | { ok: false; reason: "source" | "points" | "calibration" | "no_metrics" }
  | {
      ok: true;
      documentId: number;
      stage: RecordStage;
      view: MiniFacialView;
      formulaVersion: string;
      landmarks: Record<string, Point2D>;
      calibration: MiniFacialCalibration | null;
      metrics: MiniFacialMetric[];
    };

const STAGES = new Map<string, RecordStage>([
  ["initial", "T0"],
  ["progress", "T1"],
  ["debond", "T2"],
  ["retention", "T3"],
]);

const MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/bmp",
  "image/tiff",
  "image/avif",
  "image/heic",
  "image/heif",
]);

const VIEW_ALIASES: Record<string, MiniFacialView> = {
  extraoral_profile: "extraoral_profile",
  profile: "extraoral_profile",
  extraoral_smile: "extraoral_smile",
  smile: "extraoral_smile",
  extraoral_frontal_smile: "extraoral_smile",
  intraoral_frontal: "intraoral_frontal",
  frontal: "intraoral_frontal",
  intraoral_right: "intraoral_right",
  right_buccal: "intraoral_right",
  intraoral_left: "intraoral_left",
  left_buccal: "intraoral_left",
  intraoral_upper: "intraoral_upper",
  upper_occlusal: "intraoral_upper",
  intraoral_lower: "intraoral_lower",
  lower_occlusal: "intraoral_lower",
};

const LANDMARK_KEYS_BY_VIEW: Record<MiniFacialView, Set<string>> = {
  extraoral_profile: new Set(PHOTO_LANDMARKS_CATALOG.profile.map((p) => p.key)),
  extraoral_smile: new Set(PHOTO_LANDMARKS_CATALOG.smile.map((p) => p.key)),
  intraoral_frontal: new Set(PHOTO_LANDMARKS_CATALOG.intraoral_frontal.map((p) => p.key)),
  intraoral_right: new Set(PHOTO_LANDMARKS_CATALOG.intraoral_right.map((p) => p.key)),
  intraoral_left: new Set(PHOTO_LANDMARKS_CATALOG.intraoral_left.map((p) => p.key)),
  intraoral_upper: new Set(PHOTO_LANDMARKS_CATALOG.intraoral_upper.map((p) => p.key)),
  intraoral_lower: new Set(PHOTO_LANDMARKS_CATALOG.intraoral_lower.map((p) => p.key)),
};

const validInt = (n: number) => Number.isSafeInteger(n) && n > 0;

export function isMiniFacialView(value: unknown): value is MiniFacialView {
  return typeof value === "string" && (MINI_FACIAL_VIEWS as readonly string[]).includes(value);
}

/**
 * Verifies a clinical case-scoped original photograph eligible for the 7-view Classic photo analysis suite
 * (profile, smile, and all 5 intraoral views).
 */
export function verifyMiniFacialRaster(
  scope: { patientId: number; caseId: number },
  row: MiniFacialDocumentRow,
  requestedView?: MiniFacialView,
): VerifiedMiniFacialRaster | null {
  const stage = row.photoStage === null ? undefined : STAGES.get(row.photoStage);
  const mappedView = row.photoView ? VIEW_ALIASES[row.photoView] : undefined;
  const view = requestedView ?? mappedView;
  if (
    !validInt(scope.patientId) ||
    !validInt(scope.caseId) ||
    !validInt(row.id) ||
    !stage ||
    !view ||
    !isMiniFacialView(view) ||
    row.patientId !== scope.patientId ||
    row.orthoCaseId !== scope.caseId ||
    row.removedAt !== null ||
    row.kind !== "photo" ||
    !MIME_TYPES.has(row.mimeType) ||
    row.width === null ||
    row.height === null ||
    !validInt(row.width) ||
    !validInt(row.height)
  ) {
    return null;
  }
  return {
    ...scope,
    documentId: row.id,
    stage,
    width: row.width,
    height: row.height,
    view,
    rawPhotoView: row.photoView,
  };
}

const asRecord = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

function parsePoint(input: unknown): Point2D | null {
  const p = asRecord(input);
  if (
    typeof p?.x !== "number" ||
    typeof p?.y !== "number" ||
    !Number.isFinite(p.x) ||
    !Number.isFinite(p.y) ||
    p.x < 0 ||
    p.x > 1 ||
    p.y < 0 ||
    p.y > 1
  ) {
    return null;
  }
  return { x: p.x, y: p.y };
}

export function compileMiniFacialTrace(
  scope: { patientId: number; caseId: number },
  raster: VerifiedMiniFacialRaster,
  raw: unknown,
): Result {
  const input = asRecord(raw);
  if (
    !input ||
    ![scope.patientId, scope.caseId, raster.documentId, raster.width, raster.height].every(validInt) ||
    raster.patientId !== scope.patientId ||
    raster.caseId !== scope.caseId ||
    !["T0", "T1", "T2", "T3"].includes(raster.stage) ||
    input.stage !== raster.stage ||
    input.documentId !== raster.documentId ||
    !isMiniFacialView(input.view)
  ) {
    return { ok: false, reason: "source" };
  }

  const activeView = input.view;
  const allowedKeys = LANDMARK_KEYS_BY_VIEW[activeView];
  const submitted = asRecord(input.landmarks);
  if (!submitted) return { ok: false, reason: "points" };
  const landmarks: Record<string, Point2D> = {};
  for (const [key, value] of Object.entries(submitted)) {
    const pt = parsePoint(value);
    if (!allowedKeys.has(key) || !pt) return { ok: false, reason: "points" };
    landmarks[key] = pt;
  }

  const distPx = (a: Point2D, b: Point2D) => Math.hypot((a.x - b.x) * raster.width, (a.y - b.y) * raster.height);

  let calibration: MiniFacialCalibration | null = null;
  let scale: number | null = null;
  if (input.calibration !== undefined && input.calibration !== null) {
    const proposed = asRecord(input.calibration);
    const first = parsePoint(proposed?.first);
    const second = parsePoint(proposed?.second);
    const mm = proposed?.measuredMm;
    const reference = typeof proposed?.reference === "string" ? proposed.reference.trim() : "";
    if (!first || !second || typeof mm !== "number" || !Number.isFinite(mm) || mm <= 0 || !reference || reference.length > 120) {
      return { ok: false, reason: "calibration" };
    }
    const len = distPx(first, second);
    const ratio = len / mm;
    if (len < 1 || ratio <= 0 || !Number.isFinite(ratio) || !Number.isFinite(1 / ratio)) {
      return { ok: false, reason: "calibration" };
    }
    calibration = { first, second, measuredMm: mm, reference };
    scale = ratio;
  }

  const mode = facialViewToPhotoMode(activeView);
  const computed = computePhotoMetrics(mode, landmarks, raster.width, raster.height, scale);
  const metrics: MiniFacialMetric[] = computed.map((m) => {
    const valid = m.value !== null && Number.isFinite(m.value);
    const unavailable: MiniFacialMetric["unavailable"] = valid
      ? null
      : m.requiresCalibration && scale === null
        ? "calibration"
        : "points";
    return {
      key: m.key,
      labelAr: m.labelAr,
      labelEn: m.labelEn,
      unit: m.unit,
      normRange: m.normRange,
      interpretation: m.interpretation,
      value: valid ? m.value : null,
      unavailable,
    };
  });

  if (Object.keys(landmarks).length === 0 && !calibration) {
    return { ok: false, reason: "no_metrics" };
  }

  return {
    ok: true,
    documentId: raster.documentId,
    stage: raster.stage,
    view: activeView,
    formulaVersion: MINI_FACIAL_FORMULA,
    landmarks,
    calibration,
    metrics,
  };
}
