import { randomUUID } from "node:crypto";
import type { DbClient } from "./db";
import { compileMiniCephTrace, verifyMiniCephRaster } from "./mini-ortho-ceph-trace";
import { CLINICAL_ANALYSIS_REFERENCES } from "./orthocore/orthoMath";
import type { MeasurementAnalysis } from "./orthocore/types";

export type MiniCephDraft = MeasurementAnalysis & {
  calibrationPoints: { first: { x: number; y: number }; second: { x: number; y: number }; mm: number } | null;
  rasterWidth: number;
  rasterHeight: number;
};

type Workspace = Record<string, unknown> | null | undefined;
type Result = { ok: true; orthoCoreCase: Record<string, unknown>; draftId: string } |
  { ok: false; status: 404 | 422; code: string; message: string };

export function miniCephDraftDocumentId(value: unknown): number | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const id = (value as Record<string, unknown>).documentId;
  return typeof id === "number" && Number.isSafeInteger(id) && id > 0 && id <= 2147483647 ? id : null;
}

/** Called only after the authorized writer locks the scoped case and workspace revision. */
export async function prepareMiniCephDraft(
  client: Pick<DbClient, "query">,
  scope: { patientId: number; caseId: number },
  current: Workspace,
  input: unknown,
  actor: string,
): Promise<Result> {
  const id = miniCephDraftDocumentId(input);
  if (id === null) return { ok: false, status: 422, code: "CEPH_DOCUMENT_REQUIRED", message: "اختر أشعة سيفالومترية جانبية." };
  // Bind both keys in SQL: the document lock cannot be acquired on an unrelated record.
  const { rows: [document] } = await client.query<{
    id: number; patientId: number; orthoCaseId: number; kind: string;
    photoView: string | null; photoStage: string | null; mimeType: string;
    width: number | null; height: number | null; removedAt: null;
  }>(
    `SELECT id, patient_id AS "patientId", ortho_case_id AS "orthoCaseId", kind,
            photo_view AS "photoView", photo_stage AS "photoStage", mime_type AS "mimeType",
            width, height, removed_at AS "removedAt"
       FROM patient_documents
      WHERE id=$1 AND patient_id=$2 AND ortho_case_id=$3 AND removed_at IS NULL
      FOR SHARE`,
    [id, scope.patientId, scope.caseId],
  );
  const raster = document ? verifyMiniCephRaster(scope, document) : null;
  if (!raster) return { ok: false, status: 404, code: "CEPH_SOURCE_UNAVAILABLE",
    message: "لا توجد أشعة سيفالومترية جانبية مطابقة لهذه الحالة والمرحلة." };

  const validated = compileMiniCephTrace(scope, raster, input);
  if (!validated.ok) return { ok: false, status: 422, code: `CEPH_TRACE_${validated.reason.toUpperCase()}`,
    message: "تعذّر حفظ الرسم. راجع مرحلة الأشعة، المعالم والمعايرة." };
  const prior = Array.isArray(current?.analyses) ? current.analyses : [];
  const linkedMediaId = `doc-${id}`;
  // Drafts are append-only. Only the exact document and stage participate in versioning.
  const version = prior.reduce<number>((largest, row: Partial<MeasurementAnalysis> | null) =>
    row?.analysisType === "cephalometric" && row.linkedMediaId === linkedMediaId && row.stage === validated.stage &&
    typeof row.version === "number" && Number.isSafeInteger(row.version) && row.version > largest ? row.version : largest, 0) + 1;
  if (!Number.isSafeInteger(version)) return { ok: false, status: 422, code: "CEPH_TRACE_VERSION",
    message: "تعذّر تحديد إصدار صالح لهذا الرسم." };
  const ref = CLINICAL_ANALYSIS_REFERENCES.cephalometrics_multi_school;
  const draft: MiniCephDraft = {
    id: `mini-ceph-${randomUUID()}`,
    version, stage: validated.stage,
    analysisType: "cephalometric", analysisSystem: validated.system,
    templateName: "رسم وتحليل السيفالو", normSource: ref.citation, scientificSource: ref.citation,
    linkedMediaId, calibrationValid: validated.pixelsPerMm !== null,
    calibrationSource: validated.calibration ? "معايرة نقطتين" : "غير معاير",
    calibrationPoints: validated.calibration, pixelsPerMm: validated.pixelsPerMm,
    rasterWidth: raster.width, rasterHeight: raster.height,
    formulaVersion: validated.formulaVersion, measurementSource: "ceph_tracing_landmarks",
    landmarks: validated.landmarks, landmarkCount: Object.keys(validated.landmarks).length,
    metrics: validated.metrics.map(value => ({ ...value, source: value.source ?? "ceph_tracing_landmarks",
      referenceCitation: value.referenceCitation ?? ref.citation, limitationsAr: value.limitationsAr ?? ref.limitationsAr, formulaVersion: validated.formulaVersion })),
    examiner: actor, createdAt: new Date().toISOString(), approvalStatus: "draft",
  };
  return { ok: true, orthoCoreCase: { ...current, analyses: [draft, ...prior] }, draftId: draft.id };
}
