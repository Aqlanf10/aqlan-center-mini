import { supplementalCephMetrics } from "./mini-ceph-supplement";
import {
  CEPH_LANDMARKS_CATALOG,
  ORTHO_FORMULA_VERSION,
  validateAndRecomputeCephAnalysis,
  type CephSystemId,
  type Point2D,
} from "./orthocore/orthoMath";
import type { AnalysisMetric, RecordStage } from "./orthocore/types";

const landmarkKeys = new Set(CEPH_LANDMARKS_CATALOG.map(landmark => landmark.key));
const miniFormulaVersion = `${ORTHO_FORMULA_VERSION}+mini-explicit-wits-v1+geometry-v2+nasolabial-method-v1`;
const systems = new Set<string>(["all", "steiner", "tweed", "downs", "mcnamara", "ricketts", "jarabak", "kim"]);

// Populated by the document resolver, never by the trace submitted by the browser.
// Dimensions are those of the exact raster used to place the landmarks.
export interface VerifiedMiniCephRaster {
  documentId: number;
  patientId: number;
  caseId: number;
  stage: RecordStage;
  width: number;
  height: number;
}

type CephDocumentRow = {
  id: number; patientId: number; orthoCaseId: number | null; kind: string;
  photoView: string | null; photoStage: string | null; mimeType: string;
  width: number | null; height: number | null; removedAt: string | null;
};

const nativeStage = new Map<string, RecordStage>([
  ["initial", "T0"], ["progress", "T1"], ["debond", "T2"], ["retention", "T3"],
]);
const rasterMimeTypes = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/bmp",
  "image/tiff",
  "image/avif",
  "image/heic",
  "image/heif",
]);

/** Accept a row read by Mini from its clinical document store, not a browser DTO. */
export function verifyMiniCephRaster(
  scope: { patientId: number; caseId: number },
  row: CephDocumentRow,
): VerifiedMiniCephRaster | null {
  const stage = row.photoStage ? nativeStage.get(row.photoStage) : undefined;
  if (row.patientId !== scope.patientId || row.orthoCaseId !== scope.caseId ||
    !positiveInt(scope.patientId) || !positiveInt(scope.caseId) || !positiveInt(row.id) ||
    row.removedAt !== null || !["ceph", "xray"].includes(row.kind) || row.photoView !== "lateral_ceph" ||
    !rasterMimeTypes.has(row.mimeType) || !stage ||
    row.width === null || row.height === null || !positiveInt(row.width) || !positiveInt(row.height)) return null;
  return { documentId: row.id, patientId: row.patientId, caseId: row.orthoCaseId,
    stage, width: row.width, height: row.height };
}

export type MiniCephTraceResult =
  | { ok: false; reason: "source" | "system" | "landmarks" | "calibration" | "no_metrics" }
  | { ok: true; documentId: number; stage: RecordStage; system: CephSystemId;
      calibration: { first: Point2D; second: Point2D; mm: number } | null;
      pixelsPerMm: number | null; landmarks: Record<string, Point2D>; metrics: AnalysisMetric[];
      formulaVersion: string; readyForApproval: boolean };

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}

function point(value: unknown): Point2D | null {
  const p = object(value);
  if (!p || typeof p.x !== "number" || typeof p.y !== "number" ||
    !Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1) return null;
  return { x: p.x, y: p.y };
}

function positiveInt(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

/** Compile, but do not store or sign, a trace using Mini's existing OrthoCore engine. */
export function compileMiniCephTrace(
  scope: { patientId: number; caseId: number },
  raster: VerifiedMiniCephRaster,
  input: unknown,
): MiniCephTraceResult {
  const trace = object(input);
  if (!trace || !positiveInt(raster.documentId) || raster.documentId !== trace.documentId ||
    !positiveInt(scope.patientId) || !positiveInt(scope.caseId) ||
    scope.patientId !== raster.patientId || scope.caseId !== raster.caseId ||
    trace.stage !== raster.stage || !["T0", "T1", "T2", "T3"].includes(raster.stage) ||
    !positiveInt(raster.width) || !positiveInt(raster.height)) return { ok: false, reason: "source" };

  if (typeof trace.system !== "string" || !systems.has(trace.system)) return { ok: false, reason: "system" };
  const system = trace.system as CephSystemId;
  const submitted = object(trace.landmarks);
  if (!submitted) return { ok: false, reason: "landmarks" };
  const landmarks: Record<string, Point2D> = {};
  for (const [key, value] of Object.entries(submitted)) {
    const coordinates = point(value);
    if (!coordinates || !landmarkKeys.has(key)) return { ok: false, reason: "landmarks" };
    landmarks[key] = coordinates;
  }

  let calibration: Extract<MiniCephTraceResult, {ok: true}>["calibration"] = null;
  let pixelsPerMm: number | null = null;
  if (trace.calibration !== null && trace.calibration !== undefined) {
    const proposed = object(trace.calibration);
    const first = point(proposed?.first);
    const second = point(proposed?.second);
    const mm = proposed?.mm;
    if (!first || !second || typeof mm !== "number" || !Number.isFinite(mm) || mm <= 0) {
      return { ok: false, reason: "calibration" };
    }
    const distance = Math.hypot((second.x - first.x) * raster.width, (second.y - first.y) * raster.height);
    const scale = distance / mm;
    if (distance < 1 || !Number.isFinite(scale) || scale <= 0 || !Number.isFinite(1 / scale)) {
      return { ok: false, reason: "calibration" };
    }
    calibration = { first, second, mm };
    pixelsPerMm = scale;
  }

  const result = validateAndRecomputeCephAnalysis({
    landmarks, calibrationValid: pixelsPerMm !== null, pixelsPerMm, analysisSystem: system,
    imgW: raster.width, imgH: raster.height,
  });
  const metrics = result.recomputedMetrics.map(metric => {
    const value = metric.value !== null && !Number.isFinite(metric.value) ? null : metric.value;
    if (metric.key !== "WITS_MM") return value === metric.value ? metric : { ...metric, value };
    const missing = ["S", "N", "A", "B", "OcclP", "OcclA"].filter(key => !landmarks[key]);
    const rear = landmarks.OcclP, front = landmarks.OcclA;
    const validPlane = rear && front && Math.hypot((rear.x - front.x) * raster.width, (rear.y - front.y) * raster.height) >= 1;
    // The shared engine supports reconstructed planes. A Mini draft must not
    // publish those values under the same label as the clinician-traced line.
    const request = [
      missing.length ? `حدّد النقاط: ${missing.join("، ")}.` : "",
      pixelsPerMm === null ? "عاير الصورة بنقطتين ومسافة معلومة." : "",
      rear && front && !validPlane ? "افصل نقطتي خط الإطباق OcclP وOcclA." : "",
    ].filter(Boolean).join(" ");
    return {
      ...metric,
      labelAr: "ويتس على خط الإطباق المرسوم (OcclP–OcclA)",
      labelEn: "Wits on manually traced OcclP–OcclA line",
      value: !request && validPlane ? value : null,
      source: "ceph_manually_traced_occlp_occla",
      referenceCitation: "Jacobson 1975, doi:10.1016/0002-9416(75)90065-2; Thayer 1990, doi:10.1016/0889-5406(90)70114-R",
      limitationsAr: "تعتمد النتيجة على خط الإطباق المختار. لا تُقارن تلقائيًا بنتائج خط آخر.",
      normRange: "",
      formulaDesc: "المسافة الموقّعة AO − BO على خط OcclP–OcclA المحدد في الرسم؛ لا تُستبدل أي نقطة بحدبة أو حافة قاطع.",
      interpretation: request || (value === null ? "راجع اتجاه الصورة والنقاط المحددة." : ""),
    };
  });
  // A first point or calibration is resumable before any metric is available.
  if (!calibration && Object.keys(landmarks).length === 0) return { ok: false, reason: "no_metrics" };

  metrics.push(...supplementalCephMetrics(system, landmarks, raster.width, raster.height, pixelsPerMm));
  // This is readiness only. Approval identity, independent sign-off and versioning belong to the transactional writer.
  return { ok: true, documentId: raster.documentId, stage: raster.stage, system,
    calibration, pixelsPerMm, landmarks, metrics, formulaVersion: miniFormulaVersion,
    readyForApproval: result.validForApproval };
}
